import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCommands } from "../commands";
import { loadAgentGate } from "../microapps/agent-gate";
import { loadGrants } from "../microapps/grants";
import { createImporter, type Importer } from "../microapps/importer";
import { loadInstalled, type Source } from "../microapps/installed";
import { stateStore } from "../microapps/state";
import { folderDigest } from "./digest";
import type { Invitation } from "./invitation";
import { prepareJoin, receiveFolder, sendFolder, type FetchFromHost } from "./transfer";
import { expectMode } from "../../../test/mode";

const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const NOT_NAMED = "What arrived is not the microapp this invitation names.";
const TOO_MANY = "The folder holds more files than the limit allows.";
const TOO_BIG = "The folder holds more bytes than the limit allows.";
const BAD_PATH = "The folder that arrived holds a path that is not a plain relative path.";

let tmp: string;
let userData: string;
let importedDir: string;
let stagingDir: string;
let sources: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-transfer-"));
  userData = join(tmp, "data");
  importedDir = join(userData, "microapps");
  stagingDir = join(userData, "staging");
  sources = join(tmp, "sources");
  await mkdir(importedDir, { recursive: true });
  await mkdir(sources);
  await app(join(tmp, "shipped", "glance"), { id: "glance", name: "Glance" });
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

// A microapp folder with a valid lobby.json and page.html at `at`.
async function app(at: string, fields: Record<string, unknown> = {}): Promise<string> {
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "lobby.json"), JSON.stringify({ id: "shared", name: "Shared", version: "1.0.0", description: "A made-up microapp.",
    page: "page.html", permissions: [], ...fields }));
  await writeFile(join(at, "page.html"), "<!doctype html><title>Fixture</title>");
  return at;
}

// Lobby's services as index.ts makes them, on the temp user-data folder, and prepareJoin's deps over them.
async function world(opts: { fetchGit?: (url: string, subfolder: string | undefined, opts: { login: boolean }) => Promise<{ dir: string; source: Source }> } = {}) {
  const installed = await loadInstalled({ shippedDir: join(tmp, "shipped"), importedDir, recordsFile: join(userData, "installed.json") });
  const grants = await loadGrants(userData, installed, { firstSightGrant: (id) => installed.sourceOf(id)?.kind === "shipped" });
  const state = stateStore(join(userData, "microapp-data"), { maxBytes: 64 * 1024 });
  const gate = await loadAgentGate(userData, {
    allowed: (id, mode) => grants.has(id, mode === "acting" ? "agent-act" : "agent-read"),
    windowMs: 60 * 60 * 1000, capRange: [1, 100], now: Date.now, knownIds: () => installed.list().map((m) => m.id),
  });
  let importer: Importer | undefined;
  const commands = createCommands({ registry: installed, dir: userData, layout: { widgets: [] },
    surfaces: { where: () => "no", open: async () => {}, close: async () => {}, bringForward: () => undefined },
    removing: (id) => importer?.removing(id) === true });
  importer = createImporter({ installed, grants, state, gate, commands, stagingDir, importLimits: LIMITS,
    ...(opts.fetchGit ? { fetchGit: opts.fetchGit } : {}) });
  const digestOf = (id: string) => folderDigest(installed.get(id)!.dir);
  const deps = (fetch: FetchFromHost) => ({ installed, importer: importer!, digestOf, fetch, stagingDir });
  return { installed, grants, state, importer, deps };
}

function invitation(microapp: Invitation["microapp"]): Invitation {
  return { relay: "wss://relay.example.com/lobby", session: "0".repeat(32), key: { bytes: new Uint8Array(32) }, microapp };
}

// The host's sendFolder piped straight into the guest's receiveFolder, as the session carries it. Every folder it is
// given is remembered, so a test can see that it is gone afterwards.
function piped(from: string, given: string[] = []): FetchFromHost {
  return async (_invitation, intoDir) => {
    given.push(intoDir);
    const writer = receiveFolder(intoDir, LIMITS);
    let last: Awaited<ReturnType<typeof writer.write>> = { ok: true, done: false };
    await sendFolder(from, async (chunk) => {
      last = await writer.write(chunk);
      if (!last.ok) throw new Error(last.reason);
    });
    return last.ok && last.done ? { ok: true } : { ok: false, reason: "The microapp could not be fetched from the host." };
  };
}

// The stream's bytes for one file's header, with the length it announces; the end marker is entry(undefined).
function header(path: string | Uint8Array, length: number | bigint): Buffer {
  const bytes = typeof path === "string" ? Buffer.from(path, "utf8") : Buffer.from(path);
  const out = Buffer.alloc(4 + bytes.length + 8);
  out.writeUInt32BE(bytes.length, 0);
  bytes.copy(out, 4);
  out.writeBigUInt64BE(BigInt(length), 4 + bytes.length);
  return out;
}
const entry = (path: string | Uint8Array, content: string) => Buffer.concat([header(path, Buffer.byteLength(content)), Buffer.from(content)]);
const END = Buffer.alloc(4);

const entries = async (dir: string): Promise<string[]> => (await readdir(dir).catch(() => [] as string[])).sort();
const exists = (path: string) => lstat(path).then(() => true, () => false);

// Every path under dir, whatever its depth.
async function everything(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const name of (await readdir(dir)).sort()) {
    out.push(prefix + name);
    if ((await lstat(join(dir, name))).isDirectory()) out.push(...(await everything(join(dir, name), `${prefix}${name}/`)));
  }
  return out;
}

describe("a guest without the microapp", { timeout: 60_000 }, () => {
  it("a guest with the same digest is ready and nothing is fetched", async () => {
    const w = await world();
    const staged = await w.importer.stageFolder(await app(join(sources, "shared")));
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: true, id: "shared" });
    const digest = await folderDigest(w.installed.get("shared")!.dir);
    const before = await entries(stagingDir);
    const fetch = vi.fn<FetchFromHost>();
    expect(await prepareJoin(w.deps(fetch), invitation({ id: "shared", name: "Shared", digest }))).toEqual({ step: "ready" });
    expect(fetch).not.toHaveBeenCalled();
    expect(await entries(stagingDir)).toEqual(before);

    // A copy whose files cannot be read is refused with fixed words.
    const unread = { ...w.deps(fetch), digestOf: async () => { throw new Error(`made-up failure in ${tmp}`); } };
    expect(await prepareJoin(unread, invitation({ id: "shared", name: "Shared", digest }))).toEqual({ step: "refused", reason: "Lobby could not read that microapp's files." });
    // A shipped copy at another version cannot be updated from a session.
    expect(await prepareJoin(w.deps(fetch), invitation({ id: "glance", name: "Glance", digest }))).toEqual({ step: "refused", reason: "Your copy of this microapp cannot be updated from a session." });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a published microapp is staged from its git source and must match the digest", async () => {
    const published = await app(join(sources, "published"), { id: "shared" });
    const digest = await folderDigest(published);
    const git: Source = { kind: "git", url: "https://example.com/made-up.git", commit: "a".repeat(40), subfolder: "app" };
    const calls: unknown[][] = [];
    // No network: the clone is a copy of a local folder in Lobby's own folder, as fetchFromGit leaves it.
    const w = await world({ fetchGit: async (url, subfolder, opts) => {
      calls.push([url, subfolder, opts]);
      const dir = join(userData, "fetched", String(calls.length));
      await app(dir, { id: "shared" });
      return { dir, source: git };
    } });
    const fetch = vi.fn<FetchFromHost>();
    const from = { git: "https://example.com/made-up.git", commit: "a".repeat(40), subfolder: "app" };
    const step = await prepareJoin(w.deps(fetch), invitation({ id: "shared", name: "Shared", digest, from }));
    expect(step.step).toBe("review");
    if (step.step !== "review") return;
    expect(step.staged.source).toEqual({ ...git, invited: true });
    // An address from an invitation never uses the person's GitHub login.
    expect(calls).toEqual([["https://example.com/made-up.git", "app", { login: false }]]);
    expect(fetch).not.toHaveBeenCalled();
    await w.importer.discard(step.staged.token);

    // A clone with other files is refused, and its review is gone.
    const other = await prepareJoin(w.deps(fetch), invitation({ id: "shared", name: "Shared", digest: "f".repeat(64), from }));
    expect(other).toEqual({ step: "refused", reason: NOT_NAMED });
    expect(await entries(stagingDir)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a git microapp the person added, once updated through an invitation, is recorded as invited, and its Update never uses the login, after a restart too", async () => {
    const git: Source = { kind: "git", url: "https://github.com/owner/app.git", commit: "a".repeat(40), subfolder: "app" };
    const calls: unknown[][] = [];
    const fetchGit = async (url: string, subfolder: string | undefined, opts: { login: boolean }) => {
      calls.push([url, subfolder, opts]);
      const dir = join(userData, "fetched", String(calls.length));
      await app(dir, { id: "shared", version: calls.length === 1 ? "1.0.0" : "2.0.0" });
      return { dir, source: { ...git, commit: String(calls.length).repeat(40) } };
    };
    const w = await world({ fetchGit });
    // The person's own Add from git: not invited.
    const own = await w.importer.stageGit(git.url, "app", { login: true });
    expect(own.source).toEqual({ ...git, commit: "1".repeat(40) });
    expect(await w.importer.approve(own.token, [])).toEqual({ ok: true, id: "shared" });

    // The host's newer version, named by an invitation that gives the same address.
    const newer = await app(join(sources, "newer"), { id: "shared", version: "2.0.0" });
    const from = { git: git.url, commit: "2".repeat(40), subfolder: "app" };
    const step = await prepareJoin(w.deps(vi.fn<FetchFromHost>()), invitation({ id: "shared", name: "Shared", digest: await folderDigest(newer), from }));
    expect(step.step).toBe("review");
    if (step.step !== "review") return;
    expect(step.staged.source).toEqual({ ...git, commit: "2".repeat(40), invited: true });
    expect(await w.importer.approve(step.staged.token, [])).toEqual({ ok: true, id: "shared" });

    // installed.json read back after a restart: invited, and the person's Update asks for the login but is fetched without it.
    const records = JSON.parse(await readFile(join(userData, "installed.json"), "utf8")) as { id: string; source: Source }[];
    expect(records.find((r) => r.id === "shared")?.source).toEqual({ ...git, commit: "2".repeat(40), invited: true });
    const restarted = await world({ fetchGit });
    expect(restarted.installed.sourceOf("shared")).toEqual({ ...git, commit: "2".repeat(40), invited: true });
    await restarted.importer.discard((await restarted.importer.stageUpdate("shared", { login: true })).token);
    expect(calls.map((c) => c[2])).toEqual([{ login: true }, { login: false }, { login: false }]);
  });

  it("a microapp that arrives through a session is staged and nothing of it runs before approval", async () => {
    const w = await world();
    const host = await app(join(sources, "host"), { id: "shared", permissions: ["agent-read"] });
    await mkdir(join(host, "lib", "deep"), { recursive: true });
    await writeFile(join(host, "lib", "deep", "run.js"), "throw new Error('this never runs');");
    const digest = await folderDigest(host);
    const given: string[] = [];
    const step = await prepareJoin(w.deps(piped(host, given)), invitation({ id: "shared", name: "Shared", digest }));
    expect(step.step).toBe("review");
    if (step.step !== "review") return;
    expect(step.staged.source).toEqual({ kind: "session", digest });
    expect(step.staged.id).toBe("shared");
    expect(step.staged.update).toBeUndefined();
    expect(await w.importer.stagedDigest(step.staged.token)).toBe(digest);

    // Nothing installed, granted or copied in, and the folder the bytes arrived in is gone.
    expect(given).toHaveLength(1);
    expect(given[0].startsWith(join(stagingDir, "session-"))).toBe(true);
    expect(await exists(given[0])).toBe(false);
    expect((await entries(stagingDir)).filter((n) => n.startsWith("session-"))).toEqual([]);
    expect(w.installed.get("shared")).toBeUndefined();
    expect(w.grants.keys("shared").filter((k) => k.on)).toEqual([]);
    expect(await entries(importedDir)).toEqual([]);
    expect(await readFile(join(userData, "grants.json"), "utf8").catch(() => "")).not.toContain("shared");

    // Approved the normal way, it is an imported microapp with its session source.
    expect(await w.importer.approve(step.staged.token, [])).toEqual({ ok: true, id: "shared" });
    expect(w.installed.sourceOf("shared")).toEqual({ kind: "session", digest });
    expect(await prepareJoin(w.deps(vi.fn<FetchFromHost>()), invitation({ id: "shared", name: "Shared", digest }))).toEqual({ step: "ready" });
  });

  it("what arrives with another digest is discarded with Lobby's own words", async () => {
    const w = await world();
    const host = await app(join(sources, "host"), { id: "shared" });
    const named = await app(join(sources, "named"), { id: "shared", description: "Not what the host holds." });
    const step = await prepareJoin(w.deps(piped(host)), invitation({ id: "shared", name: "Shared", digest: await folderDigest(named) }));
    expect(step).toEqual({ step: "refused", reason: NOT_NAMED });
    expect(await entries(stagingDir)).toEqual([]);
    expect(w.installed.get("shared")).toBeUndefined();

    // Another microapp, sent under the digest the invitation gives for it, is refused the same way.
    const another = await app(join(sources, "another"), { id: "another" });
    const swapped = await prepareJoin(w.deps(piped(another)), invitation({ id: "shared", name: "Shared", digest: await folderDigest(another) }));
    expect(swapped).toEqual({ step: "refused", reason: NOT_NAMED });
    expect(await entries(stagingDir)).toEqual([]);

    // A fetch that fails gives its own reason, and nothing is staged.
    const failing: FetchFromHost = async () => ({ ok: false, reason: "The microapp could not be fetched from the host." });
    expect(await prepareJoin(w.deps(failing), invitation({ id: "shared", name: "Shared", digest: "f".repeat(64) })))
      .toEqual({ step: "refused", reason: "The microapp could not be fetched from the host." });
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("a folder over 50 MB or 2,000 files is stopped while it arrives", async () => {
    // The 2,001st file is refused at its header, and none of its bytes is written.
    const files = await mkdtemp(join(tmp, "files-"));
    const writer = receiveFolder(files, LIMITS);
    const stream = Buffer.concat([...Array.from({ length: 2000 }, (_, i) => entry(`f${String(i).padStart(4, "0")}`, "")), entry("f2000", "x"), END]);
    expect(await writer.write(stream)).toEqual({ ok: false, reason: TOO_MANY });
    const written = await entries(files);
    expect(written).toHaveLength(2000);
    expect(written).not.toContain("f2000");
    // After a refusal, everything later is refused too.
    expect(await writer.write(END)).toEqual({ ok: false, reason: TOO_MANY });

    // A length past 50 MB, announced at once or added to what came before, is refused at its header.
    for (const stream of [header("huge", LIMITS.maxBytes + 1), header("huge", 2n ** 64n - 1n),
      Buffer.concat([entry("first", "0123456789"), header("huge", LIMITS.maxBytes - 9)])]) {
      const into = await mkdtemp(join(tmp, "bytes-"));
      expect(await receiveFolder(into, LIMITS).write(stream)).toEqual({ ok: false, reason: TOO_BIG });
      expect(await exists(join(into, "huge"))).toBe(false);
    }
    // Exactly at the limit is not past it.
    const exact = await mkdtemp(join(tmp, "exact-"));
    expect(await receiveFolder(exact, { maxFiles: 2, maxBytes: 10 }).write(Buffer.concat([entry("a", "0123456789"), END]))).toEqual({ ok: true, done: true });

    // Folders count against the same limit, before any is made.
    const nested = await mkdtemp(join(tmp, "nested-"));
    expect(await receiveFolder(nested, { maxFiles: 3, maxBytes: 100 }).write(entry("a/b/c/d/e", "x"))).toEqual({ ok: false, reason: TOO_MANY });
    expect(await entries(nested)).toEqual([]);
  });

  it("a path with .. or an absolute path is refused and nothing is written outside staging", async () => {
    const long = "a".repeat(4_097);
    for (const path of ["../x", "a/../../x", "/tmp/x", "a\\b", "a\0b", "./x", "a//b", "a/", long, Uint8Array.of(0x61, 0xff, 0x62)]) {
      const around = await mkdtemp(join(tmp, "around-"));
      const into = join(around, "into");
      await mkdir(into, { mode: 0o700 });
      await writeFile(join(around, "neighbour.txt"), "untouched");
      const before = await everything(around);
      const writer = receiveFolder(into, LIMITS);
      expect(await writer.write(Buffer.concat([entry(path, "written"), END])), String(path)).toEqual({ ok: false, reason: BAD_PATH });
      expect(await everything(around)).toEqual(before);
      expect(await readFile(join(around, "neighbour.txt"), "utf8")).toBe("untouched");
    }

    // A path twice, or one that runs through a file, is refused too, and so is anything after the end.
    const cases: [Buffer, string][] = [
      [Buffer.concat([entry("a", "1"), entry("a", "2")]), "The folder that arrived holds the same path twice."],
      [Buffer.concat([entry("a/b", "1"), entry("a", "2")]), "The folder that arrived holds the same path twice."],
      [Buffer.concat([entry("a", "1"), entry("a/b", "2")]), "The folder that arrived holds a path that runs through a file."],
      [Buffer.concat([entry("a", "1"), END, Buffer.of(0)]), "Something arrived after the end of the folder."],
    ];
    for (const [stream, reason] of cases) {
      const into = await mkdtemp(join(tmp, "cases-"));
      expect(await receiveFolder(into, LIMITS).write(stream)).toEqual({ ok: false, reason });
    }

    // A stream cut short is never done, wherever the chunks fall.
    const into = await mkdtemp(join(tmp, "short-"));
    const writer = receiveFolder(into, LIMITS);
    const whole = Buffer.concat([entry("dir/one.txt", "one"), entry("two.txt", "two"), END]);
    for (let at = 0; at < whole.length - 1; at++) expect(await writer.write(whole.subarray(at, at + 1))).toEqual({ ok: true, done: false });
    expect(await writer.write(whole.subarray(whole.length - 1))).toEqual({ ok: true, done: true });
    expect(await readFile(join(into, "dir", "one.txt"), "utf8")).toBe("one");
    expectMode(await lstat(join(into, "dir")), 0o700);
    expectMode(await lstat(join(into, "two.txt")), 0o600);
  });

  it("a guest with another version is staged as an update and keeps their state", async () => {
    const w = await world();
    const mine = await app(join(sources, "mine"), { id: "shared" });
    const first = await w.importer.stageFolder(mine);
    expect(await w.importer.approve(first.token, [])).toEqual({ ok: true, id: "shared" });
    expect(await w.state.set("shared", "score", 42)).toEqual({ ok: true, value: null });

    // The host's copy is a later version that adds a permission, with the host.js that permission needs.
    const host = await app(join(sources, "host"), { id: "shared", version: "2.0.0", sharedSessions: true });
    await writeFile(join(host, "host.js"), "// made up");
    const digest = await folderDigest(host);
    const step = await prepareJoin(w.deps(piped(host)), invitation({ id: "shared", name: "Shared", digest }));
    expect(step.step).toBe("review");
    if (step.step !== "review") return;
    expect(step.staged.source).toEqual({ kind: "session", digest });
    expect(step.staged.update).toEqual({ fromVersion: "1.0.0", added: ["shared-sessions"], removed: [], toolsChanged: [], needsApproval: true });
    expect(step.staged.asks.map((a) => [a.key, a.startOn])).toEqual([["shared-sessions", false]]);
    // Until it is approved, the person's own copy is what is installed.
    expect(w.installed.get("shared")?.version).toBe("1.0.0");

    expect(await w.importer.approve(step.staged.token, [])).toEqual({ ok: true, id: "shared" });
    expect(w.installed.get("shared")?.version).toBe("2.0.0");
    expect(w.installed.sourceOf("shared")).toEqual({ kind: "session", digest });
    expect(await w.state.get("shared", "score")).toEqual({ ok: true, value: 42 });
    expect(w.grants.has("shared", "shared-sessions")).toBe(false);
  });
});
