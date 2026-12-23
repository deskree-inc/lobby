import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HarnessId } from "../../shared/types";
import { createCommands, type Surfaces, type Where } from "../commands";
import type { PermissionAsk, SessionRequest, TaskEvent } from "../connectors/types";
import { createDirectCommands, type CommandAnswer } from "../host/run-command";
import { PermissionBroker } from "../permissions/broker";
import { createApprovals } from "../servers/approvals";
import type { TaskService } from "../tasks/service";
import { createMicroappTasks } from "./agent";
import { loadAgentGate } from "./agent-gate";
import { loadFolderGrants } from "./folders";
import { loadGrants } from "./grants";
import { createImporter, type Importer } from "./importer";
import { loadInstalled, type Source } from "./installed";
import type { PermissionKey } from "./manifest";
import { createMicroappSettings, forgetOnRemove, type MicroappSettingsEntry } from "./settings";
import { stateStore } from "./state";

// These need what Windows does not have (ADR 0070): a save made to fail by chmod, a FIFO, a file name Windows refuses,
// a relative path to another drive, or an executable script.
const POSIX_ONLY = process.platform === "win32";

const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const PAGE = "<!doctype html><title>Fixture</title>";

const SHIPPED = "This microapp comes with Lobby. You can take its widget off the board and switch off what it may use.";
const NO_REVIEW = "There is no open review with that token.";
const ENDED = { ok: false, reason: "The command was ended before it finished." };

// The words of each permission the tests use, as words.ts gives them.
const SESSIONS = "See each session's folder, title and status.";
const AGENT_READ = "Your agent reads this app's folder and answers.";
const COMMANDS = "Run any program on this Mac as you.";

// Small programs written into the test's own folder, outside every folder a microapp can write, each started by its
// first line with this node; the one that waits ends itself within 20 s. A file they are given is a plain name in
// the test's folder, so an argument holds no path and Always can be offered.
const SCRIPTS: Record<string, string> = {
  "marker.js": `require("node:fs").writeFileSync(at(process.argv[2]), "ran");`,
  "wait.js": `require("node:fs").writeFileSync(at(process.argv[2]), String(process.pid)); setTimeout(() => {}, 20000);`,
};

// The microapps the tests make; each one's direct commands are stopped after every test.
const IDS = ["glance", "notes", "other"];

let tmp: string;
let shippedDir: string;
let userData: string;
let importedDir: string;
let stagingDir: string;
let sources: string;
let scripts: string;
let answer: CommandAnswer;
let cleanups: (() => Promise<void>)[];

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-settings-"));
  shippedDir = join(tmp, "shipped");
  userData = join(tmp, "data");
  importedDir = join(userData, "microapps");
  stagingDir = join(userData, "staging");
  sources = join(tmp, "sources");
  scripts = join(tmp, "scripts");
  await mkdir(importedDir, { recursive: true });
  await mkdir(sources);
  await mkdir(scripts);
  const head = `#!${process.execPath}\nconst at = (name) => require("node:path").join(__dirname, "..", name);\n`;
  for (const [name, body] of Object.entries(SCRIPTS)) writeFileSync(join(scripts, name), head + body, { mode: 0o755 });
  // A shipped microapp, glance, which holds what it declares at first sight.
  await app(join(shippedDir, "glance"), { id: "glance", name: "Glance", permissions: ["sessions"] });
  answer = "always";
  cleanups = [];
});

afterEach(async () => {
  for (const cleanup of cleanups) await cleanup();
  await rm(tmp, { recursive: true, force: true });
});

// A microapp folder with a valid lobby.json and page.html at `at`.
async function app(at: string, fields: Record<string, unknown> = {}): Promise<string> {
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "lobby.json"), JSON.stringify({ id: "notes", name: "Notes", version: "1.0.0", description: "A made-up microapp.",
    page: "page.html", permissions: [], ...fields }));
  await writeFile(join(at, "page.html"), PAGE);
  return at;
}

// A surface that remembers what is open.
function fakeSurfaces(): Surfaces {
  const opened = new Map<string, Where>();
  return {
    where: (id) => opened.get(id) ?? "no",
    open: async (id, where) => { opened.set(id, where); },
    close: async (id) => { opened.delete(id); },
    bringForward: () => undefined,
  };
}

const workDir = (id: string) => join(userData, "microapp-data", id, "work");

// Lobby's services as index.ts makes them, each on the temp user-data folder, the importer told to every start
// path, and the settings service over them. Direct commands offer Always, so a command can be remembered.
async function world(opts: { fetchGit?: (url: string, subfolder: string | undefined, opts: { login: boolean }) => Promise<{ dir: string; source: Source }> } = {}) {
  const installed = await loadInstalled({ shippedDir, importedDir, recordsFile: join(userData, "installed.json") });
  const grants = await loadGrants(userData, installed, { firstSightGrant: (id) => installed.sourceOf(id)?.kind === "shipped" });
  const state = stateStore(join(userData, "microapp-data"), { maxBytes: 64 * 1024 });
  const gate = await loadAgentGate(userData, {
    allowed: (id, mode) => grants.has(id, mode === "acting" ? "agent-act" : "agent-read"),
    windowMs: 60 * 60 * 1000, capRange: [1, 100], now: Date.now, knownIds: () => installed.list().map((m) => m.id),
  });
  let importer: Importer | undefined;
  const removing = (id: string) => importer?.removing(id) === true;
  const commands = createCommands({ registry: installed, dir: userData, layout: { widgets: [] }, surfaces: fakeSurfaces(), removing });
  const folders = await loadFolderGrants(userData, { registry: installed, grants });
  importer = createImporter({ installed, grants, state, gate, commands, stagingDir, importLimits: LIMITS,
    ...(opts.fetchGit ? { fetchGit: opts.fetchGit } : {}) });
  const direct = createDirectCommands({
    dir: userData, grants, registry: installed, workDir, env: ["HOME", "PATH", "USER", "LANG"], ask: async () => answer,
    maxOutputBytes: 1024 * 1024, maxTimeoutMs: 20_000,
    installOf: (id) => {
      const m = installed.get(id);
      if (m === undefined) return undefined;
      if (installed.sourceOf(id)?.kind === "shipped") return `shipped:${m.dir}`;
      const record = installed.recordOf(id);
      return record === undefined ? undefined : `imported:${record.approvedAt}:${record.manifestDigest}`;
    },
    writableFolders: (id) => [join(userData, "microapp-data", id)], offerAlways: true, removing,
  });
  cleanups.push(async () => {
    for (const id of IDS) direct.stopAll(id);
    // A forget still writing when the test ends is let finish first.
    await Promise.all(IDS.map((id) => direct.forgetAll(id).catch(() => undefined)));
  });
  const settings = createMicroappSettings({ dir: userData, installed, grants, gate, importer, commands: direct, folders });
  return { installed, grants, gate, folders, importer, direct, settings };
}
type World = Awaited<ReturnType<typeof world>>;

// The imported microapp the tests share: one of each kind of key, and one folder to read.
const NOTES = { id: "notes", name: "Notes", version: "1.2.0", permissions: ["sessions", "agent-read", "commands"], network: ["api.example.com"],
  uses: [{ microapp: "glance", tools: ["echo"] }], folders: [{ purpose: "the notes to read", write: false }] };

// Staged and approved through the settings service with `on`, and its id given back.
async function imported(w: World, fields: Record<string, unknown> = NOTES, on: PermissionKey[] = ["agent-read", "commands"]): Promise<string> {
  const staged = await w.settings.stageFolder(await app(join(sources, String(fields.id)), fields));
  expect(staged.refusal).toBeUndefined();
  expect(await w.settings.approve(staged.token, on)).toEqual({ ok: true, id: staged.id });
  return staged.id;
}

// A folder the person picks.
async function picked(name: string): Promise<string> {
  const at = join(tmp, name);
  await mkdir(at, { recursive: true });
  return at;
}

const exe = (script: string, ...args: string[]) => [join(scripts, script), ...args];
const made = (name: string) => existsSync(join(tmp, name));
const entryOf = (w: World, id: string): MicroappSettingsEntry | undefined => w.settings.list().find((e) => e.id === id);
const readJson = (file: string): Record<string, unknown> => JSON.parse(readFileSync(join(userData, file), "utf8"));

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// Run with Always chosen, so the command is remembered.
async function remember(w: World, id: string, marker: string): Promise<string[]> {
  answer = "always";
  const argv = exe("marker.js", marker);
  expect(await w.direct.run(id, argv)).toMatchObject({ ok: true, code: 0 });
  return argv;
}

describe("microapp settings", () => {
  it.skipIf(POSIX_ONLY)("list gives every installed microapp with its permissions' words and switches", async () => {
    const w = await world();
    await imported(w, NOTES, ["agent-read", "commands", "domain:api.example.com"]);
    // Before a folder is chosen its entry holds no path, and its switch is off.
    expect(entryOf(w, "notes")?.folders).toEqual([{ index: 0, purpose: "the notes to read", write: false, on: false }]);
    expect(entryOf(w, "notes")?.folders[0]).not.toHaveProperty("path");

    const folder = await picked("chosen");
    expect(await w.settings.chooseFolder("notes", 0, folder)).toEqual({ ok: true });
    expect(await w.settings.setCap("notes", 20)).toEqual({ ok: true });
    expect(await w.gate.admit("notes", "read-only")).toEqual({ ok: true });
    const argv = await remember(w, "notes", "listed");

    expect(w.settings.list()).toEqual([
      {
        id: "glance", name: "Glance", version: "1.0.0", source: "shipped", changedOnDisk: false, opens: true,
        permissions: [{ key: "sessions", label: "See your agent sessions", text: SESSIONS, weight: "strong", on: true }],
        cap: null, startsInWindow: 0, folders: [], alwaysRun: [], removable: false,
      },
      {
        id: "notes", name: "Notes", version: "1.2.0", source: "folder", changedOnDisk: false, opens: true,
        permissions: [
          { key: "sessions", label: "See your agent sessions", text: SESSIONS, weight: "strong", on: false },
          { key: "agent-read", label: "Read files with your agent", text: `${AGENT_READ} Up to 20 an hour.`, weight: "normal", on: true },
          { key: "commands", label: "Run programs", text: COMMANDS, weight: "strongest", on: true },
          { key: "domain:api.example.com", label: "Connect to api.example.com", text: "Connect to api.example.com.", weight: "normal", on: true },
          { key: "uses:glance", label: 'Use the tools of "Glance"', text: 'Use the tools of "Glance".', weight: "normal", on: false },
          { key: "folder:0", label: "Read a folder", text: "You pick which one, for the notes to read.", weight: "strong", on: true },
        ],
        cap: 20, startsInWindow: 1,
        folders: [{ index: 0, purpose: "the notes to read", write: false, path: await realpath(folder), on: true }],
        alwaysRun: [{ argv, cwd: workDir("notes"), since: expect.any(Number) }],
        removable: true,
      },
    ]);

    // Its lobby.json edited on disk: read again at start, it is listed as changed, with no switches and removable.
    const file = join(importedDir, "notes", "lobby.json");
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), version: "1.2.1" }));
    const again = await world();
    expect(again.installed.list().map((m) => m.id)).toEqual(["glance"]);
    expect(again.settings.list()).toEqual([
      expect.objectContaining({ id: "glance", changedOnDisk: false, removable: false }),
      {
        id: "notes", name: "Notes", version: "", source: "folder", changedOnDisk: true, permissions: [], cap: 20, startsInWindow: 1,
        folders: [], alwaysRun: [], removable: true,
      },
    ]);
  });

  it("setPermission cannot turn on a key the manifest does not declare", async () => {
    const w = await world();
    await imported(w);
    const before = readFileSync(join(userData, "grants.json"), "utf8");
    const refused = { ok: false, reason: expect.any(String) };

    for (const [id, key, on] of [["notes", "camera", true], ["notes", "camera", false], ["notes", "folder:3", true], ["notes", "domain:other.example.com", true],
      ["missing", "sessions", true], ["glance", "commands", true]] as [string, PermissionKey, boolean][]) {
      const result = await w.settings.setPermission(id, key, on);
      expect(result, `${id} ${key}`).toEqual(refused);
      expect(w.grants.has(id, key)).toBe(false);
      // The reason is fixed words: it names neither the id nor the key.
      const { reason } = result as { reason: string };
      expect(reason).not.toContain(id);
      expect(reason).not.toContain(key);
    }
    // A declared folder is not switched on before a folder is chosen for it.
    expect(await w.settings.setPermission("notes", "folder:0", true)).toEqual(refused);
    expect(w.grants.has("notes", "folder:0")).toBe(false);
    expect(readFileSync(join(userData, "grants.json"), "utf8")).toBe(before);

    // A declared key goes through Grants.
    expect(await w.settings.setPermission("notes", "sessions", true)).toEqual({ ok: true });
    expect(w.grants.has("notes", "sessions")).toBe(true);
    expect(await w.settings.setPermission("notes", "commands", false)).toEqual({ ok: true });
    expect(w.grants.has("notes", "commands")).toBe(false);
    expect(readJson("grants.json").notes).toMatchObject({ sessions: true, commands: false });
  });

  it("setCap outside the range comes back refused and null removes the cap", async () => {
    const w = await world();
    await imported(w);
    for (const cap of [0, 101, 2.5]) {
      const result = await w.settings.setCap("notes", cap);
      expect(result, String(cap)).toEqual({ ok: false, reason: expect.stringContaining("1 to 100") });
      expect(w.gate.capOf("notes")).toBeUndefined();
    }
    expect(await w.settings.setCap("missing", 20)).toEqual({ ok: false, reason: expect.any(String) });
    expect(w.gate.capOf("missing")).toBeUndefined();

    expect(await w.settings.setCap("notes", 20)).toEqual({ ok: true });
    expect(w.gate.capOf("notes")).toBe(20);
    expect(entryOf(w, "notes")?.cap).toBe(20);
    expect(await w.settings.setCap("notes", null)).toEqual({ ok: true });
    expect(w.gate.capOf("notes")).toBeUndefined();
    expect(entryOf(w, "notes")?.cap).toBeNull();
    // Whether it declares an agent permission does not matter.
    expect(await w.settings.setCap("glance", 5)).toEqual({ ok: true });
    expect(entryOf(w, "glance")?.cap).toBe(5);
  });

  it("a shipped microapp is not removable", async () => {
    const w = await world();
    await imported(w);
    expect(entryOf(w, "glance")?.removable).toBe(false);
    expect(await w.settings.remove("glance")).toEqual({ ok: false, reason: SHIPPED });
    expect(w.installed.list().map((m) => m.id)).toEqual(["glance", "notes"]);

    expect(entryOf(w, "notes")?.removable).toBe(true);
    expect(await w.settings.remove("notes")).toEqual({ ok: true });
    expect(w.settings.list().map((e) => e.id)).toEqual(["glance"]);
  });

  it("approve with a token from another review is refused", async () => {
    const w = await world();
    const discarded = await w.settings.stageFolder(await app(join(sources, "notes"), NOTES));
    expect(discarded.refusal).toBeUndefined();
    await w.settings.discard(discarded.token);
    const open = await w.settings.stageFolder(await app(join(sources, "other"), { id: "other", name: "Other" }));
    expect(open.refusal).toBeUndefined();

    expect(await w.settings.approve(discarded.token, [])).toEqual({ ok: false, reason: NO_REVIEW });
    expect(await w.settings.approve("0".repeat(64), [])).toEqual({ ok: false, reason: NO_REVIEW });
    expect(w.installed.list().map((m) => m.id)).toEqual(["glance"]);
    expect(w.settings.list().map((e) => e.id)).toEqual(["glance"]);

    // The open review is still the importer's, and approves.
    expect(await w.settings.approve(open.token, [])).toEqual({ ok: true, id: "other" });
    expect(w.settings.list().map((e) => e.id)).toEqual(["glance", "other"]);
  });

  it("Add from git and Update in settings hand fetchGit { login: true }", async () => {
    const git: Source = { kind: "git", url: "https://github.com/owner/app.git", commit: "a".repeat(40), subfolder: "app" };
    const calls: unknown[][] = [];
    const w = await world({ fetchGit: async (url, subfolder, opts) => {
      calls.push([url, subfolder, opts]);
      return { dir: await app(join(userData, "fetched", String(calls.length)), { id: "other", name: "Other" }), source: git };
    } });
    const staged = await w.settings.stageGit("https://github.com/owner/app.git", "app");
    expect(staged.refusal).toBeUndefined();
    expect(await w.settings.approve(staged.token, [])).toEqual({ ok: true, id: "other" });
    const update = await w.settings.checkForUpdate("other");
    expect(update.refusal).toBeUndefined();
    await w.settings.discard(update.token);
    expect(calls).toEqual([["https://github.com/owner/app.git", "app", { login: true }], ["https://github.com/owner/app.git", "app", { login: true }]]);
  });

  it("Update in settings hands fetchGit { login: false } for a git app whose address came from an invitation, and { login: true } for the person's own, after a restart too", async () => {
    const calls: unknown[][] = [];
    const fetchGit = async (url: string, subfolder: string | undefined, opts: { login: boolean }) => {
      calls.push([url, opts]);
      const id = url.includes("invited") ? "invited" : "own";
      const source: Source = { kind: "git", url, commit: "a".repeat(40), subfolder };
      return { dir: await app(join(userData, "fetched", String(calls.length)), { id, name: id }), source };
    };
    const w = await world({ fetchGit });
    // The invitation's address as prepareJoin stages it, and the person's own Add from git.
    const invited = await w.importer.stageGit("https://github.com/owner/invited.git", "app", { invited: true });
    expect(await w.settings.approve(invited.token, [])).toEqual({ ok: true, id: "invited" });
    const own = await w.settings.stageGit("https://github.com/owner/own.git", "app");
    expect(await w.settings.approve(own.token, [])).toEqual({ ok: true, id: "own" });

    for (const settings of [w.settings, (await world({ fetchGit })).settings]) {
      calls.length = 0;
      for (const id of ["invited", "own"]) {
        const update = await settings.checkForUpdate(id);
        expect(update.refusal).toBeUndefined();
        await settings.discard(update.token);
      }
      expect(calls).toEqual([["https://github.com/owner/invited.git", { login: false }], ["https://github.com/owner/own.git", { login: true }]]);
    }
  });

  it.skipIf(POSIX_ONLY)("forgetAlwaysRun removes that command only", async () => {
    const w = await world();
    await imported(w);
    const first = await remember(w, "notes", "first");
    const second = await remember(w, "notes", "second");
    expect(entryOf(w, "notes")?.alwaysRun.map((r) => r.argv)).toEqual([first, second]);

    await w.settings.forgetAlwaysRun("notes", first);
    expect(entryOf(w, "notes")?.alwaysRun).toEqual([{ argv: second, cwd: workDir("notes"), since: expect.any(Number) }]);
    expect((readJson("always-run.json").notes as { argv: string[] }[]).map((r) => r.argv)).toEqual([second]);
  });

  it("onChange fires after a permission, a cap, a folder, an install and a removal", async () => {
    const w = await world();
    let count = 0;
    // What list() showed of the microapp's switches each time a listener was told.
    const seen: string[][] = [];
    // A listener that throws stops neither the others nor the method.
    w.settings.onChange(() => {
      throw new Error("made-up failure");
    });
    const stop = w.settings.onChange(() => {
      count += 1;
      seen.push((entryOf(w, "notes")?.permissions ?? []).filter((p) => p.on).map((p) => p.key));
    });
    const rises = async (run: () => Promise<unknown>) => {
      const was = count;
      await run();
      expect(count).toBeGreaterThan(was);
    };

    await rises(() => imported(w, NOTES, ["agent-read", "commands"]));
    // Told once the approve answered, so the last read shows the approved switches.
    expect(seen.at(-1)).toEqual(["agent-read", "commands"]);
    await rises(async () => expect(await w.settings.setPermission("notes", "sessions", true)).toEqual({ ok: true }));
    await rises(async () => expect(await w.settings.setCap("notes", 5)).toEqual({ ok: true }));
    await rises(async () => expect(await w.settings.chooseFolder("notes", 0, await picked("chosen"))).toEqual({ ok: true }));
    await rises(async () => expect(await w.settings.remove("notes")).toEqual({ ok: true }));

    stop();
    const was = count;
    expect(await w.settings.setCap("glance", 7)).toEqual({ ok: true });
    expect(await w.settings.setPermission("glance", "sessions", false)).toEqual({ ok: true });
    expect(count).toBe(was);
  });

  it.skipIf(POSIX_ONLY)("removing a microapp with a running task cancels it, ends and forgets its commands, forgets its folders and clears its page's storage, in that order", async () => {
    const w = await world();
    await imported(w);
    const tasks = new FakeTasks();
    const agent = createMicroappTasks({ tasks, gate: w.gate, registry: w.installed, workDir, folders: w.folders,
      removing: (id) => w.importer.removing(id) });
    const calls: string[] = [];
    forgetOnRemove(w.importer, {
      tasks: { cancelAll: (id) => { calls.push("cancelAll"); return agent.cancelAll(id); } },
      commands: {
        stopAll: (id) => { calls.push("stopAll"); w.direct.stopAll(id); },
        forgetAll: (id) => { calls.push("forgetAll"); return w.direct.forgetAll(id); },
      },
      folders: { forget: (id) => { calls.push("forget"); return w.folders.forget(id); } },
      storage: { clear: async (id) => { calls.push(`clear ${id}`); } },
      approvals: { forget: async () => undefined },
    });

    expect(await w.settings.chooseFolder("notes", 0, await picked("chosen"))).toEqual({ ok: true });
    await remember(w, "notes", "kept");
    answer = "run-once";
    const running = w.direct.run("notes", exe("wait.js", "pid"));
    await until(() => made("pid") && readFileSync(join(tmp, "pid"), "utf8") !== "");
    const pid = Number(readFileSync(join(tmp, "pid"), "utf8"));
    const started = await agent.start("notes", { prompt: "made-up prompt" }, () => undefined);
    expect(started.ok).toBe(true);
    const taskId = (started as { taskId: string }).taskId;
    expect(w.direct.remembered("notes")).toHaveLength(1);
    expect(w.folders.chosen("notes")).toHaveLength(1);
    expect(Object.keys(readJson("always-run.json"))).toEqual(["notes"]);
    expect(Object.keys(readJson("folder-grants.json"))).toEqual(["notes"]);

    // Every listener runs twice, before uninstall and after, and answers each time.
    expect(await w.importer.remove("notes")).toEqual({ ok: true });
    expect(tasks.cancelled).toEqual([taskId]);
    expect(await running).toEqual(ENDED);
    await until(() => !isAlive(pid));
    expect(w.direct.remembered("notes")).toEqual([]);
    expect(w.folders.chosen("notes")).toEqual([]);
    // Gone from the files too, not only from what an id no longer installed reads.
    expect(readJson("always-run.json")).toEqual({});
    expect(readJson("folder-grants.json")).toEqual({});
    expect(calls.slice(0, 5)).toEqual(["cancelAll", "stopAll", "forgetAll", "forget", "clear notes"]);
    expect(calls).toEqual(["cancelAll", "stopAll", "forgetAll", "forget", "clear notes", "cancelAll", "stopAll", "forgetAll", "forget", "clear notes"]);
  });

  it("removing a microapp forgets its approved server starts, and only its", async () => {
    const w = await world();
    await imported(w);
    await mkdir(join(userData, "servers"));
    const approvals = createApprovals({ dir: join(userData, "servers"), grants: w.grants });
    await approvals.add("notes", "/made/up/orbit", "web", "d".repeat(64), "1.2.0");
    await approvals.add("glance", "/made/up/orbit", "web", "d".repeat(64), "1.0.0");
    forgetOnRemove(w.importer, { tasks: { cancelAll: async () => undefined }, commands: w.direct, folders: w.folders,
      storage: { clear: async () => undefined }, approvals });

    expect(await w.importer.remove("notes")).toEqual({ ok: true });
    expect(approvals.has("notes", "/made/up/orbit", "web", "d".repeat(64), "1.2.0")).toBe(false);
    expect(approvals.has("glance", "/made/up/orbit", "web", "d".repeat(64), "1.0.0")).toBe(true);
    expect(Object.keys(JSON.parse(readFileSync(join(userData, "servers", "approved.json"), "utf8")))).toEqual(["glance"]);
  });
});

// A stand-in for the task service: like the real one, cancelTask denies the task's asks and then sends its done.
class FakeTasks implements TaskService {
  readonly broker = new PermissionBroker();
  cancelled: string[] = [];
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
    this.cancelled.push(taskId);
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
