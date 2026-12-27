import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessId } from "../../shared/types";
import { createCommands, type Surfaces, type Where } from "../commands";
import type { PermissionAsk, SessionRequest, TaskEvent } from "../connectors/types";
import { PermissionBroker } from "../permissions/broker";
import type { TaskService } from "../tasks/service";
import { createMicroappTasks, type MicroappTaskEvent } from "./agent";
import { loadAgentGate } from "./agent-gate";
import { loadFolderGrants } from "./folders";
import { loadGrants } from "./grants";
import { folderDigest } from "../sessions/digest";
import { createImporter, type Importer, type Staged } from "./importer";
import { loadInstalled, type Source } from "./installed";
import { parseManifest, permissionsOf, type PermissionKey } from "./manifest";
import { stateStore } from "./state";
import { importHeading, wordsFor } from "./words";

// These need what Windows does not have (ADR 0070): a save made to fail by chmod, a FIFO, a file name Windows refuses,
// a relative path to another drive, or an executable script.
const POSIX_ONLY = process.platform === "win32";

// Every folder checkFolder is given, recorded through the real check.
const checked = vi.hoisted(() => ({ dirs: [] as string[] }));
vi.mock("./check", async (importOriginal) => {
  const real = await importOriginal<typeof import("./check")>();
  return {
    ...real,
    checkFolder: (dir: string, limits: { maxFiles: number; maxBytes: number }) => {
      checked.dirs.push(dir);
      return real.checkFolder(dir, limits);
    },
  };
});

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");
const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const PAGE = "<!doctype html><title>Fixture</title>";

const SHIPPED = "This microapp comes with Lobby. You can take its widget off the board and switch off what it may use.";
const ALREADY = "This app is already added.";
const LOBBYS_OWN = "This is one of Lobby's own folders.";
const NAME_CONTROL = "The name in lobby.json has a hidden character.";
const NAME_LONG = "The name in lobby.json is over 60 characters.";
const NAME_LOBBY = "The name in lobby.json can't start with Lobby.";
const NO_REVIEW = "There is no open review with that token.";
const NOT_ASKED = "One of those permissions is not one this microapp asks for.";
const NOT_FORGOTTEN = "The microapp is removed, but Lobby could not forget everything it kept for it.";
const NO_UPDATE = "There is no imported microapp with that id to update.";
const NOT_COPIED = "Lobby couldn't copy this folder. Check you can open everything in it.";
const OTHER_ID = "This folder now holds a different app.";

let tmp: string;
let shippedDir: string;
let userData: string;
let importedDir: string;
let stagingDir: string;
let sources: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-importer-"));
  shippedDir = join(tmp, "shipped");
  userData = join(tmp, "data");
  importedDir = join(userData, "microapps");
  stagingDir = join(userData, "staging");
  sources = join(tmp, "sources");
  await mkdir(importedDir, { recursive: true });
  await mkdir(sources);
  // A shipped microapp, glance, which holds what it declares at first sight.
  await app(join(shippedDir, "glance"), { id: "glance", name: "Glance", permissions: ["sessions"] });
  checked.dirs = [];
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

// A microapp folder with a valid lobby.json and page.html at `at`.
async function app(at: string, fields: Record<string, unknown> = {}): Promise<string> {
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "lobby.json"), JSON.stringify({ id: "imported", name: "Imported", version: "1.0.0", description: "A made-up microapp.",
    page: "page.html", permissions: [], ...fields }));
  await writeFile(join(at, "page.html"), PAGE);
  return at;
}

// A surface that remembers what is open.
function fakeSurfaces(): Surfaces & { opened: Map<string, Where> } {
  const opened = new Map<string, Where>();
  return {
    opened,
    where: (id) => opened.get(id) ?? "no",
    open: async (id, where) => { opened.set(id, where); },
    close: async (id) => { opened.delete(id); },
    bringForward: () => undefined,
  };
}

// Lobby's services as index.ts makes them, each on the temp user-data folder, and the importer over them.
async function world(opts: { importLimits?: { maxFiles: number; maxBytes: number };
  fetchGit?: (url: string, subfolder: string | undefined, opts: { login: boolean }) => Promise<{ dir: string; source: Source }> } = {}) {
  const installed = await loadInstalled({ shippedDir, importedDir, recordsFile: join(userData, "installed.json") });
  const grants = await loadGrants(userData, installed, { firstSightGrant: (id) => installed.sourceOf(id)?.kind === "shipped" });
  const state = stateStore(join(userData, "microapp-data"), { maxBytes: 64 * 1024 });
  const gate = await loadAgentGate(userData, {
    allowed: (id, mode) => grants.has(id, mode === "acting" ? "agent-act" : "agent-read"),
    windowMs: 60 * 60 * 1000, capRange: [1, 100], now: Date.now, knownIds: () => installed.list().map((m) => m.id),
  });
  const surfaces = fakeSurfaces();
  // Told of a removal by the importer made below, as Task 56 wires it.
  let importer: Importer | undefined;
  const commands = createCommands({ registry: installed, dir: userData, layout: { widgets: [] }, surfaces,
    removing: (id) => importer?.removing(id) === true });
  const folders = await loadFolderGrants(userData, { registry: installed, grants });
  importer = createImporter({ installed, grants, state, gate, commands, stagingDir, importLimits: opts.importLimits ?? LIMITS,
    ...(opts.fetchGit ? { fetchGit: opts.fetchGit } : {}) });
  return { installed, grants, state, gate, surfaces, commands, folders, importer };
}
type World = Awaited<ReturnType<typeof world>>;

const entries = async (dir: string): Promise<string[]> => (await readdir(dir).catch(() => [] as string[])).sort();
const exists = (path: string) => lstat(path).then(() => true, () => false);
const readJson = async (file: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(file, "utf8"));
const grantsFile = () => readJson(join(userData, "grants.json"));
const on = (w: World, id: string) => w.grants.keys(id).filter((k) => k.on).map((k) => k.key);

// Staged, approved with `keys`, and its id given back.
async function imported(w: World, from: string, keys: PermissionKey[] = [], source?: Source): Promise<string> {
  const staged = await w.importer.stageFolder(from, source);
  expect(staged.refusal).toBeUndefined();
  const result = await w.importer.approve(staged.token, keys);
  expect(result).toEqual({ ok: true, id: staged.id });
  return staged.id;
}

// Lobby's copy of an imported microapp, its lobby.json written again after approval, as a hand edit leaves it. The next
// world() reads it as changed on disk.
async function editInstalled(id: string, fields: Record<string, unknown> = {}): Promise<void> {
  await app(join(importedDir, id), { id, ...fields });
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
type Recorded = { id: string; version: string; source: Record<string, unknown>; manifestDigest: string };
const recordOf = async (id: string): Promise<Recorded | undefined> =>
  (JSON.parse(await readFile(join(userData, "installed.json"), "utf8")) as Recorded[]).find((r) => r.id === id);

// The bytes of every file Review again's cancel must leave as they were: the installed folder, installed.json and
// grants.json.
async function snapshot(id: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of await entries(join(importedDir, id))) out[name] = await readFile(join(importedDir, id, name), "base64");
  for (const name of ["installed.json", "grants.json"]) out[name] = await readFile(join(userData, name), "base64");
  return out;
}

// Every file under dir, by name, whatever its depth.
async function names(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    out.push(name);
    if ((await lstat(path)).isDirectory()) out.push(...(await names(path)));
  }
  return out;
}

describe("importer", () => {
  it("stageFolder of a valid folder lists what it asks for, with words, and nothing is installed yet", async () => {
    const w = await world();
    const from = await app(join(sources, "asks"), { id: "asks", name: "Asks", version: "2.1.0", permissions: ["sessions", "agent-read", "camera"],
      network: ["api.example.com"], uses: [{ microapp: "glance", tools: ["echo"] }], folders: [{ purpose: "the notes to read", write: false }] });
    const staged = await w.importer.stageFolder(from);

    expect(staged.refusal).toBeUndefined();
    expect(staged.token).toMatch(/^[0-9a-f]{64}$/);
    expect(staged).toMatchObject({ id: "asks", name: "Asks", version: "2.1.0", description: "A made-up microapp.", source: { kind: "folder", path: from } });
    const m = parseManifest(JSON.parse(await readFile(join(from, "lobby.json"), "utf8")), from);
    const keys = permissionsOf(m);
    expect(staged.heading).toBe(importHeading(m, keys));
    expect(staged.asks.map((a) => a.key)).toEqual(["sessions", "agent-read", "camera", "domain:api.example.com", "uses:glance", "folder:0"]);
    for (const ask of staged.asks) {
      const { startOn, ...words } = ask;
      expect(words).toEqual(wordsFor(ask.key, { microapp: m, lookup: (id) => w.installed.get(id) }));
      expect(typeof startOn).toBe("boolean");
    }
    expect(staged.asks.find((a) => a.key === "uses:glance")?.text).toBe('Use the tools of "Glance".');
    expect(staged.update).toBeUndefined();

    // Nothing installed, nothing granted: only the staged copy exists.
    expect(w.installed.sourceOf("asks")).toBeUndefined();
    expect(w.installed.get("asks")).toBeUndefined();
    expect(await entries(importedDir)).toEqual([]);
    expect(Object.keys(await grantsFile())).toEqual(["glance"]);
    expect(await entries(stagingDir)).toHaveLength(1);
  });

  it("the normal asks start on and the strong ones start off", async () => {
    const w = await world();
    const from = await app(join(sources, "weights"), { id: "weights", permissions: ["sessions", "agent-read", "agent-act", "commands", "outside-tools", "camera", "microphone"],
      network: ["api.example.com"], uses: [{ microapp: "glance", tools: ["echo"] }], folders: [{ purpose: "notes", write: true }] });
    const staged = await w.importer.stageFolder(from);
    expect(Object.fromEntries(staged.asks.map((a) => [a.key, [a.weight, a.startOn]]))).toEqual({
      sessions: ["strong", false], "agent-read": ["normal", true], "agent-act": ["strong", false], commands: ["strongest", false],
      "outside-tools": ["strong", false], camera: ["strong", false], microphone: ["strong", false],
      "domain:api.example.com": ["normal", true], "uses:glance": ["normal", true], "folder:0": ["strong", false],
    });
  });

  it("approve installs it, and only the keys in on are held", async () => {
    const w = await world();
    const from = await app(join(sources, "held"), { id: "held", permissions: ["sessions", "agent-read", "camera"], network: ["api.example.com"] });
    const staged = await w.importer.stageFolder(from);
    expect(await w.importer.approve(staged.token, ["agent-read", "camera"])).toEqual({ ok: true, id: "held" });
    expect(w.installed.get("held")?.name).toBe("Imported");
    expect(w.installed.sourceOf("held")).toEqual({ kind: "folder", path: from });
    expect(on(w, "held")).toEqual(["agent-read", "camera"]);
    expect((await grantsFile()).held).toEqual({ sessions: false, "agent-read": true, camera: true, "domain:api.example.com": false });
    expect(await entries(stagingDir)).toEqual([]);
    // The review is closed: approving it again is refused.
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: false, reason: NO_REVIEW });
  });

  it("discard leaves nothing in staging and nothing installed", async () => {
    const w = await world();
    const staged = await w.importer.stageFolder(await app(join(sources, "dropped"), { id: "dropped" }));
    expect(await entries(stagingDir)).toHaveLength(1);
    await w.importer.discard(staged.token);
    expect(await entries(stagingDir)).toEqual([]);
    expect(await entries(importedDir)).toEqual([]);
    expect(w.installed.sourceOf("dropped")).toBeUndefined();
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: false, reason: NO_REVIEW });
    await expect(w.importer.discard("no-such-token")).resolves.toBeUndefined();
  });

  it("a file changed in the source folder after staging does not change what approve installs", async () => {
    const w = await world();
    const from = await app(join(sources, "changes"), { id: "changes" });
    const staged = await w.importer.stageFolder(from);
    await writeFile(join(from, "page.html"), "<!doctype html><title>Swapped after review</title>");
    await writeFile(join(from, "extra.js"), "made-up script added after review");
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: true, id: "changes" });
    expect(await readFile(join(importedDir, "changes", "page.html"), "utf8")).toBe(PAGE);
    expect(await entries(join(importedDir, "changes"))).toEqual(["lobby.json", "page.html"]);
  });

  it("importing a folder with a package.json and an install script runs nothing: the script's marker file is absent", async () => {
    const w = await world();
    const from = join(sources, "builds-at-import");
    await cp(join(fixtures, "builds-at-import"), from, { recursive: true });
    const staged = await w.importer.stageFolder(from);
    expect(staged.refusal).toBeUndefined();
    expect(staged.findings.map((f) => f.code)).toContain("build-files");
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: true, id: "builds-at-import" });
    expect(await entries(join(importedDir, "builds-at-import"))).toEqual(["lobby.json", "package.json", "page.html"]);
    expect(await names(tmp)).not.toContain("install-ran.marker");
  });

  it("a folder with a local program is refused with the words of decision 4", async () => {
    const w = await world();
    const from = await app(join(sources, "local"), { id: "local", name: "Local Tool", service: "service/" });
    const staged = await w.importer.stageFolder(from);
    expect(staged.refusal).toBe("This app needs a local program, which Lobby can't run yet.");
    expect(staged.asks).toEqual([]);
    expect(await entries(stagingDir)).toEqual([]);
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: false, reason: "This app needs a local program, which Lobby can't run yet." });
    expect(w.installed.sourceOf("local")).toBeUndefined();
  });

  it("an id already installed is refused", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "first"), { id: "twice" }));
    const staged = await w.importer.stageFolder(await app(join(sources, "second"), { id: "twice", name: "Second" }));
    expect(staged.refusal).toBe(ALREADY);
    expect(staged.asks).toEqual([]);
    expect(await entries(stagingDir)).toEqual([]);
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: false, reason: ALREADY });
    expect(w.installed.get("twice")?.name).toBe("Imported");
  });

  it("stageFolder with a draft source keeps it in the review and the record", async () => {
    const w = await world();
    const draft: Source = { kind: "draft", draft: "made-up-draft" };
    const staged = await w.importer.stageFolder(await app(join(sources, "drafted"), { id: "drafted" }), draft);
    expect(staged.source).toEqual(draft);
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: true, id: "drafted" });
    expect(w.installed.sourceOf("drafted")).toEqual(draft);
    const records = JSON.parse(await readFile(join(userData, "installed.json"), "utf8")) as { id: string; source: Source }[];
    expect(records.find((r) => r.id === "drafted")?.source).toEqual(draft);
  });

  it("a session source is staged, approved, recorded, loaded back and removable", async () => {
    const w = await world();
    const session: Source = { kind: "session", digest: "d".repeat(64) };
    // A session's copy arrives in Lobby's own staging folder, which a session source may be staged from.
    const arrived = await app(join(stagingDir, "session-made-up"), { id: "arrived" });
    const staged = await w.importer.stageFolder(arrived, session);
    expect(staged.refusal).toBeUndefined();
    expect(staged.source).toEqual(session);
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: true, id: "arrived" });
    expect(w.installed.sourceOf("arrived")).toEqual(session);
    const records = JSON.parse(await readFile(join(userData, "installed.json"), "utf8")) as { id: string; source: Source }[];
    expect(records.find((r) => r.id === "arrived")?.source).toEqual(session);
    const again = await loadInstalled({ shippedDir, importedDir, recordsFile: join(userData, "installed.json") });
    expect(again.get("arrived")?.id).toBe("arrived");
    expect(again.sourceOf("arrived")).toEqual(session);
    expect(await w.importer.remove("arrived")).toEqual({ ok: true });
    expect(w.installed.get("arrived")).toBeUndefined();
    expect(await exists(join(importedDir, "arrived"))).toBe(false);
  });

  it("stageFolder with updates builds an update review, and refuses another id", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "mine"), { id: "mine", permissions: ["agent-read"] }), ["agent-read"]);
    const session: Source = { kind: "session", digest: "d".repeat(64) };
    const newer = await app(join(stagingDir, "session-newer"), { id: "mine", version: "2.0.0", permissions: ["agent-read", "camera"] });
    const staged = await w.importer.stageFolder(newer, session, { updates: "mine" });
    expect(staged.refusal).toBeUndefined();
    expect(staged.update).toEqual({ fromVersion: "1.0.0", added: ["camera"], removed: [], toolsChanged: [], needsApproval: true });
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["agent-read", true], ["camera", false]]);
    expect(await w.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: true, id: "mine" });
    expect(w.installed.get("mine")?.version).toBe("2.0.0");
    expect(on(w, "mine")).toEqual(["agent-read"]);

    const another = await app(join(stagingDir, "session-another"), { id: "another" });
    expect((await w.importer.stageFolder(another, session, { updates: "mine" })).refusal).toBe("This folder now holds a different app.");
    // Without updates, an id already installed is refused as before.
    expect((await w.importer.stageFolder(newer, session)).refusal).toBe(ALREADY);
  });

  it("stagedDigest is the folderDigest of the staged copy, and undefined for an unknown or refused token", async () => {
    const w = await world();
    const from = await app(join(sources, "digested"), { id: "digested" });
    await mkdir(join(from, "lib"));
    await writeFile(join(from, "lib", "a.js"), "export {};");
    const staged = await w.importer.stageFolder(from);
    expect(await w.importer.stagedDigest(staged.token)).toBe(await folderDigest(from));
    expect(await w.importer.stagedDigest("0".repeat(64))).toBeUndefined();
    const refused = await w.importer.stageFolder(join(sources, "missing"));
    expect(refused.refusal).toBeTruthy();
    expect(await w.importer.stagedDigest(refused.token)).toBeUndefined();
    await w.importer.discard(staged.token);
    expect(await w.importer.stagedDigest(staged.token)).toBeUndefined();
  });

  it("stageUpdate of a microapp that came through a session is refused with fixed words", async () => {
    const w = await world();
    await imported(w, await app(join(stagingDir, "session-came"), { id: "came" }), [], { kind: "session", digest: "d".repeat(64) });
    expect((await w.importer.stageUpdate("came")).refusal)
      .toBe("This microapp came through a session, so it is updated by joining a session that has another version.");
  });

  it("an update that adds a permission holds it off until approved", async () => {
    const w = await world();
    for (const id of ["kept-off", "approved"]) {
      await imported(w, await app(join(sources, id), { id, permissions: ["agent-read"] }), ["agent-read"]);
      await app(join(sources, id), { id, version: "2.0.0", permissions: ["agent-read", "camera"], network: ["api.example.com"] });
    }

    const staged = await w.importer.stageUpdate("kept-off");
    expect(staged.refusal).toBeUndefined();
    expect(staged.update).toEqual({ fromVersion: "1.0.0", added: ["camera", "domain:api.example.com"], removed: [], toolsChanged: [], needsApproval: true });
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["agent-read", true], ["camera", false], ["domain:api.example.com", true]]);
    expect(await w.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: true, id: "kept-off" });
    expect(w.installed.get("kept-off")?.version).toBe("2.0.0");
    expect(on(w, "kept-off")).toEqual(["agent-read"]);

    const approved = await w.importer.stageUpdate("approved");
    expect(await w.importer.approve(approved.token, ["agent-read", "camera", "domain:api.example.com"])).toEqual({ ok: true, id: "approved" });
    expect(on(w, "approved")).toEqual(["agent-read", "camera", "domain:api.example.com"]);
  });

  it("an update with the same permissions and tools does not need approval", async () => {
    const w = await world();
    const tool = { name: "add_note", description: "Adds a note.", inputSchema: { type: "object", properties: { text: { type: "string" } } } };
    await imported(w, await app(join(sources, "same"), { id: "same", permissions: ["camera"], tools: [tool] }));
    await app(join(sources, "same"), { id: "same", version: "1.1.0", description: "Now with more words.", permissions: ["camera"], tools: [tool] });
    const staged = await w.importer.stageUpdate("same");
    expect(staged.update).toEqual({ fromVersion: "1.0.0", added: [], removed: [], toolsChanged: [], needsApproval: false });
    await w.importer.discard(staged.token);

    // A tool whose schema changed, a new tool and a key taken away: the tools need approval, the removal alone would not.
    await app(join(sources, "same"), { id: "same", version: "1.2.0", permissions: [],
      tools: [{ ...tool, inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 10 } } } }, { ...tool, name: "read_notes" }] });
    const changed = await w.importer.stageUpdate("same");
    expect(changed.update).toEqual({ fromVersion: "1.0.0", added: [], removed: ["camera"], toolsChanged: ["add_note", "read_notes"], needsApproval: true });
  });

  // A microapp that uses shared sessions, which needs a host.js beside its page.
  async function sharing(at: string, fields: Record<string, unknown>): Promise<string> {
    await app(at, { permissions: [], sharedSessions: true, ...fields });
    await writeFile(join(at, "host.js"), "// made up");
    return at;
  }

  it("sessionControls \"page\" is carried on the review, and an update that adds it needs approval", async () => {
    const w = await world();
    const staged = await w.importer.stageFolder(await sharing(join(sources, "own"), { id: "own", sessionControls: "page" }));
    expect(staged.refusal).toBeUndefined();
    expect(staged.ownSessionControls).toBe(true);
    await w.importer.discard(staged.token);
    const plain = await w.importer.stageFolder(await sharing(join(sources, "plain"), { id: "plain" }));
    expect(plain.refusal).toBeUndefined();
    expect("ownSessionControls" in plain).toBe(false);
    await w.importer.discard(plain.token);

    await imported(w, await sharing(join(sources, "adds"), { id: "adds" }), ["shared-sessions"]);
    await sharing(join(sources, "adds"), { id: "adds", version: "1.1.0", sessionControls: "page" });
    const adds = await w.importer.stageUpdate("adds");
    expect(adds.ownSessionControls).toBe(true);
    expect(adds.update).toEqual({ fromVersion: "1.0.0", added: [], removed: [], toolsChanged: [], needsApproval: true, sessionControls: "added" });
  });

  it("an update that takes sessionControls away shows the change and needs no approval", async () => {
    const w = await world();
    await imported(w, await sharing(join(sources, "drops"), { id: "drops", sessionControls: "page" }), ["shared-sessions"]);
    await sharing(join(sources, "drops"), { id: "drops", version: "1.1.0" });
    const drops = await w.importer.stageUpdate("drops");
    expect("ownSessionControls" in drops).toBe(false);
    expect(drops.update).toEqual({ fromVersion: "1.0.0", added: [], removed: [], toolsChanged: [], needsApproval: false, sessionControls: "removed" });
  });

  it("a key switched off before an update is still off after it", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "switched"), { id: "switched", permissions: ["agent-read", "camera"] }), ["agent-read", "camera"]);
    await w.grants.set("switched", "camera", false);
    await app(join(sources, "switched"), { id: "switched", version: "2.0.0", permissions: ["agent-read", "camera"] });
    const staged = await w.importer.stageUpdate("switched");
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["agent-read", true], ["camera", false]]);
    expect(await w.importer.approve(staged.token, ["agent-read", "camera"])).toEqual({ ok: true, id: "switched" });
    expect(on(w, "switched")).toEqual(["agent-read"]);
  });

  it("remove takes away its files, state, grants, cap, widget and open page, calls every onRemove listener, and a later import of the same id holds nothing", async () => {
    const w = await world();
    const from = await app(join(sources, "gone"), { id: "gone", permissions: ["agent-read", "camera"], widget: { file: "page.html", sizes: ["small"] },
      folders: [{ purpose: "notes", write: false }] });
    await imported(w, from, ["agent-read", "camera"]);
    const chosen = await mkdir(join(tmp, "chosen"), { recursive: true }).then(() => realpath(join(tmp, "chosen")));
    expect(await w.folders.choose("gone", 0, chosen)).toEqual({ ok: true });
    expect((await w.state.set("gone", "note", "made-up")).ok).toBe(true);
    expect(await w.gate.setCap("gone", 5)).toEqual({ ok: true });
    expect(await w.gate.admit("gone", "read-only")).toEqual({ ok: true });
    expect((await w.commands.run("add_widget", { id: "gone" })).ok).toBe(true);
    expect((await w.commands.run("open_microapp", { id: "gone" })).ok).toBe(true);
    const heard: string[] = [];
    w.importer.onRemove(async (id) => { heard.push(`first:${id}`); });
    w.importer.onRemove(async (id) => { heard.push(`second:${id}`); });
    w.importer.onRemove((id) => w.folders.forget(id));

    expect(await w.importer.remove("gone")).toEqual({ ok: true });
    // Once before the files go and once after the record is gone.
    expect(heard).toEqual(["first:gone", "second:gone", "first:gone", "second:gone"]);
    expect(await entries(importedDir)).toEqual([]);
    expect(w.installed.sourceOf("gone")).toBeUndefined();
    expect(Object.keys(await grantsFile())).not.toContain("gone");
    expect(Object.keys(await readJson(join(userData, "folder-grants.json")))).not.toContain("gone");
    expect(await entries(join(userData, "microapp-data"))).toEqual([]);
    expect(w.gate.capOf("gone")).toBeUndefined();
    expect(w.gate.startsInWindow("gone")).toBe(0);
    expect(await w.commands.run("read_board", {})).toEqual({ ok: true, value: { widgets: [] } });
    expect(w.surfaces.opened.has("gone")).toBe(false);

    // The same id again, with nothing on: it holds nothing that was kept for the one removed.
    await imported(w, from, []);
    expect(on(w, "gone")).toEqual([]);
    expect(await w.state.keys("gone")).toEqual({ ok: true, value: [] });
    expect(w.gate.capOf("gone")).toBeUndefined();
    expect(w.gate.startsInWindow("gone")).toBe(0);
    expect(w.folders.chosen("gone")).toEqual([]);
    expect(await w.commands.run("read_board", {})).toEqual({ ok: true, value: { widgets: [] } });
  });

  it("removing a shipped microapp is refused", async () => {
    const w = await world();
    expect(await w.importer.remove("glance")).toEqual({ ok: false, reason: SHIPPED });
    expect(w.installed.get("glance")?.name).toBe("Glance");
    expect(await entries(join(shippedDir, "glance"))).toEqual(["lobby.json", "page.html"]);
    expect(await w.importer.remove("never-installed")).toEqual({ ok: false, reason: "There is no imported microapp with that id." });
  });

  it("discardAll empties staging", async () => {
    const w = await world();
    const a = await w.importer.stageFolder(await app(join(sources, "a"), { id: "a" }));
    const b = await w.importer.stageFolder(await app(join(sources, "b"), { id: "b" }));
    // Left by an earlier run (decision 21).
    await mkdir(join(stagingDir, "review-left-by-an-earlier-run", "inner"), { recursive: true });
    await writeFile(join(stagingDir, "review-left-by-an-earlier-run", "inner", "page.html"), PAGE);
    expect(await entries(stagingDir)).toHaveLength(3);
    await w.importer.discardAll();
    expect(await entries(stagingDir)).toEqual([]);
    for (const staged of [a, b]) expect(await w.importer.approve(staged.token, [])).toEqual({ ok: false, reason: NO_REVIEW });
    expect(await entries(importedDir)).toEqual([]);
  });

  it("grants.forget is never called on an update", async () => {
    const w = await world();
    const forget = vi.spyOn(w.grants, "forget");
    await imported(w, await app(join(sources, "updated"), { id: "updated", permissions: ["agent-read"] }), ["agent-read"]);
    await app(join(sources, "updated"), { id: "updated", version: "2.0.0", permissions: ["camera"] });
    const staged = await w.importer.stageUpdate("updated");
    expect(await w.importer.approve(staged.token, ["camera"])).toEqual({ ok: true, id: "updated" });
    expect(forget).not.toHaveBeenCalled();
    expect(on(w, "updated")).toEqual(["camera"]);
  });

  it("removing a shipped microapp never calls grants.forget, and its grants are as they were", async () => {
    const w = await world();
    const forget = vi.spyOn(w.grants, "forget");
    const listener = vi.fn(async () => undefined);
    w.importer.onRemove(listener);
    const before = await readFile(join(userData, "grants.json"), "utf8");
    expect(on(w, "glance")).toEqual(["sessions"]);
    expect(await w.importer.remove("glance")).toEqual({ ok: false, reason: SHIPPED });
    expect(forget).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(await readFile(join(userData, "grants.json"), "utf8")).toBe(before);
    expect(on(w, "glance")).toEqual(["sessions"]);
  });

  it("a later import of a removed id starts from nothing because forget ran", async () => {
    const w = await world();
    const from = await app(join(sources, "again"), { id: "again", permissions: ["agent-read", "camera", "sessions"] });
    await imported(w, from, ["agent-read", "camera", "sessions"]);
    await w.state.set("again", "kept", 1);
    await w.gate.setCap("again", 3);
    await w.gate.admit("again", "read-only");
    expect(await w.importer.remove("again")).toEqual({ ok: true });

    // A new review of the same id starts as any first import does: only the normal ask starts on.
    const staged = await w.importer.stageFolder(from);
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["sessions", false], ["agent-read", true], ["camera", false]]);
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: true, id: "again" });
    expect(w.grants.keys("again")).toEqual([{ key: "sessions", on: false }, { key: "agent-read", on: false }, { key: "camera", on: false }]);
    expect(await w.state.keys("again")).toEqual({ ok: true, value: [] });
    expect(w.gate.capOf("again")).toBeUndefined();
    expect(w.gate.startsInWindow("again")).toBe(0);
  });

  it("removing a microapp cancels its running agent task", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "tasked"), { id: "tasked", permissions: ["agent-read"] }), ["agent-read"]);
    const tasks = new FakeTasks();
    // What was still there when the task was cancelled.
    tasks.onCancel = () => ({ installed: w.installed.sourceOf("tasked") !== undefined, granted: w.grants.has("tasked", "agent-read") });
    const agent = createMicroappTasks({ tasks, gate: w.gate, registry: w.installed, workDir: (id) => join(userData, "microapp-data", id, "work"),
      folders: w.folders });
    w.importer.onRemove((id) => agent.cancelAll(id));

    const events: MicroappTaskEvent[] = [];
    const started = await agent.start("tasked", { prompt: "made-up prompt" }, (e) => events.push(e));
    expect(started.ok).toBe(true);
    const taskId = (started as { taskId: string }).taskId;
    const ask = tasks.broker.ask({ id: "ask-1", taskId, toolName: "Read", summary: "made-up ask" });

    expect(await w.importer.remove("tasked")).toEqual({ ok: true });
    expect(tasks.cancelled).toEqual([{ taskId, installed: true, granted: true }]);
    await expect(ask).resolves.toEqual({ allow: false });
    expect(tasks.broker.pending()).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual([{ type: "done", outcome: "cancelled" }]);
    expect(w.installed.sourceOf("tasked")).toBeUndefined();
  });

  it("a task started while a microapp is being removed is refused or cancelled", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "racing"), { id: "racing", permissions: ["agent-read"], widget: { file: "page.html", sizes: ["small"] } }),
      ["agent-read"]);
    const workDir = (id: string) => join(userData, "microapp-data", id, "work");
    // Told of the removal, as Task 56 wires it.
    const told = new FakeTasks();
    const agent = createMicroappTasks({ tasks: told, gate: w.gate, registry: w.installed, workDir, folders: w.folders,
      removing: (id) => w.importer.removing(id) });
    // Not told of it, as index.ts makes the task service today.
    const untold = new FakeTasks();
    untold.onCancel = () => ({ installed: w.installed.sourceOf("racing") !== undefined });
    const other = createMicroappTasks({ tasks: untold, gate: w.gate, registry: w.installed, workDir, folders: w.folders });

    const during: unknown[] = [];
    let slipped: string | undefined;
    let pass = 0;
    w.importer.onRemove(async (id) => {
      pass += 1;
      await agent.cancelAll(id);
      await other.cancelAll(id);
      if (pass > 1) return;
      // Everything below lands after the first cancel, while the microapp is still installed.
      during.push(w.importer.removing(id));
      during.push(await agent.start(id, { prompt: "made-up prompt" }, () => undefined));
      during.push(await w.commands.run("open_microapp", { id }));
      during.push(await w.commands.run("add_widget", { id }));
      const started = await other.start(id, { prompt: "made-up prompt" }, () => undefined);
      if (started.ok) slipped = started.taskId;
    });

    expect(await w.importer.remove("racing")).toEqual({ ok: true });
    expect(during).toEqual([
      true,
      { ok: false, reason: "This microapp is being removed." },
      { ok: false, reason: "That microapp is being removed." },
      { ok: false, reason: "That microapp is being removed." },
    ]);
    expect(told.prompted).toBe(0);
    // The start path that was not told began a task; the second pass, after the record was gone, cancelled it.
    expect(slipped).toBeDefined();
    expect(untold.cancelled).toEqual([{ taskId: slipped, installed: false }]);
    expect(pass).toBe(2);
    expect(w.importer.removing("racing")).toBe(false);
    expect(w.surfaces.opened.has("racing")).toBe(false);
    expect(await w.commands.run("read_board", {})).toEqual({ ok: true, value: { widgets: [] } });
  });

  it("a name that is Lobby or starts with it is refused", async () => {
    const w = await world();
    for (const [i, name] of ["Lobby", "lobby settings", "  LOBBY", "\uFF2C\uFF4F\uFF42\uFF42\uFF59", "Lobbyist", "\u2800Lobby", "- Lobby",
      "(Lobby)", "\u{1F4D3} Lobby"].entries()) {
      const staged = await w.importer.stageFolder(await app(join(sources, `lobby-${i}`), { id: `lobby-${i}`, name }));
      expect(staged.refusal, name).toBe(NAME_LOBBY);
      expect(staged.name).toBe("");
      expect(staged.asks).toEqual([]);
    }
    const fine = await w.importer.stageFolder(await app(join(sources, "my-lobby"), { id: "my-lobby", name: "My Lobby" }));
    expect(fine.refusal).toBeUndefined();
    expect(fine.name).toBe("My Lobby");
    expect(await entries(stagingDir)).toHaveLength(1);
  });

  it("a name with a control character is refused", async () => {
    const w = await world();
    // Each ignored when shown, so each could hide before or inside a name that reads as Lobby.
    const hidden = ["\u034F", "\uFE0F", "\u3164", "\u115F", "\uFFA0", "\u180B"].flatMap((c) => [`${c}Lobby`, `L${c}obby`]);
    for (const [i, name] of ["Bell\u0007", "Notes\u202Etxt.exe", "Tab\tName", "Zero\u200BWidth", ...hidden].entries()) {
      const staged = await w.importer.stageFolder(await app(join(sources, `control-${i}`), { id: `control-${i}`, name }));
      expect(staged.refusal, JSON.stringify(name)).toBe(NAME_CONTROL);
      expect(staged.name).toBe("");
    }
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("a name with a line break is refused", async () => {
    const w = await world();
    for (const [i, name] of ["Two\nLines", "Two\r\nLines", "Two\u2028Lines", "Two\u2029Lines"].entries()) {
      const staged = await w.importer.stageFolder(await app(join(sources, `break-${i}`), { id: `break-${i}`, name }));
      expect(staged.refusal, JSON.stringify(name)).toBe(NAME_CONTROL);
    }
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("a name longer than 60 characters is refused", async () => {
    const w = await world();
    // Counted in code points: each of these is two UTF-16 units.
    const long = await w.importer.stageFolder(await app(join(sources, "long"), { id: "long", name: "\u{1F4D3}".repeat(61) }));
    expect(long.refusal).toBe(NAME_LONG);
    const sixty = await w.importer.stageFolder(await app(join(sources, "sixty"), { id: "sixty", name: "\u{1F4D3}".repeat(60) }));
    expect(sixty.refusal).toBeUndefined();
    const plain = await w.importer.stageFolder(await app(join(sources, "plain"), { id: "plain", name: "n".repeat(61) }));
    expect(plain.refusal).toBe(NAME_LONG);
  });

  it("a source folder inside Lobby's own folder, or holding it, is refused, and a draft folder inside it is not", async () => {
    const w = await world();
    const inside = await app(join(userData, "drafts", "inside"), { id: "inside" });
    await symlink(userData, join(sources, "link-to-own"));
    for (const path of [inside, userData, importedDir, tmp, dirname(tmp), join(sources, "link-to-own")]) {
      const staged = await w.importer.stageFolder(path);
      expect(staged.refusal, path).toBe(LOBBYS_OWN);
      expect(staged.asks).toEqual([]);
    }
    // A draft is Lobby's own, so only the "holds it" half applies.
    expect((await w.importer.stageFolder(tmp, { kind: "draft", draft: "made-up-draft" })).refusal).toBe(LOBBYS_OWN);
    const draft = await w.importer.stageFolder(inside, { kind: "draft", draft: "made-up-draft" });
    expect(draft.refusal).toBeUndefined();
    expect(await entries(stagingDir)).toHaveLength(1);
    expect(checked.dirs).toHaveLength(1);
  });

  it("a shipped id is never installed over", async () => {
    const w = await world();
    const collides = await w.importer.stageFolder(join(fixtures, "collides-glance"));
    expect(collides.refusal).toBe(ALREADY);
    expect(await w.importer.approve(collides.token, [])).toEqual({ ok: false, reason: ALREADY });
    expect(w.installed.sourceOf("glance")).toEqual({ kind: "shipped" });
    expect(await entries(importedDir)).toEqual([]);

    // An id installed by something else after the review opened.
    const staged = await w.importer.stageFolder(await app(join(sources, "late"), { id: "late", name: "Reviewed" }));
    expect(staged.refusal).toBeUndefined();
    const other: Source = { kind: "folder", path: "another folder" };
    await w.installed.install(await app(join(sources, "late-other"), { id: "late", name: "Other" }), other);
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: false, reason: ALREADY });
    expect(w.installed.get("late")?.name).toBe("Other");
    expect(w.installed.sourceOf("late")).toEqual(other);
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("checkFolder is only ever given the staged copy, never the source folder", async () => {
    const w = await world();
    const from = await app(join(sources, "copied"), { id: "copied" });
    await w.importer.approve((await w.importer.stageFolder(from)).token, []);
    await app(from, { id: "copied", version: "2.0.0" });
    await w.importer.discard((await w.importer.stageUpdate("copied")).token);
    await w.importer.stageFolder(await app(join(sources, "Lobby-named"), { id: "lobby-named", name: "Lobby" }));
    expect(checked.dirs).toHaveLength(3);
    for (const dir of checked.dirs) {
      expect(dir.startsWith(stagingDir + sep)).toBe(true);
      expect(dir).not.toContain(sources);
    }
  });

  // Three importers and three folders: on GitHub's Windows runners this takes about 6 seconds, past Vitest's 5.
  it("a folder past the file limit is refused and leaves nothing in staging", async () => {
    const w = await world({ importLimits: { maxFiles: 3, maxBytes: 1024 * 1024 } });
    const from = await app(join(sources, "many"), { id: "many" });
    for (const n of [1, 2, 3]) await writeFile(join(from, `extra-${n}.txt`), "made-up");
    const staged = await w.importer.stageFolder(from);
    expect(staged.refusal).toBe("This folder has more than 3 files.");
    expect(await entries(stagingDir)).toEqual([]);
    expect(checked.dirs).toEqual([]);

    const bytes = await world({ importLimits: { maxFiles: 100, maxBytes: 1000 } });
    const big = await app(join(sources, "big"), { id: "big" });
    await writeFile(join(big, "large.txt"), "x".repeat(2000));
    expect((await bytes.importer.stageFolder(big)).refusal).toBe("This folder is over 1000 bytes.");
    expect(await entries(stagingDir)).toEqual([]);

    const folders = await world({ importLimits: { maxFiles: 3, maxBytes: 1024 * 1024 } });
    const deep = await app(join(sources, "deep"), { id: "deep" });
    await mkdir(join(deep, "a", "b", "c", "d"), { recursive: true });
    expect((await folders.importer.stageFolder(deep)).refusal).toBe("This folder has more than 3 files.");
    expect(await entries(stagingDir)).toEqual([]);
  }, 30_000);

  it("approve with a key the manifest does not declare is refused and installs nothing", async () => {
    const w = await world();
    const staged = await w.importer.stageFolder(await app(join(sources, "narrow"), { id: "narrow", permissions: ["agent-read"] }));
    expect(await w.importer.approve(staged.token, ["agent-read", "camera"])).toEqual({ ok: false, reason: NOT_ASKED });
    expect(w.installed.sourceOf("narrow")).toBeUndefined();
    expect(await entries(importedDir)).toEqual([]);
    expect(await entries(stagingDir)).toEqual([]);
    expect(Object.keys(await grantsFile())).toEqual(["glance"]);
    expect(await w.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: false, reason: NO_REVIEW });
  });

  it("approve ignores a folder key in on", async () => {
    const w = await world();
    const staged = await w.importer.stageFolder(await app(join(sources, "folded"), { id: "folded", permissions: ["agent-read"],
      folders: [{ purpose: "notes", write: false }] }));
    expect(await w.importer.approve(staged.token, ["folder:0", "agent-read", "folder:7"])).toEqual({ ok: true, id: "folded" });
    expect(w.grants.keys("folded")).toEqual([{ key: "agent-read", on: true }, { key: "folder:0", on: false }]);
  });

  it("an update keeps a chosen folder on only when its entry is unchanged", async () => {
    const w = await world();
    const from = await app(join(sources, "picks"), { id: "picks", folders: [{ purpose: "notes", write: false }, { purpose: "drafts", write: false }] });
    await imported(w, from);
    for (const index of [0, 1]) {
      const chosen = join(tmp, `chosen-${index}`);
      await mkdir(chosen);
      expect(await w.folders.choose("picks", index, await realpath(chosen))).toEqual({ ok: true });
    }
    expect(on(w, "picks")).toEqual(["folder:0", "folder:1"]);
    await app(from, { id: "picks", version: "2.0.0", folders: [{ purpose: "notes", write: false }, { purpose: "drafts", write: true }] });
    const staged = await w.importer.stageUpdate("picks");
    expect(staged.update?.added).toEqual(["folder:1"]);
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["folder:0", true], ["folder:1", false]]);
    expect(await w.importer.approve(staged.token, ["folder:0", "folder:1"])).toEqual({ ok: true, id: "picks" });
    expect(on(w, "picks")).toEqual(["folder:0"]);
  });

  it("a key switched off between stageUpdate and approve stays off, though on names it", async () => {
    const w = await world();
    const from = await app(join(sources, "between"), { id: "between", permissions: ["agent-read", "camera"] });
    await imported(w, from, ["agent-read", "camera"]);
    await app(from, { id: "between", version: "2.0.0", permissions: ["agent-read", "camera"] });
    const staged = await w.importer.stageUpdate("between");
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["agent-read", true], ["camera", true]]);
    await w.grants.set("between", "camera", false);
    expect(await w.importer.approve(staged.token, ["agent-read", "camera"])).toEqual({ ok: true, id: "between" });
    expect(on(w, "between")).toEqual(["agent-read"]);
  });

  it("stageUpdate of a git source uses fetchGit, and is refused without it", async () => {
    const git: Source = { kind: "git", url: "https://example.com/made-up.git", commit: "a".repeat(40), subfolder: "app" };
    const without = await world();
    await without.installed.install(await app(join(sources, "cloned"), { id: "cloned", permissions: ["agent-read"] }), git);
    expect((await without.importer.stageUpdate("cloned")).refusal).toBe("This microapp came from a git address, which this version cannot fetch.");

    // The fetched folder sits in Lobby's own folder, which a git source may.
    const fetched = await app(join(userData, "fetched", "cloned"), { id: "cloned", version: "2.0.0", permissions: ["agent-read"] });
    const newer: Source = { ...git, commit: "b".repeat(40) };
    const calls: unknown[][] = [];
    const w = await world({ fetchGit: async (url, subfolder) => { calls.push([url, subfolder]); return { dir: fetched, source: newer }; } });
    const staged = await w.importer.stageUpdate("cloned");
    expect(calls).toEqual([["https://example.com/made-up.git", "app"]]);
    expect(staged.refusal).toBeUndefined();
    expect(staged.source).toEqual(newer);
    expect(staged.update).toMatchObject({ fromVersion: "1.0.0", needsApproval: false });
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: true, id: "cloned" });
    expect(w.installed.sourceOf("cloned")).toEqual(newer);
    expect(w.installed.get("cloned")?.version).toBe("2.0.0");
  });

  it("stageGit and stageUpdate hand fetchGit { login: false } by default and { login: true } only when asked", async () => {
    const git: Source = { kind: "git", url: "https://github.com/owner/app.git", commit: "a".repeat(40) };
    const calls: unknown[][] = [];
    let n = 0;
    const w = await world({ fetchGit: async (url, subfolder, opts) => {
      calls.push([url, subfolder, opts]);
      return { dir: await app(join(userData, "fetched", String(++n)), { id: "cloned" }), source: git };
    } });
    const plain = await w.importer.stageGit("https://github.com/owner/app.git");
    await w.importer.discard(plain.token);
    const off = await w.importer.stageGit("https://github.com/owner/app.git", undefined, { login: false });
    await w.importer.discard(off.token);
    const on = await w.importer.stageGit("https://github.com/owner/app.git", "app", { login: true });
    expect(on.refusal).toBeUndefined();
    expect(await w.importer.approve(on.token, [])).toEqual({ ok: true, id: "cloned" });
    expect(calls).toEqual([["https://github.com/owner/app.git", undefined, { login: false }], ["https://github.com/owner/app.git", undefined, { login: false }],
      ["https://github.com/owner/app.git", "app", { login: true }]]);

    calls.length = 0;
    for (const opts of [undefined, {}, { login: false }, { login: true }]) await w.importer.discard((await w.importer.stageUpdate("cloned", opts)).token);
    expect(calls.map((c) => c[2])).toEqual([{ login: false }, { login: false }, { login: false }, { login: true }]);
  });

  it("an address from an invitation is recorded as invited through install, Update, a restart and Review again, and its Update never uses the login", async () => {
    const git: Source = { kind: "git", url: "https://github.com/owner/app.git", commit: "a".repeat(40), subfolder: "app" };
    const calls: unknown[][] = [];
    let n = 0;
    const fetchGit = async (url: string, subfolder: string | undefined, opts: { login: boolean }) => {
      calls.push([url, subfolder, opts]);
      return { dir: await app(join(userData, "fetched", String(++n)), { id: "invited", version: `1.0.${n}` }), source: { ...git, commit: String(n).repeat(40) } };
    };
    const w = await world({ fetchGit });
    // invited turns the login off even when it is asked for.
    const staged = await w.importer.stageGit("https://github.com/owner/app.git", "app", { invited: true, login: true });
    expect(staged.source).toEqual({ ...git, commit: "1".repeat(40), invited: true });
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: true, id: "invited" });
    expect((await recordOf("invited"))?.source).toEqual({ ...git, commit: "1".repeat(40), invited: true });

    // Update, asked with the login: fetched without it, and still invited once approved.
    const update = await w.importer.stageUpdate("invited", { login: true });
    expect(update.source).toEqual({ ...git, commit: "2".repeat(40), invited: true });
    expect(await w.importer.approve(update.token, [])).toEqual({ ok: true, id: "invited" });
    expect((await recordOf("invited"))?.source).toEqual({ ...git, commit: "2".repeat(40), invited: true });

    // installed.json read back after a restart: still invited, and its next Update is still fetched without the login.
    const restarted = await world({ fetchGit });
    expect(restarted.installed.sourceOf("invited")).toEqual({ ...git, commit: "2".repeat(40), invited: true });
    await restarted.importer.discard((await restarted.importer.stageUpdate("invited", { login: true })).token);
    expect(calls.map((c) => c[2])).toEqual([{ login: false }, { login: false }, { login: false }]);

    // Review again of Lobby's own copy keeps the mark, without the commit.
    await editInstalled("invited", { version: "9.0.0" });
    const again = await world({ fetchGit });
    const reviewed = await again.importer.stageUpdate("invited", { login: true });
    expect(reviewed.source).toEqual({ kind: "git", url: git.url, subfolder: "app", invited: true });
    expect(await again.importer.approve(reviewed.token, [])).toEqual({ ok: true, id: "invited" });
    expect((await recordOf("invited"))?.source).toEqual({ kind: "git", url: git.url, subfolder: "app", invited: true });
    expect(calls).toHaveLength(3);
  });

  it("stageGit with an address checkGitUrl refuses never starts git", async () => {
    const fetchGit = vi.fn(async () => ({ dir: await app(join(sources, "never")), source: { kind: "git", url: "", commit: "" } as Source }));
    const w = await world({ fetchGit });
    // Addresses with a user name are joined from parts here, so none sits in this file as one.
    const withUser = ["https://", "someone", "@", "example.com/app.git"].join("");
    for (const address of ["ssh://example.com/app.git", "file:///tmp/app.git", "ext::made-up-command", "-uhttps://example.com/app.git",
      withUser, "https://example.com:8443/app.git", "https://127.0.0.1/app.git"]) {
      const staged = await w.importer.stageGit(address, "app");
      expect(staged.refusal, address).toBeTruthy();
      expect(staged.source).toEqual({ kind: "git", url: "", commit: "" });
      expect(await w.importer.approve(staged.token, [])).toEqual({ ok: false, reason: staged.refusal });
    }
    expect(fetchGit).not.toHaveBeenCalled();
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("stageGit stages the fetched folder with its git source and removes the fetched folder", async () => {
    const git: Source = { kind: "git", url: "https://example.com/made-up.git", commit: "c".repeat(40), subfolder: "app" };
    const calls: unknown[][] = [];
    let fetchedDir = "";
    const w = await world({ fetchGit: async (url, subfolder) => {
      calls.push([url, subfolder]);
      fetchedDir = await app(join(userData, "fetched", String(calls.length)), { id: calls.length === 1 ? "cloned" : "Not An Id" });
      return { dir: fetchedDir, source: git };
    } });
    const staged = await w.importer.stageGit("https://example.com/made-up.git", "app");
    expect(calls).toEqual([["https://example.com/made-up.git", "app"]]);
    expect(staged.refusal).toBeUndefined();
    expect(staged.id).toBe("cloned");
    expect(staged.source).toEqual(git);
    expect(await exists(fetchedDir)).toBe(false);
    expect(await w.importer.approve(staged.token, [])).toEqual({ ok: true, id: "cloned" });
    expect(w.installed.sourceOf("cloned")).toEqual(git);

    // A refused review removes its fetched folder too.
    const refused = await w.importer.stageGit("https://example.com/made-up.git", "app");
    expect(refused.refusal).toBeTruthy();
    expect(await exists(fetchedDir)).toBe(false);

    // A fetchGit that throws is refused with fixed words.
    const failing = await world({ fetchGit: async () => { throw new Error(`made-up failure in ${tmp}`); } });
    expect((await failing.importer.stageGit("https://example.com/made-up.git")).refusal).toBe("Lobby couldn't fetch that address.");
  });

  it("stageGit refuses a subfolder with a .. segment before starting git", async () => {
    const fetchGit = vi.fn(async () => ({ dir: await app(join(sources, "never")), source: { kind: "git", url: "", commit: "" } as Source }));
    const w = await world({ fetchGit });
    for (const subfolder of ["..", "app/../..", "/app", "app\\..", "", "./app"]) {
      const staged = await w.importer.stageGit("https://example.com/made-up.git", subfolder);
      expect(staged.refusal, subfolder).toBe("Use folder names inside the repository, like apps/sketch.");
      expect(staged.source).toEqual({ kind: "git", url: "", commit: "" });
    }
    expect(fetchGit).not.toHaveBeenCalled();
  });

  it("stageGit without fetchGit is refused", async () => {
    const w = await world();
    const staged = await w.importer.stageGit("https://example.com/made-up.git");
    expect(staged.refusal).toBe("This version of Lobby can't fetch an app from git.");
    expect(staged.source).toEqual({ kind: "git", url: "", commit: "" });
  });

  it("stageUpdate of a git source whose recorded address checkGitUrl refuses never starts git", async () => {
    const fetchGit = vi.fn(async () => ({ dir: await app(join(sources, "never")), source: { kind: "git", url: "", commit: "" } as Source }));
    const w = await world({ fetchGit });
    const recorded: Record<string, Source> = {
      "file-address": { kind: "git", url: "file:///tmp/app.git", commit: "a".repeat(40) },
      "ssh-address": { kind: "git", url: "ssh://example.com/app.git", commit: "a".repeat(40), subfolder: "app" },
      "climbs-out": { kind: "git", url: "https://example.com/app.git", commit: "a".repeat(40), subfolder: "../app" },
    };
    for (const [id, source] of Object.entries(recorded)) {
      await w.installed.install(await app(join(sources, id), { id }), source);
      expect((await w.importer.stageUpdate(id)).refusal, id).toBeTruthy();
    }
    expect(fetchGit).not.toHaveBeenCalled();
  });

  it("stageUpdate refuses a shipped, unknown or draft id and a folder that now holds another id", async () => {
    const w = await world();
    for (const id of ["glance", "never-installed"]) {
      expect((await w.importer.stageUpdate(id)).refusal).toBe("There is no imported microapp with that id to update.");
    }
    await imported(w, await app(join(sources, "drafty"), { id: "drafty" }), [], { kind: "draft", draft: "made-up-draft" });
    expect((await w.importer.stageUpdate("drafty")).refusal).toBe("This app was made here, so there is nowhere to look for a newer version.");
    const from = await app(join(sources, "renamed"), { id: "renamed" });
    await imported(w, from);
    await app(from, { id: "now-another" });
    expect((await w.importer.stageUpdate("renamed")).refusal).toBe("This folder now holds a different app.");
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("an onRemove listener that forgets folder grants leaves none after removal", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "picked"), { id: "picked", folders: [{ purpose: "notes", write: false }] }));
    await mkdir(join(tmp, "chosen"));
    expect(await w.folders.choose("picked", 0, await realpath(join(tmp, "chosen")))).toEqual({ ok: true });
    expect(Object.keys(await readJson(join(userData, "folder-grants.json")))).toEqual(["picked"]);
    w.importer.onRemove((id) => w.folders.forget(id));
    expect(await w.importer.remove("picked")).toEqual({ ok: true });
    expect(await readJson(join(userData, "folder-grants.json"))).toEqual({});
    // A fresh read of the file holds nothing for the id either.
    const reread = await loadFolderGrants(userData, { registry: w.installed, grants: w.grants });
    await imported(w, await app(join(sources, "picked"), { id: "picked", folders: [{ purpose: "notes", write: false }] }));
    expect(reread.chosen("picked")).toEqual([]);
  });

  it("one onRemove listener that fails stops neither the others nor the removal", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "fails"), { id: "fails", permissions: ["agent-read"] }), ["agent-read"]);
    const heard: string[] = [];
    w.importer.onRemove(async () => { throw new Error("made-up failure"); });
    w.importer.onRemove(() => { throw new Error("made-up failure, thrown at once"); });
    w.importer.onRemove(async (id) => { heard.push(id); });
    const stop = w.importer.onRemove(async (id) => { heard.push(`unregistered:${id}`); });
    stop();
    expect(await w.importer.remove("fails")).toEqual({ ok: false, reason: NOT_FORGOTTEN });
    expect(heard).toEqual(["fails", "fails"]);
    expect(w.installed.sourceOf("fails")).toBeUndefined();
    expect(Object.keys(await grantsFile())).not.toContain("fails");
  });

  it.skipIf(POSIX_ONLY)("a remove whose record cannot be saved is refused and leaves it installed with its grants", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "stays"), { id: "stays", permissions: ["agent-read"] }), ["agent-read"]);
    const heard: string[] = [];
    w.importer.onRemove(async (id) => { heard.push(id); });
    await chmod(userData, 0o500);
    let result;
    try {
      result = await w.importer.remove("stays");
    } finally {
      await chmod(userData, 0o700);
    }
    expect(result).toEqual({ ok: false, reason: "The microapp could not be removed." });
    // The listeners ran before the files were to go; nothing after the failed uninstall did.
    expect(heard).toEqual(["stays"]);
    // No longer marked, so its starts are not refused for good.
    expect(w.importer.removing("stays")).toBe(false);
    expect(w.installed.get("stays")?.id).toBe("stays");
    expect(await entries(importedDir)).toEqual(["stays"]);
    expect(on(w, "stays")).toEqual(["agent-read"]);
  });

  it("a new import whose grants cannot be saved is taken out again and holds nothing", async () => {
    const w = await world();
    vi.spyOn(w.grants, "approve").mockRejectedValueOnce(new Error("made-up failure"));
    const staged = await w.importer.stageFolder(await app(join(sources, "unsaved"), { id: "unsaved", permissions: ["agent-read"] }));
    expect(await w.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: false, reason: "Lobby couldn't add this app." });
    expect(w.installed.sourceOf("unsaved")).toBeUndefined();
    expect(await entries(importedDir)).toEqual([]);
    expect(Object.keys(await grantsFile())).not.toContain("unsaved");
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("an update whose grants cannot be saved stays installed with everything it added off", async () => {
    const w = await world();
    const from = await app(join(sources, "readded"), { id: "readded", permissions: ["agent-read", "camera"] });
    await imported(w, from, ["agent-read", "camera"]);
    // Version 2 drops the camera, which leaves its old "on" in grants.json; version 3 asks for it again.
    await app(from, { id: "readded", version: "2.0.0", permissions: ["agent-read"] });
    expect(await w.importer.approve((await w.importer.stageUpdate("readded")).token, ["agent-read"])).toEqual({ ok: true, id: "readded" });
    await app(from, { id: "readded", version: "3.0.0", permissions: ["agent-read", "camera"], network: ["api.example.com"] });
    const staged = await w.importer.stageUpdate("readded");
    expect(staged.update?.added).toEqual(["camera", "domain:api.example.com"]);
    vi.spyOn(w.grants, "approve").mockRejectedValueOnce(new Error("made-up failure"));
    expect(await w.importer.approve(staged.token, ["agent-read", "camera", "domain:api.example.com"])).toEqual({
      ok: false, reason: "The update is installed, but its permissions could not be saved. Everything it added is off.",
    });
    expect(w.installed.get("readded")?.version).toBe("3.0.0");
    expect(on(w, "readded")).toEqual(["agent-read"]);
  });

  it("onApproved is told after the switches are written, for an import, an update and a review again, and never on a refusal, an unsaved update or a cancel", async () => {
    // Each listener reads grants.json the moment it is told.
    const listen = (w: World) => {
      const told: [string, unknown][] = [];
      w.importer.onApproved((id) => { told.push([id, JSON.parse(readFileSync(join(userData, "grants.json"), "utf8"))[id]]); });
      return told;
    };
    const w = await world();
    w.importer.onApproved(() => { throw new Error("made-up failure"); });
    const told = listen(w);
    const gone: string[] = [];
    w.importer.onApproved((id) => { gone.push(id); })();

    const from = await app(join(sources, "told"), { id: "told", permissions: ["agent-read", "camera"] });
    await imported(w, from, ["agent-read"]);
    expect(told).toEqual([["told", { "agent-read": true, camera: false }]]);

    // A refusal and a cancel are not told.
    const refusedImport = await w.importer.stageFolder(await app(join(sources, "never"), { id: "never", permissions: ["agent-read"] }));
    expect(await w.importer.approve(refusedImport.token, ["camera"])).toMatchObject({ ok: false });
    expect(await w.importer.approve("no-such-token", [])).toEqual({ ok: false, reason: NO_REVIEW });
    await app(from, { id: "told", version: "2.0.0", permissions: ["agent-read", "camera"], network: ["api.example.com"] });
    await w.importer.discard((await w.importer.stageUpdate("told")).token);
    expect(told).toHaveLength(1);

    // An update.
    expect(await w.importer.approve((await w.importer.stageUpdate("told")).token, ["agent-read", "camera", "domain:api.example.com"]))
      .toEqual({ ok: true, id: "told" });
    expect(told).toEqual([["told", { "agent-read": true, camera: false }],
      ["told", { "agent-read": true, camera: false, "domain:api.example.com": true }]]);

    // An update whose switches could not be saved is not told.
    await app(from, { id: "told", version: "2.1.0", permissions: ["agent-read", "camera"], network: ["api.example.com", "cdn.example.com"] });
    vi.spyOn(w.grants, "approve").mockRejectedValueOnce(new Error("made-up failure"));
    expect(await w.importer.approve((await w.importer.stageUpdate("told")).token, ["agent-read", "camera", "domain:api.example.com",
      "domain:cdn.example.com"])).toMatchObject({ ok: false, reason: "The update is installed, but its permissions could not be saved. Everything it added is off." });
    expect(told).toHaveLength(2);

    // A review again: cancelled first, then approved.
    await editInstalled("told", { version: "3.0.0", permissions: ["agent-read", "camera"], network: ["api.example.com"] });
    const again = await world();
    const toldAgain = listen(again);
    await again.importer.discard((await again.importer.stageUpdate("told")).token);
    expect(toldAgain).toEqual([]);
    expect(await again.importer.approve((await again.importer.stageUpdate("told")).token, ["agent-read"])).toEqual({ ok: true, id: "told" });
    expect(toldAgain).toEqual([["told", { "agent-read": true, camera: false, "domain:api.example.com": false }]]);
    expect(gone).toEqual([]);
  });

  it("Review again stages Lobby's own copy of a microapp changed on disk as an update from its recorded version", async () => {
    const w = await world();
    const tool = { name: "add_note", description: "Adds a note.", inputSchema: { type: "object", properties: { text: { type: "string" } } } };
    const from = await app(join(sources, "edited"), { id: "edited", permissions: ["agent-read", "camera", "sessions"], network: ["api.example.com"],
      folders: [{ purpose: "notes", write: false }], tools: [tool] });
    await imported(w, from, ["agent-read", "camera", "domain:api.example.com"]);
    // The source folder is gone: Review again never reads it.
    await rm(from, { recursive: true });
    await editInstalled("edited", { version: "2.0.0", permissions: ["agent-read", "camera", "microphone"], network: ["api.example.com", "cdn.example.com"],
      folders: [{ purpose: "notes", write: false }], tools: [tool, { ...tool, name: "read_notes" }] });

    const again = await world();
    expect(again.installed.changedOnDisk()).toEqual([{ id: "edited", name: "Imported" }]);
    checked.dirs = [];
    const staged = await again.importer.stageUpdate("edited");
    expect(staged.refusal).toBeUndefined();
    expect(staged).toMatchObject({ id: "edited", version: "2.0.0", source: { kind: "folder", path: from } });
    expect(staged.update).toEqual({ fromVersion: "1.0.0", added: ["camera", "microphone", "domain:cdn.example.com", "folder:0"], removed: ["sessions"],
      toolsChanged: ["add_note", "read_notes"], needsApproval: true });
    // A stored normal switch is kept and an added normal key starts on; every strong key, stored on or not, and every folder
    // start off.
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["agent-read", true], ["camera", false], ["microphone", false],
      ["domain:api.example.com", true], ["domain:cdn.example.com", true], ["folder:0", false]]);
    expect(checked.dirs).toHaveLength(1);
    expect(checked.dirs[0]!.startsWith(stagingDir + sep)).toBe(true);
    expect(await entries(stagingDir)).toHaveLength(1);
    // Nothing is installed or switched before approve.
    expect(again.installed.get("edited")).toBeUndefined();
    expect(again.installed.changedOnDisk()).toEqual([{ id: "edited", name: "Imported" }]);
    await again.importer.discard(staged.token);

    // With grants.json unreadable, every key counts as added and none starts on.
    await rm(join(userData, "grants.json"));
    await mkdir(join(userData, "grants.json"));
    const unreadable = await world();
    const blind = await unreadable.importer.stageUpdate("edited");
    expect(blind.update).toMatchObject({ added: ["agent-read", "camera", "microphone", "domain:api.example.com", "domain:cdn.example.com", "folder:0"],
      removed: [], needsApproval: true });
    expect(blind.asks.filter((a) => a.startOn)).toEqual([]);
    await unreadable.importer.discard(blind.token);
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("approving a microapp changed on disk records its new digest and lists it again, also after a reload", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "approved-again"), { id: "approved-again", permissions: ["agent-read"] }), ["agent-read"]);
    await editInstalled("approved-again", { version: "1.1.0", description: "Changed on disk.", permissions: ["agent-read"] });

    const again = await world();
    expect(again.installed.get("approved-again")).toBeUndefined();
    const staged = await again.importer.stageUpdate("approved-again");
    expect(await again.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: true, id: "approved-again" });
    for (const view of [again, await world()]) {
      expect(view.installed.get("approved-again")?.version).toBe("1.1.0");
      expect(view.installed.get("approved-again")?.description).toBe("Changed on disk.");
      expect(view.installed.changedOnDisk()).toEqual([]);
      expect(on(view, "approved-again")).toEqual(["agent-read"]);
    }
    const record = await recordOf("approved-again");
    expect(record?.version).toBe("1.1.0");
    expect(record?.manifestDigest).toBe(sha256(await readFile(join(importedDir, "approved-again", "lobby.json"))));
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("cancelling the review of a microapp changed on disk leaves its folder, installed.json and grants.json byte for byte and keeps it blocked", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "cancelled"), { id: "cancelled", permissions: ["agent-read", "camera"] }), ["agent-read"]);
    await editInstalled("cancelled", { version: "2.0.0", permissions: ["agent-read", "camera"], network: ["api.example.com"] });

    const again = await world();
    const before = await snapshot("cancelled");
    const staged = await again.importer.stageUpdate("cancelled");
    expect(staged.refusal).toBeUndefined();
    await again.importer.discard(staged.token);
    expect(await snapshot("cancelled")).toEqual(before);
    expect(await entries(stagingDir)).toEqual([]);
    for (const view of [again, await world()]) {
      expect(view.installed.changedOnDisk()).toEqual([{ id: "cancelled", name: "Imported" }]);
      expect(view.installed.get("cancelled")).toBeUndefined();
      expect(view.grants.has("cancelled", "agent-read")).toBe(false);
    }
    expect(await again.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: false, reason: NO_REVIEW });
  });

  it("a permission switched off before a microapp changed on disk stays off after it is approved again", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "kept-off-again"), { id: "kept-off-again", permissions: ["agent-read", "camera"] }), ["agent-read", "camera"]);
    await w.grants.set("kept-off-again", "agent-read", false);
    await w.grants.set("kept-off-again", "camera", false);
    await editInstalled("kept-off-again", { version: "2.0.0", permissions: ["agent-read", "camera"] });

    const again = await world();
    const staged = await again.importer.stageUpdate("kept-off-again");
    // A strong key counts as added, so it starts off and stays off unless switched on in the review.
    expect(staged.update?.added).toEqual(["camera"]);
    expect(staged.asks.map((a) => [a.key, a.weight, a.startOn])).toEqual([["agent-read", "normal", false], ["camera", "strong", false]]);
    // A normal key stored off stays off, though on names it.
    expect(await again.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: true, id: "kept-off-again" });
    expect(on(again, "kept-off-again")).toEqual([]);
    expect((await grantsFile())["kept-off-again"]).toEqual({ "agent-read": false, camera: false });
  });

  it("every folder of a microapp changed on disk is off after it is approved again", async () => {
    const w = await world();
    const folders = [{ purpose: "notes", write: false }, { purpose: "drafts", write: true }];
    await imported(w, await app(join(sources, "folders-again"), { id: "folders-again", permissions: ["agent-read"], folders }), ["agent-read"]);
    for (const index of [0, 1]) {
      const chosen = join(tmp, `chosen-again-${index}`);
      await mkdir(chosen);
      expect(await w.folders.choose("folders-again", index, await realpath(chosen))).toEqual({ ok: true });
    }
    expect(on(w, "folders-again")).toEqual(["agent-read", "folder:0", "folder:1"]);
    // The same folder entries: still counted as added, since their purpose was not kept.
    await editInstalled("folders-again", { version: "2.0.0", permissions: ["agent-read"], folders });

    const again = await world();
    const staged = await again.importer.stageUpdate("folders-again");
    expect(staged.update?.added).toEqual(["folder:0", "folder:1"]);
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["agent-read", true], ["folder:0", false], ["folder:1", false]]);
    expect(await again.importer.approve(staged.token, ["agent-read", "folder:0", "folder:1"])).toEqual({ ok: true, id: "folders-again" });
    expect(on(again, "folders-again")).toEqual(["agent-read"]);
    expect((await grantsFile())["folders-again"]).toEqual({ "agent-read": true, "folder:0": false, "folder:1": false });
  });

  it("a microapp changed on disk with no tools and no new keys still needs approval", async () => {
    const w = await world();
    await imported(w, await app(join(sources, "plain-again"), { id: "plain-again", permissions: ["agent-read"] }), ["agent-read"]);
    await editInstalled("plain-again", { description: "Only the words changed.", permissions: ["agent-read"] });

    const again = await world();
    const staged = await again.importer.stageUpdate("plain-again");
    expect(staged.update).toEqual({ fromVersion: "1.0.0", added: [], removed: [], toolsChanged: [], needsApproval: true });
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["agent-read", true]]);
    expect(await again.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: true, id: "plain-again" });
    expect(on(again, "plain-again")).toEqual(["agent-read"]);
  });

  it("a microapp changed on disk whose lobby.json is missing, invalid or holds another id is refused with fixed words and leaves nothing staged", async () => {
    const w = await world();
    for (const id of ["no-manifest", "bad-json", "other-id"]) await imported(w, await app(join(sources, id), { id }));
    await rm(join(importedDir, "no-manifest", "lobby.json"));
    await writeFile(join(importedDir, "bad-json", "lobby.json"), "{ not json");
    await editInstalled("other-id", { id: "someone-else" });

    const again = await world();
    const before = { installed: await readFile(join(userData, "installed.json"), "utf8"), grants: await readFile(join(userData, "grants.json"), "utf8") };
    const refusals: Record<string, string> = { "no-manifest": "There's no lobby.json in this folder.", "bad-json": "lobby.json isn't valid JSON.",
      "other-id": OTHER_ID };
    for (const [id, refusal] of Object.entries(refusals)) {
      const staged = await again.importer.stageUpdate(id);
      expect(staged.refusal, id).toBe(refusal);
      expect(staged.asks).toEqual([]);
      expect(await again.importer.approve(staged.token, [])).toEqual({ ok: false, reason: refusal });
    }
    expect(await entries(stagingDir)).toEqual([]);
    expect(await readFile(join(userData, "installed.json"), "utf8")).toBe(before.installed);
    expect(await readFile(join(userData, "grants.json"), "utf8")).toBe(before.grants);
    expect(again.installed.changedOnDisk().map((c) => c.id)).toEqual(["no-manifest", "bad-json", "other-id"]);
  });

  it("a microapp changed on disk whose folder is now a link is refused and nothing it points to is staged", async () => {
    const w = await world();
    for (const id of ["linked", "filed"]) await imported(w, await app(join(sources, id), { id }));
    // The folder swapped for a link to a folder holding a valid microapp of the same id, and for a plain file.
    const elsewhere = await app(join(tmp, "elsewhere"), { id: "linked", version: "9.0.0" });
    await rename(join(importedDir, "linked"), join(tmp, "linked-aside"));
    await symlink(elsewhere, join(importedDir, "linked"));
    await rm(join(importedDir, "filed"), { recursive: true });
    await writeFile(join(importedDir, "filed"), "made-up");

    const again = await world();
    expect(again.installed.changedOnDisk().map((c) => c.id)).toEqual(["linked", "filed"]);
    checked.dirs = [];
    for (const id of ["linked", "filed"]) {
      const staged = await again.importer.stageUpdate(id);
      expect(staged.refusal, id).toBe(NOT_COPIED);
      expect(await again.importer.approve(staged.token, [])).toEqual({ ok: false, reason: NOT_COPIED });
    }
    expect(checked.dirs).toEqual([]);
    expect(await entries(stagingDir)).toEqual([]);
    expect(again.installed.get("linked")).toBeUndefined();
  });

  it("every imported kind changed on disk can be reviewed again, and its record then claims no commit or digest", async () => {
    const w = await world();
    const kinds: Record<string, Source> = {
      "kind-folder": { kind: "folder", path: join(sources, "kind-folder") },
      "kind-git": { kind: "git", url: "https://example.com/made-up.git", commit: "a".repeat(40), subfolder: "app" },
      "kind-draft": { kind: "draft", draft: "made-up-draft" },
      "kind-session": { kind: "session", digest: "d".repeat(64) },
    };
    for (const [id, source] of Object.entries(kinds)) {
      await w.installed.install(await app(join(sources, id), { id }), source);
      await editInstalled(id, { version: "2.0.0" });
    }
    const after: Record<string, Source> = { ...kinds, "kind-git": { kind: "git", url: "https://example.com/made-up.git", subfolder: "app" },
      "kind-session": { kind: "session" } };

    // The recorded source is never fetched.
    const fetchGit = vi.fn(async () => ({ dir: await app(join(sources, "never")), source: { kind: "git", url: "", commit: "" } as Source }));
    const again = await world({ fetchGit });
    for (const id of Object.keys(kinds)) {
      const staged = await again.importer.stageUpdate(id);
      expect(staged.refusal, id).toBeUndefined();
      expect(staged.source, id).toEqual(after[id]);
      expect(await again.importer.approve(staged.token, []), id).toEqual({ ok: true, id });
      expect(again.installed.sourceOf(id), id).toEqual(after[id]);
    }
    expect(fetchGit).not.toHaveBeenCalled();
    expect(again.installed.changedOnDisk()).toEqual([]);
    expect((await recordOf("kind-git"))?.source).not.toHaveProperty("commit");
    expect((await recordOf("kind-git"))?.source).toEqual(after["kind-git"]);
    expect((await recordOf("kind-session"))?.source).not.toHaveProperty("digest");
    expect((await recordOf("kind-session"))?.source).toEqual({ kind: "session" });
    expect((await recordOf("kind-folder"))?.source).toEqual(kinds["kind-folder"]);
    expect((await recordOf("kind-draft"))?.source).toEqual(kinds["kind-draft"]);
    for (const id of Object.keys(kinds)) expect((await world()).installed.get(id)?.version, id).toBe("2.0.0");
  });

  it("a review of a microapp changed on disk is refused at approve once the id is listed again or removed", async () => {
    const w = await world();
    for (const id of ["listed-again", "removed-meanwhile"]) {
      await imported(w, await app(join(sources, id), { id, permissions: ["agent-read"] }), ["agent-read"]);
      await editInstalled(id, { version: "2.0.0", permissions: ["agent-read"] });
    }

    const again = await world();
    const first = await again.importer.stageUpdate("listed-again");
    const second = await again.importer.stageUpdate("listed-again");
    expect(await again.importer.approve(first.token, ["agent-read"])).toEqual({ ok: true, id: "listed-again" });
    expect(await again.importer.approve(second.token, ["agent-read"])).toEqual({ ok: false, reason: NO_UPDATE });

    const staged = await again.importer.stageUpdate("removed-meanwhile");
    expect(staged.refusal).toBeUndefined();
    expect(await again.importer.remove("removed-meanwhile")).toEqual({ ok: true });
    expect(await again.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: false, reason: NO_UPDATE });
    expect(again.installed.sourceOf("removed-meanwhile")).toBeUndefined();
    expect(await entries(importedDir)).toEqual(["listed-again"]);
    expect(await entries(stagingDir)).toEqual([]);
  });

  it("a strong key an earlier update dropped, still stored on, starts off when a microapp changed on disk declares it again, and a normal one is kept on", async () => {
    const w = await world();
    const from = await app(join(sources, "dropped-again"), { id: "dropped-again", permissions: ["agent-read", "camera"], network: ["api.example.com"] });
    await imported(w, from, ["agent-read", "camera", "domain:api.example.com"]);
    // Version 2 drops the camera and the domain, which leaves their old "on" in grants.json.
    await app(from, { id: "dropped-again", version: "2.0.0", permissions: ["agent-read"] });
    expect(await w.importer.approve((await w.importer.stageUpdate("dropped-again")).token, ["agent-read"])).toEqual({ ok: true, id: "dropped-again" });
    expect((await grantsFile())["dropped-again"]).toEqual({ "agent-read": true, camera: true, "domain:api.example.com": true });
    // A hand edit asks for both again. The camera is strong, so it counts as added whatever is stored. Without the earlier
    // manifest, the domain's stored switch is all there is to go on, so it is kept on.
    await editInstalled("dropped-again", { version: "2.0.1", permissions: ["agent-read", "camera"], network: ["api.example.com"] });

    const again = await world();
    const staged = await again.importer.stageUpdate("dropped-again");
    expect(staged.update).toMatchObject({ fromVersion: "2.0.0", added: ["camera"], removed: [], needsApproval: true });
    expect(staged.asks.map((a) => [a.key, a.startOn])).toEqual([["agent-read", true], ["camera", false], ["domain:api.example.com", true]]);
    // Approved with the switches as the review starts them.
    const keys = staged.asks.filter((a) => a.startOn).map((a) => a.key);
    expect(await again.importer.approve(staged.token, keys)).toEqual({ ok: true, id: "dropped-again" });
    expect(on(again, "dropped-again")).toEqual(["agent-read", "domain:api.example.com"]);
  });

  it("a strong permission stored on starts off when a microapp changed on disk is reviewed again", async () => {
    const w = await world();
    for (const id of ["strong-left-off", "strong-switched-on"]) {
      await imported(w, await app(join(sources, id), { id, permissions: ["agent-read", "camera", "commands"] }), ["agent-read", "camera", "commands"]);
      await editInstalled(id, { version: "2.0.0", permissions: ["agent-read", "camera", "commands"] });
    }

    const again = await world();
    const on1 = await again.importer.stageUpdate("strong-left-off");
    expect(on1.update?.added).toEqual(["commands", "camera"]);
    expect(on1.asks.map((a) => [a.key, a.weight, a.startOn])).toEqual([["agent-read", "normal", true], ["commands", "strongest", false],
      ["camera", "strong", false]]);
    // Left as the review starts them, both strong keys end off.
    expect(await again.importer.approve(on1.token, ["agent-read"])).toEqual({ ok: true, id: "strong-left-off" });
    expect((await grantsFile())["strong-left-off"]).toEqual({ "agent-read": true, camera: false, commands: false });
    // Switched on again in the review, a strong key is on.
    const on2 = await again.importer.stageUpdate("strong-switched-on");
    expect(await again.importer.approve(on2.token, ["agent-read", "camera"])).toEqual({ ok: true, id: "strong-switched-on" });
    expect(on(again, "strong-switched-on")).toEqual(["agent-read", "camera"]);
  });

  it("Check for update works from the recorded folder after a microapp changed on disk is approved again", async () => {
    const w = await world();
    const from = await app(join(sources, "updated-again"), { id: "updated-again", permissions: ["agent-read"] });
    await imported(w, from, ["agent-read"]);
    const git: Source = { kind: "git", url: "https://example.com/made-up.git", commit: "a".repeat(40) };
    await w.installed.install(await app(join(sources, "cloned-again"), { id: "cloned-again" }), git);
    await editInstalled("updated-again", { version: "1.0.1", permissions: ["agent-read"] });
    await editInstalled("cloned-again", { version: "1.0.1" });

    const fetched = await app(join(userData, "fetched", "cloned-again"), { id: "cloned-again", version: "2.0.0" });
    const newer: Source = { ...git, commit: "b".repeat(40) };
    const calls: unknown[][] = [];
    const again = await world({ fetchGit: async (url, subfolder) => { calls.push([url, subfolder]); return { dir: fetched, source: newer }; } });
    const keys: Record<string, PermissionKey[]> = { "updated-again": ["agent-read"], "cloned-again": [] };
    for (const [id, on] of Object.entries(keys)) {
      expect(await again.importer.approve((await again.importer.stageUpdate(id)).token, on)).toEqual({ ok: true, id });
    }
    expect(calls).toEqual([]);

    // The folder it was added from gets a new version: Check for update stages it from there, as for any listed import.
    await app(from, { id: "updated-again", version: "2.0.0", permissions: ["agent-read", "camera"] });
    const staged = await again.importer.stageUpdate("updated-again");
    expect(staged.refusal).toBeUndefined();
    expect(staged.source).toEqual({ kind: "folder", path: from });
    expect(staged.update).toEqual({ fromVersion: "1.0.1", added: ["camera"], removed: [], toolsChanged: [], needsApproval: true });
    expect(await again.importer.approve(staged.token, ["agent-read"])).toEqual({ ok: true, id: "updated-again" });
    expect(again.installed.get("updated-again")?.version).toBe("2.0.0");
    expect(on(again, "updated-again")).toEqual(["agent-read"]);

    // A git one is fetched again from its recorded address, which re-approval kept.
    const cloned = await again.importer.stageUpdate("cloned-again");
    expect(calls).toEqual([["https://example.com/made-up.git", undefined]]);
    expect(cloned.update).toMatchObject({ fromVersion: "1.0.1", needsApproval: false });
    expect(await again.importer.approve(cloned.token, [])).toEqual({ ok: true, id: "cloned-again" });
    expect(again.installed.sourceOf("cloned-again")).toEqual(newer);
  });

  it("no review field and no reason holds the staging folder's path or the source's path", async () => {
    const w = await world({ importLimits: { maxFiles: 5, maxBytes: 1024 * 1024 } });
    const outside = await app(join(sources, "outside-link"), { id: "outside-link" });
    await symlink(tmp, join(outside, "escape"));
    const many = await app(join(sources, "too-many"), { id: "too-many" });
    for (const n of [1, 2, 3, 4, 5]) await writeFile(join(many, `f${n}.txt`), "x");
    const broken = join(sources, "broken");
    await mkdir(broken);
    await writeFile(join(broken, "lobby.json"), "{ not json");
    const missingFile = await app(join(sources, "missing-file"), { id: "missing-file", icon: "icon.png" });
    const fine = await app(join(sources, "fine"), { id: "fine", permissions: ["agent-read"], folders: [{ purpose: "notes", write: false }] });

    const reviews: Staged[] = [];
    for (const path of [outside, many, broken, missingFile, join(sources, "not-there"), userData, fine,
      await app(join(sources, "lobby-name"), { id: "lobby-name", name: "Lobby" }), await app(join(sources, "local"), { id: "local", service: "x/" })]) {
      reviews.push(await w.importer.stageFolder(path));
    }
    reviews.push(await w.importer.stageFolder(fine, { kind: "draft", draft: "made-up-draft" }));
    reviews.push(await w.importer.stageUpdate("never-installed"));
    const reasons: string[] = [];
    for (const r of reviews) {
      const result = await w.importer.approve(r.token, ["agent-read"]);
      if (!result.ok) reasons.push(result.reason);
    }
    for (const r of [await w.importer.remove("fine"), await w.importer.remove("glance"), await w.importer.remove("never-installed")]) {
      if (!r.ok) reasons.push(r.reason);
    }
    expect(reviews.filter((r) => r.refusal !== undefined)).toHaveLength(9);

    const realTmp = await realpath(tmp);
    for (const r of reviews) {
      const { source: _source, ...rest } = r;
      const text = JSON.stringify(rest);
      for (const path of [tmp, realTmp, stagingDir, sources, basename(tmp)]) expect(text, r.refusal).not.toContain(path);
    }
    for (const reason of reasons) {
      expect(reason).not.toContain(basename(tmp));
      expect(reason).not.toContain(sep);
    }

    // Review again, from Lobby's own copy: one review that opens and one refused. The opened one's second token is
    // refused at approve. Only a folder source's path, the recorded one, is in a review.
    await imported(w, await app(join(sources, "again-opens"), { id: "again-opens" }));
    await imported(w, await app(join(sources, "again-refused"), { id: "again-refused" }));
    await editInstalled("again-opens", { version: "2.0.0" });
    await writeFile(join(importedDir, "again-refused", "lobby.json"), "{ not json");
    const later = await world({ importLimits: { maxFiles: 5, maxBytes: 1024 * 1024 } });
    const again = [await later.importer.stageUpdate("again-opens"), await later.importer.stageUpdate("again-opens"),
      await later.importer.stageUpdate("again-refused")];
    expect(again.map((r) => r.refusal === undefined)).toEqual([true, true, false]);
    const againReasons: string[] = [];
    for (const r of again) {
      const result = await later.importer.approve(r.token, []);
      if (!result.ok) againReasons.push(result.reason);
    }
    expect(againReasons).toHaveLength(2);
    const realImported = await realpath(importedDir);
    for (const r of again) {
      const { source, ...rest } = r;
      expect(source).toEqual({ kind: "folder", path: join(sources, r.refusal === undefined ? "again-opens" : "again-refused") });
      for (const path of [importedDir, realImported, stagingDir]) expect(JSON.stringify(r), r.refusal).not.toContain(path);
      for (const path of [tmp, realTmp, sources, basename(tmp)]) expect(JSON.stringify(rest), r.refusal).not.toContain(path);
    }
    for (const reason of againReasons) {
      expect(reason).not.toContain(basename(tmp));
      expect(reason).not.toContain(sep);
    }
  });
});

// A stand-in for the task service: like the real one, cancelTask denies the task's asks and then sends its done.
// It records what onCancel saw when each task was cancelled.
class FakeTasks implements TaskService {
  readonly broker = new PermissionBroker();
  cancelled: Record<string, unknown>[] = [];
  prompted = 0;
  onCancel: () => Record<string, unknown> = () => ({});
  private readonly listeners = new Set<(taskId: string, e: TaskEvent) => void>();
  private readonly running = new Set<string>();
  private n = 0;

  async harnesses() {
    return [];
  }
  async openSession(_harness: HarnessId, _req: SessionRequest) {
    return `session-${++this.n}`;
  }
  async prompt() {
    this.prompted += 1;
    const taskId = `task-${++this.n}`;
    this.running.add(taskId);
    return taskId;
  }
  onTaskEvent(cb: (taskId: string, e: TaskEvent) => void) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
  async cancelTask(taskId: string) {
    if (!this.running.has(taskId)) throw new Error("No running task with that id");
    this.cancelled.push({ taskId, ...this.onCancel() });
    this.broker.denyAllFor(taskId);
    this.running.delete(taskId);
    for (const cb of [...this.listeners]) cb(taskId, { type: "done", outcome: "cancelled" });
  }
  async closeSession() {}
  onPermissions(cb: (pending: PermissionAsk[]) => void) {
    return this.broker.onChange(cb);
  }
  answerPermission(id: string, allow: boolean) {
    this.broker.answer(id, allow);
  }
  async close() {}
}
