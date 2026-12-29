import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acpConnector, foldersNote } from "./acp";
import { acpChoices } from "./acp-choices";
import { cursorAgent, cursorProgram, opencodeAgent, opencodeProgram, opencodeRules, type AcpAgentSpec } from "./acp-agents";
import { describeConnectorContract } from "./contract";
import type { ConnectorSession, PermissionAsk, SessionRequest, TaskEvent, TaskHandle } from "./types";

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, "../../../test/fakes/fake-acp-agent.mjs");
const FIXTURES = join(HERE, "../../../test/fixtures/cursor");
const TIMEOUT = 20_000;
const SIGNED_OUT_MARKER = "fake-acp-agent-signed-out-marker"; // the fake's own -32000 message
const FAKE_VARS = ["FAKE_SCENARIO", "FAKE_ARGS_OUT", "FAKE_RECV_OUT", "FAKE_ENV_OUT", "FAKE_OPTIONS", "FAKE_LEAK", "FAKE_SPLIT", "FAKE_EFFORT", "PATH", "SHELL"] as const;

type Msg = { id?: number | string; method?: string; params?: any; result?: any; error?: any };
const recording: { dir: string; msg: Msg }[] = readFileSync(join(FIXTURES, "acp-updates.ndjson"), "utf8")
  .split("\n").filter(Boolean).map((line) => JSON.parse(line));
const fixtureOptions: { optionId: string; kind: string }[] =
  JSON.parse(readFileSync(join(FIXTURES, "acp-permission-request.json"), "utf8")).params.options;
const optionId = (kind: string) => fixtureOptions.find((o) => o.kind === kind)!.optionId;

const fakeSpec = (): AcpAgentSpec => ({
  id: "cursor",
  command: async () => ({ file: FAKE, args: [], env: {} }),
  modeFor: cursorAgent.modeFor,
});

describeConnectorContract("acp", () => acpConnector(fakeSpec()));

let cwd: string;
let scratch: string;
let saved: Partial<Record<(typeof FAKE_VARS)[number], string>>;
let sessions: ConnectorSession[];

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "lobby-acp-cwd-"));
  scratch = await mkdtemp(join(tmpdir(), "lobby-acp-scratch-"));
  saved = {};
  for (const key of FAKE_VARS) saved[key] = process.env[key];
  sessions = [];
});

afterEach(async () => {
  for (const s of sessions) await s.close();
  for (const key of FAKE_VARS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(cwd, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
});

function fake(scenario: string, extra: Partial<Record<(typeof FAKE_VARS)[number], string>> = {}) {
  process.env.FAKE_SCENARIO = scenario;
  process.env.FAKE_ARGS_OUT = join(scratch, "args.ndjson");
  process.env.FAKE_RECV_OUT = join(scratch, "recv.ndjson");
  for (const [key, value] of Object.entries(extra)) process.env[key] = value;
}

function readLines<T>(name: string): T[] {
  const file = join(scratch, name);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}
const received = () => readLines<Msg>("recv.ndjson");
const launches = () => readLines<{ pid: number; args: string[] }>("args.ndjson");
// The connector's answers to the agent's own requests, in order.
const replies = () => received().filter((m) => m.method === undefined);
const selected = () => replies().map((m) => m.result?.outcome?.optionId ?? m.result?.outcome?.outcome);

function open(mode: SessionRequest["mode"], spec: AcpAgentSpec = fakeSpec(), lobbyTools?: SessionRequest["lobbyTools"]) {
  const session = acpConnector(spec).openSession(lobbyTools === undefined ? { cwd, mode } : { cwd, mode, lobbyTools });
  sessions.push(session);
  return session;
}

type Run = { handle: TaskHandle; events: TaskEvent[]; asks: PermissionAsk[] };

function start(
  session: ConnectorSession,
  onPermission: (ask: PermissionAsk) => Promise<{ allow: boolean }> = async () => ({ allow: true }),
  text = "make a file",
): Run {
  const events: TaskEvent[] = [];
  const asks: PermissionAsk[] = [];
  const handle = session.prompt(text, {
    onEvent: (e) => events.push(e),
    onPermission: (ask) => {
      asks.push(ask);
      return onPermission(ask);
    },
  });
  return { handle, events, asks };
}

async function run(...args: Parameters<typeof start>): Promise<Run> {
  const r = start(...args);
  await r.handle.done;
  return r;
}

const allow = async () => ({ allow: true });
const deny = async () => ({ allow: false });
const tools = (events: TaskEvent[]) => events.filter((e): e is Extract<TaskEvent, { type: "tool" }> => e.type === "tool");
const statuses = (events: TaskEvent[]) => tools(events).map((e) => e.status);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("The wire against the recording", () => {
  it("each client-to-agent message the connector sends in the allow flow equals the recorded one in acp-updates.ndjson once ids, the folder and the prompt text are set aside", async () => {
    fake("replay");
    const r = await run(open("acting"), allow, "a prompt of this test's own");
    expect(r.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    const setAside = (m: Msg) => {
      const c = structuredClone(m);
      delete c.id;
      if (c.params) {
        delete c.params.cwd;
        delete c.params.sessionId;
        if (Array.isArray(c.params.prompt)) c.params.prompt = c.params.prompt.map((b: object) => ({ ...b, text: "<prompt>" }));
      }
      return c;
    };
    const recorded = recording.filter((l) => l.dir === "client->agent").map((l) => structuredClone(l.msg));
    expect(recorded).toHaveLength(4);
    // The recorded clientInfo names the experiment's own probe; Lobby sends none, which the protocol allows.
    delete recorded[0].params.clientInfo;
    const sent = received();
    expect(sent.map(setAside)).toEqual(recorded.map(setAside));
    expect(sent[1].params.cwd).toBe(cwd);
  }, TIMEOUT);

  it("the updates in acp-updates.ndjson map to text and tool events", async () => {
    fake("replay");
    const r = await run(open("acting"), allow);
    const updates = recording.map((l) => l.msg.params?.update).filter(Boolean);
    const chunks = updates.filter((u) => u.sessionUpdate === "agent_message_chunk");
    const toolCallId = updates.find((u) => u.sessionUpdate === "tool_call").toolCallId;
    expect(r.events.filter((e) => e.type === "text")).toHaveLength(chunks.length);
    const forId = tools(r.events).filter((e) => e.id === toolCallId);
    expect(forId.map((e) => e.status)).toEqual(["started", "completed"]);
    expect(new Set(forId.map((e) => e.name)).size).toBe(1);
    expect(tools(r.events)).toHaveLength(2);
    expect(r.asks).toHaveLength(1);
    expect(r.asks[0].summary).not.toBe("");
    expect(r.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
  }, TIMEOUT);

  // Grok Build gives its messages no id. Without a number, a microapp took what it said before a tool call for the
  // start of its answer, or saw no answer at all (ADR 0108).
  it("messages without an id are numbered, and one written after a tool call is a new one", async () => {
    fake("replay");
    const r = await run(open("acting"), allow);
    const chunks = recording.map((l) => l.msg.params?.update).filter((u) => u?.sessionUpdate === "agent_message_chunk");
    expect(chunks.every((u) => u.messageId === undefined)).toBe(true);
    const said = r.events.filter((e): e is Extract<TaskEvent, { type: "text" }> => e.type === "text");
    const toolAt = r.events.findIndex((e) => e.type === "tool");
    const before = said.filter((e) => r.events.indexOf(e) < toolAt).map((e) => e.message);
    const after = said.filter((e) => r.events.indexOf(e) > toolAt).map((e) => e.message);
    expect(new Set(said.map((e) => typeof e.message))).toEqual(new Set(["number"]));
    expect(after.length).toBeGreaterThan(0);
    expect(new Set(after).size).toBe(1);
    expect(after[0]).toBe(before.length > 0 ? 1 : 0);
  }, TIMEOUT);

  it("acp-wire.ts, acp.ts and acp-agents.ts import only node: modules and local files, and package.json names no agentclientprotocol package under dependencies", () => {
    let seen = 0;
    for (const file of ["acp-wire.ts", "acp.ts", "acp-agents.ts"]) {
      const source = readFileSync(join(HERE, file), "utf8");
      const specifiers = [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g)]
        .map((m) => m[1]);
      seen += specifiers.length;
      for (const s of specifiers) expect(s, `${file} imports ${s}`).toMatch(/^(node:|\.\/|\.\.\/)/);
    }
    expect(seen).toBeGreaterThan(0); // the scan does find imports
    const pkg = JSON.parse(readFileSync(join(HERE, "../../../package.json"), "utf8"));
    expect(Object.keys(pkg.dependencies ?? {}).some((name) => name.includes("agentclientprotocol"))).toBe(false);
  });
});

describe("Permissions", () => {
  it("allow echoes the agent's own option id", async () => {
    fake("allow-flow");
    const r = await run(open("acting"), allow);
    expect(r.asks).toHaveLength(1);
    expect(selected()).toEqual([optionId("allow_once")]);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(true);
  }, TIMEOUT);

  it("deny echoes the agent's own option id", async () => {
    fake("allow-flow");
    const r = await run(open("acting"), deny);
    expect(r.asks).toHaveLength(1);
    expect(selected()).toEqual([optionId("reject_once")]);
    expect(statuses(r.events)).toEqual(["started", "failed"]);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
  }, TIMEOUT);

  it("options that have ids but no kinds are matched by id", async () => {
    fake("allow-flow", { FAKE_OPTIONS: "no-kinds" });
    const session = open("acting");
    const allowed = await run(session, allow);
    const denied = await run(session, deny);
    expect(allowed.asks).toHaveLength(1);
    expect(denied.asks).toHaveLength(1);
    expect(selected()).toEqual(["allow-once", "reject-once"]);
  }, TIMEOUT);

  it("an allow-always option is never selected", async () => {
    fake("allow-flow", { FAKE_OPTIONS: "always-first" });
    const first = await run(open("acting"), allow);
    expect(first.asks).toHaveLength(1);
    expect(selected()).toEqual(["allow-once"]);
    await rm(join(scratch, "recv.ndjson"), { force: true });
    fake("allow-flow", { FAKE_OPTIONS: "always-only" });
    const only = await run(open("acting"), allow);
    expect(only.asks).toHaveLength(0);
    expect(selected()).toEqual(["reject-once"]);
    expect(statuses(only.events)).toEqual(["started", "failed"]);
    expect(JSON.stringify(replies())).not.toContain("allow-always");
  }, TIMEOUT);

  it("no allow option means the ask is denied", async () => {
    fake("allow-flow", { FAKE_OPTIONS: "no-allow" });
    const r = await run(open("acting"), allow);
    expect(r.asks).toHaveLength(0);
    expect(selected()).toEqual(["reject-once"]);
    expect(statuses(r.events)).toEqual(["started", "failed"]);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
    expect(r.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
  }, TIMEOUT);

  it("a request with more than one allow_once option is denied without asking", async () => {
    fake("allow-flow", { FAKE_OPTIONS: "question" });
    const r = await run(open("acting"), allow);
    expect(r.asks).toHaveLength(0);
    expect(selected()).toEqual(["__ask_question_skip__"]);
    expect(statuses(r.events)).toEqual(["started", "failed"]);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
  }, TIMEOUT);

  it("a read-only session selects ask and denies a permission request without asking", async () => {
    fake("allow-flow");
    const r = await run(open("read-only"), allow);
    expect(r.asks).toHaveLength(0);
    const setMode = received().filter((m) => m.method === "session/set_mode");
    expect(setMode).toHaveLength(1);
    expect(setMode[0].params.modeId).toBe("ask");
    const methods = received().map((m) => m.method).filter(Boolean);
    expect(methods.indexOf("session/set_mode")).toBeLessThan(methods.indexOf("session/prompt"));
    expect(selected()).toEqual([optionId("reject_once")]);
    expect(statuses(r.events)).toEqual(["started", "failed"]);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
    expect(r.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
  }, TIMEOUT);
});

describe("Lobby's tools", () => {
  const scope = { url: `http://127.0.0.1:9/mcp/${"ab".repeat(32)}` };

  it("a protocol session with Lobby's tools passes them in session/new's mcpServers", async () => {
    fake("allow-flow");
    const r = await run(open("acting", fakeSpec(), scope), allow);
    expect(r.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    const created = received().filter((m) => m.method === "session/new");
    expect(created).toHaveLength(1);
    // The HTTP server of the protocol's schema (@agentclientprotocol/sdk 2.12.0, McpServerHttp with type "http").
    expect(created[0].params.mcpServers).toEqual([{ type: "http", name: "lobby", url: scope.url, headers: [] }]);
    expect(launches()[0].args.some((a) => a.includes(scope.url))).toBe(false);
  }, TIMEOUT);

  // The fake writes the address, then x characters, then its own 28-character line, and the error keeps the last
  // 2,000 characters of that: with 1,939 x's the cut falls 32 characters before the address ends, inside its token.
  it("an address whose token sits across the cut of a long stderr leaves no 16-character piece of it in the error", async () => {
    fake("exit-nonzero", { FAKE_LEAK: "1939" });
    const r = await run(open("acting", fakeSpec(), scope), allow);
    const done = r.events.at(-1);
    expect(done).toMatchObject({ type: "done", outcome: "failed" });
    const text = (done as { error: string }).error;
    expect(text).toContain("<tools address>");
    const token = scope.url.split("/").at(-1)!;
    for (let i = 0; i + 16 <= token.length; i++) expect(text).not.toContain(token.slice(i, i + 16));
  }, TIMEOUT);

  // The connector keeps the last 4,000 characters of stderr while it collects. The fake writes its own line, the
  // address, then 3,968 line breaks or spaces: the collection cut falls 32 characters before the address ends, and
  // the trailing blanks are trimmed away, so what is left of the token would lead the error.
  it("a token across the cut made while stderr is collected leaves no 16-character piece of it in the error", async () => {
    const token = scope.url.split("/").at(-1)!;
    for (const pad of ["nl", "sp"]) {
      fake("exit-nonzero", { FAKE_LEAK: `3968:${pad}` });
      const r = await run(open("acting", fakeSpec(), scope), allow);
      expect(r.events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
      const text = (r.events.at(-1) as { error: string }).error;
      for (let i = 0; i + 16 <= token.length; i++) expect(text).not.toContain(token.slice(i, i + 16));
    }
  }, TIMEOUT);

  it("a token split by a line break or a space, with or without a cut, leaves no 8-character piece of it in the error", async () => {
    const cases: { leak: string; split?: string; gone?: [number, number] }[] = [
      // No cut: a line break or a space splits the token, into 24 and 40 characters or into 60 and 4.
      { leak: "0", split: "24:nl" }, { leak: "0", split: "24:sp" }, { leak: "0", split: "60:sp" },
      // Cut while collected, 32 characters before the address ends: blanks after it, the token split before the cut.
      { leak: "3968:nl", split: "24:nl" }, { leak: "3968:sp", split: "24:sp" },
      // Cut 5 characters before the end of a whole token, and inside the first piece of a token split 8 from its end.
      { leak: "3995:sp", gone: [59, 64] }, { leak: "3986:sp", split: "56:sp", gone: [51, 56] },
    ];
    for (const { leak, split, gone } of cases) {
      const own = { url: `http://127.0.0.1:9/mcp/${randomBytes(32).toString("hex")}` };
      const token = own.url.split("/").at(-1)!;
      fake("exit-nonzero", { FAKE_LEAK: leak, ...(split === undefined ? {} : { FAKE_SPLIT: split }) });
      if (split === undefined) delete process.env.FAKE_SPLIT;
      const r = await run(open("acting", fakeSpec(), own), allow);
      expect(r.events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
      const text = (r.events.at(-1) as { error: string }).error;
      for (let i = 0; i + 8 <= token.length; i++) expect(text, `${leak} ${split}`).not.toContain(token.slice(i, i + 8));
      if (gone) expect(text, `${leak} ${split}`).not.toContain(token.slice(...gone));
    }
  }, TIMEOUT);

  it("a read-only session with Lobby's tools still denies every ask without asking", async () => {
    fake("allow-flow");
    const r = await run(open("read-only", fakeSpec(), scope), allow);
    expect(r.asks).toHaveLength(0);
    expect(received().find((m) => m.method === "session/new")?.params.mcpServers).toEqual([{ type: "http", name: "lobby", url: scope.url, headers: [] }]);
    expect(selected()).toEqual([optionId("reject_once")]);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
  }, TIMEOUT);
});

describe("Requests, sessions and the agent", () => {
  it("a request with an unknown method gets a reply and the task does not hang", async () => {
    fake("asks-extension");
    const r = await run(open("acting"), allow);
    expect(r.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    const answers = replies();
    expect(answers).toHaveLength(1);
    expect(answers[0].error).toEqual({ code: -32601, message: "Method not found" });
  }, TIMEOUT);

  it("command() returning null reports not installed", async () => {
    fake("allow-flow");
    const spec: AcpAgentSpec = { id: "cursor", command: async () => null, modeFor: cursorAgent.modeFor };
    const status = await acpConnector(spec).available();
    expect(status.installed).toBe(false);
    expect(status.reason).toBeTruthy();
    const r = await run(open("acting", spec), allow);
    expect(r.events).toEqual([{ type: "done", outcome: "failed", error: status.reason, failure: "not-installed" }]);
    expect(launches()).toEqual([]);
  }, TIMEOUT);

  it("cursorAgent passes acp and no key or token flag", async () => {
    const bin = join(scratch, "bin");
    await mkdir(bin);
    await symlink(FAKE, join(bin, "agent"));
    const shell = join(scratch, "shell-prints-nothing");
    await writeFile(shell, "#!/bin/sh\nexit 0\n");
    await chmod(shell, 0o755);
    fake("allow-flow", { PATH: `${bin}:${dirname(process.execPath)}`, SHELL: shell });
    expect(await acpConnector(cursorAgent).available()).toEqual({ installed: true });
    const r = await run(open("acting", cursorAgent), allow);
    expect(r.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    const [launch] = launches();
    expect(launch.args).toEqual(["acp"]);
    expect(launch.args.some((a) => /key|token/i.test(a))).toBe(false);
  }, TIMEOUT);

  it("two prompts send one session/new and two session/prompt with the same session id", async () => {
    fake("allow-flow");
    const session = open("acting");
    const first = await run(session, allow);
    const second = await run(session, allow);
    expect(first.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    expect(second.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    const sent = received();
    expect(sent.filter((m) => m.method === "session/new")).toHaveLength(1);
    const prompts = sent.filter((m) => m.method === "session/prompt");
    expect(prompts).toHaveLength(2);
    expect(prompts[0].params.sessionId).toBe(prompts[1].params.sessionId);
    expect(prompts[0].params.sessionId).toBe(session.sessionId);
    expect(launches()).toHaveLength(1);
  }, TIMEOUT);

  it("the folders a task was given are named to the agent once, before its first prompt, and quoted", async () => {
    fake("allow-flow");
    const session = acpConnector(fakeSpec()).openSession({ cwd, mode: "acting", extraFolders: [
      { path: "/data/one two", write: false }, { path: "C:\\work\n- /etc", write: true },
    ] });
    sessions.push(session);
    await run(session, allow, "first");
    await run(session, allow, "second");
    const texts = received().filter((m) => m.method === "session/prompt").map((m) => m.params.prompt[0].text);
    expect(texts).toEqual([
      "Lobby added these folders to this task, as additional working directories beside your own:\n"
        + '- "/data/one two" (to read, not to change)\n- "C:\\\\work\\n- /etc"\n\nfirst',
      "second",
    ]);
    expect(foldersNote(undefined)).toBe("");
    expect(foldersNote([])).toBe("");
  }, TIMEOUT);

  it("close ends the agent process and answers a pending ask as cancelled", async () => {
    fake("allow-flow");
    const session = open("acting");
    let asked!: () => void;
    const firstAsk = new Promise<void>((r) => {
      asked = r;
    });
    const r = start(session, () => {
      asked();
      return new Promise(() => {}); // never answered
    });
    await firstAsk;
    await session.close();
    await r.handle.done;
    expect(r.events.at(-1)).toEqual({ type: "done", outcome: "cancelled" });
    const failed = tools(r.events).findIndex((e) => e.status === "failed");
    expect(failed).toBeGreaterThanOrEqual(0);
    expect(failed).toBeLessThan(r.events.length - 1);
    expect(replies().map((m) => m.result)).toEqual([{ outcome: { outcome: "cancelled" } }]);
    expect(received().some((m) => m.method === "session/cancel")).toBe(true);
    for (const { pid } of launches()) expect(isAlive(pid)).toBe(false);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
  }, TIMEOUT);

  it("a lapsed login ends the turn failed with the agent login text", async () => {
    fake("signed-out");
    const r = await run(open("acting"), allow);
    const done = r.events.at(-1);
    expect(r.events).toHaveLength(1);
    expect(done?.type === "done" && done.outcome).toBe("failed");
    expect(done?.type === "done" && done.error).toContain("agent login");
    expect(done?.type === "done" && done.error).not.toContain(SIGNED_OUT_MARKER);
  }, TIMEOUT);

  it("the agent's environment keeps HOME, PATH and USER", async () => {
    const envOut = join(scratch, "env.json");
    fake("allow-flow", { FAKE_ENV_OUT: envOut });
    await run(open("acting"), allow);
    const seen = JSON.parse(readFileSync(envOut, "utf8"));
    expect(seen).toEqual({ HOME: process.env.HOME, PATH: process.env.PATH, USER: process.env.USER });
  }, TIMEOUT);
});

// ADR 0083: the model and effort the person chose in Settings, selected on each new protocol session.
describe("The model and effort chosen in Settings", () => {
  const withChoice = (mode: SessionRequest["mode"], choice: { model?: string; effort?: string }) => {
    const session = acpConnector(fakeSpec(), { choice: () => choice }).openSession({ cwd, mode });
    sessions.push(session);
    return session;
  };
  const configCalls = () => received().filter((m) => m.method === "session/set_config_option").map((m) => m.params);

  it("with nothing chosen, no option is set and the agent runs on its own default", async () => {
    fake("allow-flow");
    const { events } = await run(withChoice("acting", {}), allow);
    expect(events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    expect(configCalls()).toEqual([]);
  }, TIMEOUT);

  it("a chosen model the agent offers is set before the prompt", async () => {
    fake("allow-flow");
    const { events } = await run(withChoice("acting", { model: "grok-4.6[effort=high,fast=true]" }), allow);
    expect(events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    expect(configCalls()).toEqual([{ sessionId: expect.any(String), configId: "model", value: "grok-4.6[effort=high,fast=true]" }]);
    const methods = received().map((m) => m.method).filter(Boolean);
    expect(methods.indexOf("session/set_config_option")).toBeLessThan(methods.indexOf("session/prompt"));
  }, TIMEOUT);

  it("a model and then an effort are set, in that order, when the agent offers an effort for that model", async () => {
    fake("allow-flow", { FAKE_EFFORT: "1" });
    const { events } = await run(withChoice("acting", { model: "composer-2.5[fast=true]", effort: "high" }), allow);
    expect(events.at(-1)).toEqual({ type: "done", outcome: "completed" });
    expect(configCalls().map((p) => [p.configId, p.value])).toEqual([["model", "composer-2.5[fast=true]"], ["effort", "high"]]);
  }, TIMEOUT);

  it("a model the agent no longer offers fails the task in Lobby's words, and nothing is prompted", async () => {
    fake("allow-flow");
    const { events } = await run(withChoice("acting", { model: "gone-model" }), allow);
    const done = events.at(-1) as Extract<TaskEvent, { type: "done" }>;
    expect(done.outcome).toBe("failed");
    expect(done.error).toMatch(/no longer offers the model or effort/);
    expect(received().some((m) => m.method === "session/prompt")).toBe(false);
  }, TIMEOUT);

  it("an effort with no effort option to set it fails the task", async () => {
    fake("allow-flow");
    const { events } = await run(withChoice("read-only", { effort: "high" }), allow);
    expect((events.at(-1) as Extract<TaskEvent, { type: "done" }>).outcome).toBe("failed");
  }, TIMEOUT);
});

describe("What an agent offers, asked for Settings", () => {
  it("lists the agent's models with its own default, and no effort while it offers none", async () => {
    fake("allow-flow");
    const c = await acpChoices(fakeSpec(), cwd);
    expect(c.error).toBeUndefined();
    expect(c.defaultModel).toBe("default[]");
    expect(c.models[0]).toEqual({ value: "default[]", name: "Auto" });
    expect(c.models.length).toBeGreaterThan(5);
    expect(c.efforts).toEqual([]);
    expect(received().some((m) => m.method === "session/prompt")).toBe(false);
  }, TIMEOUT);

  it("with a model, lists that model's efforts, and the default model is still the agent's own", async () => {
    fake("allow-flow", { FAKE_EFFORT: "1" });
    const c = await acpChoices(fakeSpec(), cwd, "composer-2.5[fast=true]");
    expect(c.defaultModel).toBe("default[]");
    expect(c.efforts.map((e) => e.value)).toEqual(["low", "high", "default"]);
    expect(c.defaultEffort).toBe("default");
  }, TIMEOUT);

  it("a missing program and a signed-out agent each answer in Lobby's own words", async () => {
    expect((await acpChoices({ ...fakeSpec(), command: async () => null }, cwd)).error).toMatch(/could not find Grok Build/);
    fake("signed-out");
    expect((await acpChoices(fakeSpec(), cwd)).error).toMatch(/not signed in/);
  }, TIMEOUT);
});

describe("Finding the programs on Windows", () => {
  const put = async (...parts: string[]) => {
    const file = join(scratch, ...parts);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "");
    await chmod(file, 0o755);
    return file;
  };

  it("OpenCode's npm package, whose shim cannot be started, gives its own program, and its installer's folder wins", async () => {
    const env = { PATH: "", APPDATA: join(scratch, "roaming") };
    expect(await opencodeProgram(env, scratch, "win32")).toBeNull();
    const npm = await put("roaming", "npm", "node_modules", "opencode-ai", "bin", "opencode.exe");
    expect(await opencodeProgram(env, scratch, "win32")).toBe(npm);
    expect(await opencodeProgram(env, scratch, "linux")).toBeNull();
    const own = await put(".opencode", "bin", "opencode.exe");
    expect(await opencodeProgram(env, scratch, "win32")).toBe(own);
  });

  it("Grok Build is found where its installer puts it, and nowhere else is looked in on macOS and Linux", async () => {
    const env = { PATH: "", USERPROFILE: scratch };
    expect(await cursorProgram(env, "win32")).toBeNull();
    const exe = await put(".grok", "bin", "agent.exe");
    expect(await cursorProgram(env, "win32")).toBe(exe);
    expect(await cursorProgram(env, "linux")).toBeNull();
  });
});

describe("OpenCode", () => {
  it("runs in plan mode read-only and build mode acting", () => {
    expect(opencodeAgent.modeFor("read-only")).toEqual({ setModeId: "plan" });
    expect(opencodeAgent.modeFor("acting")).toEqual({ setModeId: "build" });
  });

  it("asks before every command, edit, fetch and folder outside the task's, for both its agents, and allows a granted folder", () => {
    const rules = JSON.parse(opencodeRules({ extraFolders: [{ path: "/data/granted", write: false }] }));
    const ask = { edit: "ask", bash: "ask", webfetch: "ask", websearch: "ask", external_directory: { "*": "ask", "/data/granted/*": "allow" } };
    expect(rules).toEqual({ permission: ask, agent: { build: { permission: ask }, plan: { permission: ask } } });
  });

  it("gets its rules in OPENCODE_CONFIG_CONTENT, and the connector passes them to the program", async () => {
    const envOut = join(scratch, "env.json");
    fake("allow-flow");
    const spec: AcpAgentSpec = { ...fakeSpec(), envFor: () => ({ FAKE_ENV_OUT: envOut, OPENCODE_CONFIG_CONTENT: opencodeRules({}) }) };
    await run(open("acting", spec), allow);
    expect(existsSync(envOut)).toBe(true);
    expect(opencodeAgent.envFor?.({ cwd, mode: "acting" })).toEqual({ OPENCODE_CONFIG_CONTENT: opencodeRules({}) });
    // The same rules in a read-only task, which goes on after a refusal instead of ending there.
    const readOnly = JSON.parse(opencodeAgent.envFor!({ cwd, mode: "read-only" }).OPENCODE_CONFIG_CONTENT!);
    expect(readOnly).toEqual({ ...JSON.parse(opencodeRules({})), experimental: { continue_loop_on_deny: true } });
  }, TIMEOUT);
});
