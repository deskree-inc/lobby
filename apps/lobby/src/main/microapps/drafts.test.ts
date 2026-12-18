import { existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HarnessId } from "../../shared/types";
import { createCommands } from "../commands";
import type { ToolScopeSpec } from "../connector/server";
import { claudeCodeConnector } from "../connectors/claude-code";
import type { PermissionAsk, SessionRequest } from "../connectors/types";
import { GlanceStore } from "../glance/store";
import { PermissionBroker } from "../permissions/broker";
import { startPermissionEndpoint } from "../permissions/mcp-endpoint";
import { createTaskService, type TaskService } from "../tasks/service";
import { loadAgentGate } from "./agent-gate";
import { createDrafts, type Drafts } from "./drafts";
import { loadGrants } from "./grants";
import { createImporter, type Importer } from "./importer";
import { loadInstalled } from "./installed";
import { stateStore } from "./state";
import { expectMode } from "../../../test/mode";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(here, "../../../test/fakes/fake-claude.mjs");
// The repository's own template and guide, read only.
const TEMPLATE = join(here, "../../../../../templates/microapp");
const GUIDE = join(here, "../../../../../docs/microapps/guide.md");
const FAKE_VARS = ["FAKE_SCENARIO", "FAKE_ARGS_OUT", "FAKE_STDIN_OUT"] as const;
const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const DRAFT_NAME = /^[1-9][0-9]{0,8}$/;
const NO_SESSION = "No open session with that id";
const PROMPT = "Read guide.md in this folder: it says how a Lobby microapp is made. Then turn this folder into a microapp "
  + "that does what the person described below. Do nothing but read and write files in this folder.\nWhat the person described:";
// Made-up text; the tests check it never reaches a file.
const DESCRIPTION = "description-marker-not-kept: a made-up tea timer";

let dir: string;        // Lobby's own folder
let outside: string;    // the fake's capture files and the shipped folder, beside dir and never inside it
let saved: Partial<Record<(typeof FAKE_VARS)[number], string>>;
let real: TaskService;
let tasks: TaskService;
let importer: Importer;
let drafts: Drafts;
let closeEndpoint: () => Promise<void>;
// Every call to openSession, with its arguments as given, and the id each returned.
let opened: { args: [HarnessId, SessionRequest, { startedBy?: string; tools?: ToolScopeSpec }?]; id?: string }[];
let pending: PermissionAsk[][];
let ended: string[];
let outcomes: string[];   // each done's outcome, in order

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-drafts-"));
  outside = await mkdtemp(join(tmpdir(), "lobby-drafts-fake-"));
  saved = {};
  for (const key of FAKE_VARS) saved[key] = process.env[key];
  process.env.FAKE_SCENARIO = "allow-flow";
  process.env.FAKE_ARGS_OUT = join(outside, "args.ndjson");
  process.env.FAKE_STDIN_OUT = join(outside, "stdin.ndjson");

  const broker = new PermissionBroker();
  const endpoint = await startPermissionEndpoint(broker);
  closeEndpoint = () => endpoint.close();
  real = createTaskService({
    connectors: [claudeCodeConnector({ program: FAKE_CLAUDE, endpoint, model: () => "test-model" })],
    broker, store: new GlanceStore({ now: Date.now, onChange: () => {} }), now: Date.now,
  });
  opened = [];
  // A thin recording wrapper: every other call goes to the real service as it is.
  tasks = {
    ...real,
    async openSession(...args: Parameters<TaskService["openSession"]>) {
      const call: (typeof opened)[number] = { args };
      opened.push(call);
      call.id = await real.openSession(...args);
      return call.id;
    },
  };
  pending = [];
  real.onPermissions((p) => pending.push(p));
  ended = [];
  outcomes = [];

  const installed = await loadInstalled({ shippedDir: join(outside, "shipped"), importedDir: join(dir, "microapps"),
    recordsFile: join(dir, "installed.json") });
  const grants = await loadGrants(dir, installed, { firstSightGrant: () => false });
  const gate = await loadAgentGate(dir, {
    allowed: (id, mode) => grants.has(id, mode === "acting" ? "agent-act" : "agent-read"),
    windowMs: 60 * 60 * 1000, capRange: [1, 100], now: Date.now, knownIds: () => installed.list().map((m) => m.id),
  });
  const surfaces = { where: () => "no" as const, open: async () => {}, close: async () => {}, bringForward: () => undefined };
  const commands = createCommands({ registry: installed, dir, layout: { widgets: [] }, surfaces, removing: () => false });
  importer = createImporter({ installed, grants, state: stateStore(join(dir, "microapp-data"), { maxBytes: 64 * 1024 }), gate,
    commands, stagingDir: join(dir, "staging"), importLimits: LIMITS });
  drafts = createDrafts({ dir, tasks, importer, templateDir: TEMPLATE, guideFile: GUIDE });
  // Registered after createDrafts, so the drafts service has heard each done before a test does.
  real.onTaskEvent((taskId, e) => {
    if (e.type !== "done") return;
    ended.push(taskId);
    outcomes.push(e.outcome);
  });
});

afterEach(async () => {
  await real.close();
  await closeEndpoint();
  for (const key of FAKE_VARS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(dir, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

async function until(ok: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function launches(): string[][] {
  const file = join(outside, "args.ndjson");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { args: string[] }).args);
}

function prompts(): string[] {
  const file = join(outside, "stdin.ndjson");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string);
}

// Every file under folder, whatever its depth, following no link: a link is listed as itself.
async function filesUnder(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else found.push(path);
  }
  return found.sort();
}

const entries = async (folder: string): Promise<string[]> => (await readdir(folder).catch(() => [] as string[])).sort();
const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

// The one ask open now, once it has arrived.
async function oneAsk(): Promise<PermissionAsk> {
  await until(() => (pending.at(-1) ?? []).length === 1, 15_000);
  return pending.at(-1)![0];
}

async function started(description = "A made-up counter that adds one on each click"): Promise<{ draft: string; sessionId: string; folder: string }> {
  const result = await drafts.start(description);
  if (!result.ok) throw new Error(result.reason);
  return { draft: result.draft, sessionId: result.sessionId, folder: join(dir, "drafts", result.draft) };
}

// Runs a started draft's turn to its done, its one write allowed.
async function finished(description?: string): Promise<{ draft: string; sessionId: string; folder: string }> {
  const run = await started(description);
  real.answerPermission((await oneAsk()).id, true);
  await until(() => ended.length === 1, 15_000);
  return run;
}

describe("drafts", () => {
  it("newFolder makes a folder holding the template and the guide", async () => {
    const first = await drafts.newFolder();
    expect(first.draft).toMatch(DRAFT_NAME);
    expect(first.path).toBe(join(dir, "drafts", first.draft));
    const template = (await filesUnder(TEMPLATE)).map((f) => relative(TEMPLATE, f));
    expect(template.length).toBeGreaterThan(0);
    expect((await filesUnder(first.path)).map((f) => relative(first.path, f))).toEqual([...template, "guide.md"].sort());
    for (const name of template) expect(await readFile(join(first.path, name))).toEqual(await readFile(join(TEMPLATE, name)));
    expect(await readFile(join(first.path, "guide.md"))).toEqual(await readFile(GUIDE));
    expect(first.guide).toBe(await readFile(GUIDE, "utf8"));

    expectMode({ mode: await modeOf(join(dir, "drafts")) }, 0o700);
    expectMode({ mode: await modeOf(first.path) }, 0o700);
    for (const file of await filesUnder(first.path)) expectMode({ mode: await modeOf(file) }, 0o600);

    const second = await drafts.newFolder();
    expect(second.draft).toMatch(DRAFT_NAME);
    expect(second.draft).not.toBe(first.draft);
    expect(second.path).toBe(join(dir, "drafts", second.draft));
    expect(await entries(join(dir, "drafts"))).toEqual([first.draft, second.draft].sort());
  });

  it("start opens an acting session in a new draft folder and nowhere else", async () => {
    // A description with nothing in it starts nothing.
    for (const nothing of ["   ", "", 42 as unknown as string]) {
      const refused = await drafts.start(nothing);
      expect(refused).toEqual({ ok: false, reason: expect.any(String) });
      expect(refused.ok === false && refused.reason !== "").toBe(true);
    }
    expect(await entries(join(dir, "drafts"))).toEqual([]);
    expect(opened).toEqual([]);
    expect(launches()).toEqual([]);

    const result = await drafts.start("A made-up counter that adds one on each click");
    expect(result).toEqual({ ok: true, draft: expect.stringMatching(DRAFT_NAME), sessionId: expect.any(String) });
    if (!result.ok) throw new Error(result.reason);
    const folder = join(dir, "drafts", result.draft);
    expect((await lstat(folder)).isDirectory()).toBe(true);

    // The person's own task view hears the ask: no startedBy, and the summary is relative to the draft folder.
    const ask = await oneAsk();
    expect(ask).toMatchObject({ toolName: "Write", summary: "hello.txt" });
    expect(ask).not.toHaveProperty("startedBy");
    const [args, ...more] = launches();
    expect(more).toEqual([]);
    expect(args).toContain("--restricted");
    expect(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2)).toEqual(["--tools", "Bash,Read,Edit,Write,Glob,Grep"]);
    expect(args.slice(args.indexOf("--permission-prompt-tool"), args.indexOf("--permission-prompt-tool") + 2))
      .toEqual(["--permission-prompt-tool", "mcp__lobby_perm__approve"]);
    expect(args).not.toContain("--allowedTools");
    expect(args).not.toContain("--add-dir");

    real.answerPermission(ask.id, true);
    await until(() => ended.length === 1, 15_000);
    expect((await filesUnder(dir)).filter((f) => f.endsWith("hello.txt"))).toEqual([join(folder, "hello.txt")]);

    expect(opened).toHaveLength(1);
    expect(opened[0].args).toHaveLength(2);
    expect(opened[0].args).toStrictEqual(["claude-code", { cwd: folder, mode: "acting", title: "New microapp" }]);
    expect(result.sessionId).toBe(opened[0].id);
  }, 30_000);

  it("stage of a finished draft gives the importer's review with source kind draft", async () => {
    const { draft } = await finished();
    const staged = await drafts.stage(draft);
    expect(staged.refusal).toBeUndefined();
    expect(staged.source).toEqual({ kind: "draft", draft });
    expect(staged.id).toBe("my-microapp");
    expect(staged.token).toMatch(/^[0-9a-f]{64}$/);
    expect(await entries(join(dir, "staging"))).toHaveLength(1);
    // The token is open in the importer: discarding it clears its copy.
    await expect(importer.discard(staged.token)).resolves.toBeUndefined();
    expect(await entries(join(dir, "staging"))).toEqual([]);
  }, 30_000);

  it("stage while the task runs is refused", async () => {
    const { draft } = await started();
    await oneAsk();
    const staged = await drafts.stage(draft);
    expect(staged.refusal).toEqual(expect.any(String));
    expect(staged.refusal).not.toBe("");
    expect(staged.source).toEqual({ kind: "draft", draft });
    expect(staged.asks).toEqual([]);
    expect(staged.findings).toEqual([]);
    expect(staged.token).toMatch(/^[0-9a-f]{64}$/);
    expect(await entries(join(dir, "staging"))).toEqual([]);
    // Not a review the importer holds.
    expect(await importer.approve(staged.token, [])).toEqual({ ok: false, reason: "There is no open review with that token." });
  }, 30_000);

  it("discard removes the folder and ends its session", async () => {
    const { draft, sessionId, folder } = await started();
    await oneAsk();
    expect(existsSync(join(folder, "hello.txt"))).toBe(false);
    await drafts.discard(draft);
    expect(existsSync(folder)).toBe(false);
    // The turn ended cancelled, its write never allowed, so the fake never wrote hello.txt.
    expect(outcomes).toEqual(["cancelled"]);
    expect(pending.at(-1)).toEqual([]);
    await expect(real.prompt(sessionId, "x")).rejects.toThrow(NO_SESSION);
    expect((await filesUnder(dir)).filter((f) => f.endsWith("hello.txt"))).toEqual([]);
    // A draft discarded is not a draft any more.
    expect((await drafts.stage(draft)).refusal).toEqual(expect.any(String));
  }, 30_000);

  it("the description is in no file under the config folder but the prompt the task was sent", async () => {
    const { draft, folder } = await finished(DESCRIPTION);
    // Staged too, so the staging copy is searched as well.
    const staged = await drafts.stage(draft);
    expect(staged.refusal).toBeUndefined();
    expect(prompts()).toEqual([`${PROMPT}\n${DESCRIPTION}`]);

    const files = await filesUnder(dir);
    expect(files.some((f) => f.startsWith(folder + "/"))).toBe(true);
    expect(files.some((f) => f.startsWith(join(dir, "staging") + "/"))).toBe(true);
    for (const file of files) {
      const text = (await lstat(file)).isFile() ? await readFile(file, "utf8") : "";
      expect(text.includes("description-marker-not-kept"), relative(dir, file)).toBe(false);
    }
  }, 30_000);

  it("a draft number is not reused after a discard", async () => {
    expect((await drafts.newFolder()).draft).toBe("1");
    expect((await drafts.newFolder()).draft).toBe("2");
    await drafts.discard("2");
    expect(await entries(join(dir, "drafts"))).toEqual(["1"]);
    expect((await drafts.newFolder()).draft).toBe("3");
  });

  it("the session is closed after its turn ends", async () => {
    const { sessionId } = await finished();
    expect(outcomes).toEqual(["completed"]);
    await expect(real.prompt(sessionId, "x")).rejects.toThrow(NO_SESSION);
  }, 30_000);

  it("newFolder's errors are Lobby's words, with no path and no error code", async () => {
    const missing = join(outside, "no-template");
    const broken = createDrafts({ dir, tasks, importer, templateDir: missing, guideFile: GUIDE });
    const error = await broken.newFolder().then(() => undefined, (e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).not.toBe("");
    for (const text of [dir, outside, missing, "ENOENT"]) expect(error!.message).not.toContain(text);
    // The half-made folder is gone.
    expect(await entries(join(dir, "drafts"))).toEqual([]);
  });

  it("a name that is not a draft folder reaches no path outside drafts", async () => {
    const real1 = await drafts.newFolder();
    const keep = join(dir, "keep");
    await mkdir(keep);
    await writeFile(join(keep, "note.txt"), "made-up note");
    await symlink(keep, join(dir, "drafts", "9"));

    const names = ["..", "../keep", "0", "01", "1/..", `${real1.draft}/..`, keep, "9", `${real1.draft}\0`, "42", "",
      "1234567890", 1 as unknown as string];
    for (const name of names) {
      const staged = await drafts.stage(name);
      expect(staged.refusal, JSON.stringify(name)).toEqual(expect.any(String));
      expect(staged.source).toEqual({ kind: "draft", draft: "" });
      await expect(drafts.discard(name)).resolves.toBeUndefined();
    }
    expect(existsSync(join(dir, "staging"))).toBe(false);
    expect(await readFile(join(keep, "note.txt"), "utf8")).toBe("made-up note");
    expect((await lstat(join(dir, "drafts", "9"))).isSymbolicLink()).toBe(true);
    expect((await lstat(real1.path)).isDirectory()).toBe(true);
    expect(await entries(join(dir, "drafts"))).toEqual([real1.draft, "9"].sort());
  });
});
