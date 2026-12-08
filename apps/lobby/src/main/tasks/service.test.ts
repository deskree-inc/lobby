import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRecord } from "../../shared/types";
import { startConnectorServer, type ConnectorServer } from "../connector/server";
import { acpConnector } from "../connectors/acp";
import { cursorAgent, type AcpAgentSpec } from "../connectors/acp-agents";
import { claudeCodeConnector } from "../connectors/claude-code";
import { SessionBusyError, type ConnectorSession, type HarnessConnector, type PermissionAsk, type SessionRequest, type TaskEvent } from "../connectors/types";
import { GlanceStore } from "../glance/store";
import { PermissionBroker } from "../permissions/broker";
import { startPermissionEndpoint, type PermissionEndpoint } from "../permissions/mcp-endpoint";
import { createTaskService, type TaskService } from "./service";

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(HERE, "../../../test/fakes/fake-claude.mjs");
const FAKE_AGENT = join(HERE, "../../../test/fakes/fake-acp-agent.mjs");
const AGENT_SESSION_ID = "00000000-0000-4000-8000-0000000000aa";
const TIMEOUT = 20_000;
const FAKE_VARS = ["FAKE_SCENARIO", "FAKE_ARGS_OUT", "FAKE_VERSION"] as const;
// Made-up text; the tests check it never reaches the store.
const PROMPT = "prompt-marker-not-kept: make a file";

const fakeSpec = (): AcpAgentSpec => ({
  id: "cursor",
  command: async () => ({ file: FAKE_AGENT, args: [], env: {} }),
  modeFor: cursorAgent.modeFor,
});

let endpoint: PermissionEndpoint;
beforeAll(async () => {
  endpoint = await startPermissionEndpoint(new PermissionBroker());
});
afterAll(async () => {
  await endpoint.close();
});

// Per test: temp folders, a fresh store and broker, the service over both fakes, and everything it reports.
let cwd: string;
let scratch: string;
let saved: Partial<Record<(typeof FAKE_VARS)[number], string>>;
let claude: HarnessConnector;
let cursor: HarnessConnector;
let store: GlanceStore;
let snapshots: SessionRecord[][];
let service: TaskService;
let events: { taskId: string; e: TaskEvent }[];
let pendings: PermissionAsk[][];

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "lobby-tasks-cwd-"));
  scratch = await mkdtemp(join(tmpdir(), "lobby-tasks-scratch-"));
  saved = {};
  for (const key of FAKE_VARS) saved[key] = process.env[key];
  claude = claudeCodeConnector({ program: FAKE_CLAUDE, endpoint, model: () => "test-model" });
  cursor = acpConnector(fakeSpec());
  snapshots = [];
  store = new GlanceStore({ now: () => Date.now(), onChange: (records) => snapshots.push(records) });
  service = createTaskService({ connectors: [claude, cursor], broker: new PermissionBroker(), store, now: () => Date.now() });
  events = [];
  pendings = [];
  service.onTaskEvent((taskId, e) => events.push({ taskId, e }));
  service.onPermissions((pending) => pendings.push(pending));
});

afterEach(async () => {
  await service.close();
  for (const key of FAKE_VARS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(cwd, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
});

function fake(scenario: string) {
  process.env.FAKE_SCENARIO = scenario;
  process.env.FAKE_ARGS_OUT = join(scratch, "args.ndjson");
}

function launches(): { pid: number; args: string[] }[] {
  const file = join(scratch, "args.ndjson");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const settle = () => new Promise((r) => setTimeout(r, 300));

async function until<T>(get: () => T | undefined | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const eventsOf = (taskId: string) => events.filter((x) => x.taskId === taskId).map((x) => x.e);
const doneOf = (taskId: string) => eventsOf(taskId).find((e) => e.type === "done");
const lastPending = () => pendings.at(-1) ?? [];
const askFor = (taskId: string) => until(() => lastPending().find((a) => a.taskId === taskId));
const firstText = (taskId: string) => until(() => eventsOf(taskId).some((e) => e.type === "text"));
const ended = (taskId: string) => until(() => doneOf(taskId));

function rowsPerKey(records: SessionRecord[]): number {
  return Math.max(0, ...[...new Set(records.map((r) => r.key))].map((k) => records.filter((r) => r.key === k).length));
}

function expectNothingKept(...secrets: string[]) {
  const all = JSON.stringify(snapshots);
  for (const s of ["prompt-marker-not-kept", ...secrets]) expect(all).not.toContain(s);
}

// One turn answered with allow or deny once its ask is pending.
async function turn(session: string, allow: boolean): Promise<string> {
  const taskId = await service.prompt(session, PROMPT);
  const ask = await askFor(taskId);
  service.answerPermission(ask.id, allow);
  await ended(taskId);
  return taskId;
}

const acting = () => ({ cwd, mode: "acting" as const });

describe("Task service", () => {
  it("harnesses lists each connector with what its available() says", async () => {
    fake("allow-flow");
    const listed = await service.harnesses();
    expect(listed).toEqual([
      { id: "claude-code", ...(await claude.available()) },
      { id: "cursor", ...(await cursor.available()) },
    ]);
    expect(listed).toEqual([{ id: "claude-code", installed: true, version: "2.1.333" }, { id: "cursor", installed: true }]);
  }, TIMEOUT);

  it("opening a session and prompting it gives its text events and a done event", async () => {
    fake("allow-flow");
    const session = await service.openSession("claude-code", acting());
    const taskId = await turn(session, true);
    const got = eventsOf(taskId);
    expect(got.findIndex((e) => e.type === "text")).toBeGreaterThanOrEqual(0);
    expect(got.at(-1)).toEqual({ type: "done", outcome: "completed" });
    expect(got.filter((e) => e.type === "done")).toHaveLength(1);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(true);
    expectNothingKept("hello.txt");
  }, TIMEOUT);

  it("a follow-up prompt runs as a second turn of the same session and keeps one row in the store", async () => {
    fake("allow-flow");
    const session = await service.openSession("claude-code", acting());
    const first = await turn(session, true);
    const second = await turn(session, true);
    expect(second).not.toBe(first);
    expect(doneOf(first)).toEqual({ type: "done", outcome: "completed" });
    expect(doneOf(second)).toEqual({ type: "done", outcome: "completed" });
    expect(store.snapshot()).toHaveLength(1);
    expect(store.snapshot()[0]).toMatchObject({ origin: "lobby", status: "finished" });
    for (const records of snapshots) expect(records.length).toBeLessThanOrEqual(1);
    expectNothingKept("hello.txt");
  }, TIMEOUT);

  it("a second prompt while a turn runs is refused, and the running turn is not disturbed", async () => {
    fake("hangs");
    const session = await service.openSession("claude-code", acting());
    const taskId = await service.prompt(session, PROMPT);
    await firstText(taskId);
    const started = launches().length;
    const recorded = snapshots.length;
    const status = store.snapshot()[0].status;
    await expect(service.prompt(session, PROMPT)).rejects.toBeInstanceOf(SessionBusyError);
    await settle();
    expect(launches().length).toBe(started);
    expect(snapshots.length).toBe(recorded);
    expect(store.snapshot()[0].status).toBe(status);
    expect(doneOf(taskId)).toBeUndefined();
    await service.cancelTask(taskId);
    expect(doneOf(taskId)).toEqual({ type: "done", outcome: "cancelled" });
    expectNothingKept("hello.txt");
  }, TIMEOUT);

  it("closeSession removes the row and ends the child process", async () => {
    fake("allow-flow");
    const session = await service.openSession("claude-code", acting());
    const taskId = await service.prompt(session, PROMPT);
    await askFor(taskId);
    expect(store.snapshot()).toHaveLength(1);
    await service.closeSession(session);
    const started = launches();
    expect(started.length).toBeGreaterThanOrEqual(1);
    for (const { pid } of started) expect(isAlive(pid)).toBe(false);
    expect(doneOf(taskId)).toEqual({ type: "done", outcome: "cancelled" });
    expect(store.snapshot()).toEqual([]);
    expect(lastPending()).toEqual([]);
    await settle();
    expect(store.snapshot()).toEqual([]);
    for (const records of snapshots) expect(records.length).toBeLessThanOrEqual(1);
    await expect(service.prompt(session, PROMPT)).rejects.toThrow();
    expectNothingKept("hello.txt");
  }, TIMEOUT);

  it("a permission ask is pending with the tool's name and its summary; Allow lets the task finish and Deny ends it", async () => {
    fake("allow-flow");
    const session = await service.openSession("claude-code", acting());

    const denied = await service.prompt(session, PROMPT);
    const ask = await askFor(denied);
    expect(ask).toMatchObject({ taskId: denied, toolName: "Write", summary: "hello.txt" });
    expect(store.snapshot()[0]).toMatchObject({ origin: "lobby", status: "waiting", waitingTool: "Write" });
    service.answerPermission(ask.id, false);
    expect(lastPending()).toEqual([]);
    await ended(denied);
    expect(doneOf(denied)).toEqual({ type: "done", outcome: "completed" });
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);

    const allowed = await service.prompt(session, PROMPT);
    const again = await askFor(allowed);
    expect(again).toMatchObject({ taskId: allowed, toolName: "Write", summary: "hello.txt" });
    service.answerPermission(again.id, true);
    await ended(allowed);
    expect(doneOf(allowed)).toEqual({ type: "done", outcome: "completed" });
    expect(existsSync(join(cwd, "hello.txt"))).toBe(true);
    service.answerPermission("no-such-ask", true); // an unknown id does nothing
    expectNothingKept("hello.txt");
  }, TIMEOUT);

  it("the session's row has origin lobby, and reads waiting while an ask is pending", async () => {
    fake("allow-flow");
    const session = await service.openSession("claude-code", acting());
    const [opened] = store.snapshot();
    expect(opened).toMatchObject({ harness: "claude-code", cwd, origin: "lobby", status: "idle" });
    expect(opened.key).toBe(`claude-code:${opened.sessionId}`);
    expect(opened).not.toHaveProperty("title");
    const taskId = await service.prompt(session, PROMPT);
    expect(store.snapshot()[0].status).toBe("running");
    const ask = await askFor(taskId);
    expect(store.snapshot()).toEqual([{ ...opened, status: "waiting", waitingTool: "Write", lastEventAt: expect.any(Number) }]);
    service.answerPermission(ask.id, true);
    expect(store.snapshot()[0]).toMatchObject({ origin: "lobby", status: "running" });
    expect(store.snapshot()[0]).not.toHaveProperty("waitingTool");
    await ended(taskId);
    expect(store.snapshot()).toEqual([{ ...opened, status: "finished", lastEventAt: expect.any(Number) }]);
    expectNothingKept("hello.txt");
  }, TIMEOUT);

  it("a hook event applied to the store for that session id neither changes nor duplicates its row", async () => {
    fake("allow-flow");
    const session = await service.openSession("claude-code", acting());
    await turn(session, true);
    const before = store.snapshot();
    expect(before).toHaveLength(1);
    const { harness, sessionId } = before[0];
    store.applyFromHooks({ harness, sessionId, cwd, at: Date.now(), kind: "permission-asked", toolName: "Bash" });
    expect(store.snapshot()).toEqual(before);
    store.applyFromHooks({ harness, sessionId, cwd, at: Date.now(), kind: "ended" });
    expect(store.snapshot()).toEqual(before);
    expect(store.snapshot()[0].origin).toBe("lobby");
    expectNothingKept("hello.txt");
  }, TIMEOUT);

  it("cancelTask ends the turn as cancelled and denies its pending ask", async () => {
    fake("allow-flow");
    const session = await service.openSession("claude-code", acting());
    const taskId = await service.prompt(session, PROMPT);
    await askFor(taskId);
    const [{ pid }] = launches();
    await service.cancelTask(taskId);
    expect(doneOf(taskId)).toEqual({ type: "done", outcome: "cancelled" });
    expect(lastPending()).toEqual([]);
    expect(isAlive(pid)).toBe(false);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
    expect(store.snapshot()[0]).toMatchObject({ origin: "lobby", status: "finished" });
    await expect(service.cancelTask(taskId)).rejects.toThrow(); // its done has been sent
    const next = await turn(session, true);
    expect(doneOf(next)).toEqual({ type: "done", outcome: "completed" });
    expect(store.snapshot()).toHaveLength(1);
    expectNothingKept("hello.txt");
  }, TIMEOUT);

  it("close with an ask pending denies it and ends every child process", async () => {
    fake("allow-flow");
    const first = await service.openSession("claude-code", acting());
    const second = await service.openSession("cursor", acting());
    const a = await service.prompt(first, PROMPT);
    const b = await service.prompt(second, PROMPT);
    await askFor(a);
    await askFor(b);
    expect(lastPending()).toHaveLength(2);
    await service.close();
    expect(doneOf(a)).toEqual({ type: "done", outcome: "cancelled" });
    expect(doneOf(b)).toEqual({ type: "done", outcome: "cancelled" });
    const started = launches();
    expect(started).toHaveLength(2);
    for (const { pid } of started) expect(isAlive(pid)).toBe(false);
    expect(store.snapshot()).toEqual([]);
    expect(lastPending()).toEqual([]);
    await settle();
    expect(store.snapshot()).toEqual([]);
    for (const records of snapshots) expect(rowsPerKey(records)).toBeLessThanOrEqual(1);
    expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
    expectNothingKept("hello.txt", "Run made-up command", "make-up-a-file");
  }, TIMEOUT);

  it("prompting, cancelling or closing an id the service does not know is refused, and nothing else changes", async () => {
    fake("hangs");
    const session = await service.openSession("claude-code", acting());
    const taskId = await service.prompt(session, PROMPT);
    await firstText(taskId);
    const before = store.snapshot();
    const recorded = snapshots.length;
    const started = launches().length;
    await expect(service.prompt("no-such-session", PROMPT)).rejects.toThrow();
    await expect(service.cancelTask("no-such-task")).rejects.toThrow();
    await expect(service.closeSession("no-such-session")).rejects.toThrow();
    await settle();
    expect(store.snapshot()).toEqual(before);
    expect(snapshots.length).toBe(recorded);
    expect(launches().length).toBe(started);
    expect(eventsOf(taskId).some((e) => e.type === "done")).toBe(false);
    await service.cancelTask(taskId);
    expect(doneOf(taskId)).toEqual({ type: "done", outcome: "cancelled" });
    expectNothingKept("hello.txt");
  }, TIMEOUT);

  it("openSession for a harness with no connector is refused", async () => {
    fake("allow-flow");
    await expect(service.openSession("codex", acting())).rejects.toThrow();
    expect(store.snapshot()).toEqual([]);
    expect(snapshots).toEqual([]);
  }, TIMEOUT);

  it("the same flow passes through the protocol connector with the fake agent", async () => {
    fake("allow-flow");
    const session = await service.openSession("cursor", acting());
    const first = await turn(session, true);
    expect(eventsOf(first).some((e) => e.type === "text")).toBe(true);
    expect(doneOf(first)).toEqual({ type: "done", outcome: "completed" });
    expect(existsSync(join(cwd, "hello.txt"))).toBe(true);
    expect(store.snapshot()).toEqual([expect.objectContaining({
      key: `cursor:${AGENT_SESSION_ID}`, harness: "cursor", sessionId: AGENT_SESSION_ID, origin: "lobby", status: "finished",
    })]);

    const before = store.snapshot();
    store.applyFromHooks({ harness: "cursor", sessionId: AGENT_SESSION_ID, cwd, at: Date.now(), kind: "permission-asked", toolName: "Shell" });
    expect(store.snapshot()).toEqual(before);

    const second = await turn(session, false);
    expect(second).not.toBe(first);
    expect(doneOf(second)).toEqual({ type: "done", outcome: "completed" });
    expect(store.snapshot()).toHaveLength(1);

    const [{ pid }] = launches();
    expect(isAlive(pid)).toBe(true);
    await service.closeSession(session);
    expect(isAlive(pid)).toBe(false);
    expect(store.snapshot()).toEqual([]);
    await settle();
    expect(store.snapshot()).toEqual([]);
    for (const records of snapshots) expect(records.length).toBeLessThanOrEqual(1);
    expectNothingKept("Run made-up command", "make-up-a-file");
  }, TIMEOUT);

  it("an ask from the protocol connector puts neither its title nor its summary in the store", async () => {
    fake("allow-flow");
    const session = await service.openSession("cursor", acting());
    const taskId = await service.prompt(session, PROMPT);
    const ask = await askFor(taskId);
    expect(ask.toolName).toBe("Run made-up command");
    expect(ask.summary).toContain("make-up-a-file");
    const [row] = store.snapshot();
    expect(row).toMatchObject({ key: `cursor:${AGENT_SESSION_ID}`, origin: "lobby", status: "waiting" });
    expect(row).not.toHaveProperty("waitingTool");
    service.answerPermission(ask.id, false);
    await ended(taskId);
    await service.closeSession(session);
    expectNothingKept("Run made-up command", "make-up-a-file");
  }, TIMEOUT);

  it("a session opened with a title shows in the store with that title", async () => {
    fake("allow-flow");
    const claudeSession = await service.openSession("claude-code", { ...acting(), title: "Made-up title" });
    expect(store.snapshot()).toEqual([expect.objectContaining({ origin: "lobby", status: "idle", title: "Made-up title" })]);
    await turn(claudeSession, true);
    expect(store.snapshot()).toEqual([expect.objectContaining({ harness: "claude-code", status: "finished", title: "Made-up title" })]);
    await service.closeSession(claudeSession);

    // The protocol connector learns its session id during the turn, so the row is rekeyed and keeps its title.
    const session = await service.openSession("cursor", { ...acting(), title: "Made-up title" });
    const opened = store.snapshot()[0].key;
    await turn(session, true);
    expect(store.snapshot()).toEqual([expect.objectContaining({
      key: `cursor:${AGENT_SESSION_ID}`, origin: "lobby", status: "finished", title: "Made-up title",
    })]);
    expect(opened).not.toBe(`cursor:${AGENT_SESSION_ID}`);
    for (const records of snapshots) for (const r of records) expect(r.title).toBe("Made-up title");
    expectNothingKept("hello.txt", "Run made-up command", "make-up-a-file");
  }, TIMEOUT);

  it("an ask of a session opened with startedBy carries it, and one without carries none", async () => {
    fake("allow-flow");
    const first = await service.openSession("claude-code", acting(), { startedBy: "Made-up microapp" });
    const second = await service.openSession("cursor", acting());
    const a = await service.prompt(first, PROMPT);
    const b = await service.prompt(second, PROMPT);
    await askFor(a);
    await askFor(b);
    const pending = lastPending();
    expect(pending).toHaveLength(2);
    expect(pending.find((x) => x.taskId === a)).toMatchObject({ taskId: a, toolName: "Write", startedBy: "Made-up microapp" });
    expect(pending.find((x) => x.taskId === b)).not.toHaveProperty("startedBy");
    for (const p of pendings) for (const ask of p) if (ask.taskId === b) expect(ask).not.toHaveProperty("startedBy");
    expect(store.snapshot().every((r) => r.title === undefined)).toBe(true);
    await service.close();
    expect(lastPending()).toEqual([]);
  }, TIMEOUT);

  it("a protocol agent that reuses another open session's id does not remove that session's row", async () => {
    // A stand-in protocol connector: each session learns the agent's session id from its first event, and both
    // sessions are given the same one.
    const reused = "made-up-agent-session";
    let opened = 0;
    const stub: HarnessConnector = {
      id: "cursor",
      available: async () => ({ installed: true }),
      openSession() {
        const session: { id: string; sessionId?: string; prompt: ConnectorSession["prompt"]; close(): Promise<void> } = {
          id: `stub-${++opened}`,
          prompt(_text, handlers) {
            session.sessionId = reused;
            handlers.onEvent({ type: "text", text: "made-up text" });
            return { id: `${session.id}-turn`, cancel: async () => {}, done: new Promise(() => {}) };
          },
          close: async () => {},
        };
        return session;
      },
    };
    const own = createTaskService({ connectors: [stub], broker: new PermissionBroker(), store, now: () => Date.now() });
    const key = `cursor:${reused}`;
    try {
      const first = await own.openSession("cursor", acting());
      await own.prompt(first, PROMPT);
      expect(store.snapshot().map((r) => r.key)).toContain(key);

      const applied = vi.spyOn(store, "applyFromLobby");
      const second = await own.openSession("cursor", acting());
      await own.prompt(second, PROMPT);
      const ends = applied.mock.calls.map(([e]) => e).filter((e) => e.kind === "ended" && e.sessionId === reused);
      expect(ends).toEqual([]);
      expect(store.snapshot().map((r) => r.key)).toContain(key);
      applied.mockRestore();
    } finally {
      await own.close();
    }
  }, TIMEOUT);

  it("a scope stops answering when its session closes", async () => {
    const server = await connectorServer();
    try {
      const made: string[] = [];
      const reqs: SessionRequest[] = [];
      const recording: HarnessConnector = { ...claude, openSession: (req) => { reqs.push(req); return claude.openSession(req); } };
      const failing: HarnessConnector = { ...cursor, openSession: () => { throw new Error("made-up failure"); } };
      const scoped = createTaskService({
        connectors: [recording, failing], broker: new PermissionBroker(), store, now: () => Date.now(),
        scopeFor: (spec) => { const scope = server.scopeFor(spec); made.push(scope.url); return scope; },
      });
      const tools = { board: true, microapps: [] };

      const first = await scoped.openSession("claude-code", acting(), { tools });
      expect(made).toHaveLength(1);
      expect(reqs[0]).toEqual({ ...acting(), lobbyTools: { url: made[0] } });
      expect(await status(made[0])).not.toBe(404);
      await scoped.closeSession(first);
      expect(await status(made[0])).toBe(404);

      // Without a spec the session opens exactly as before, with no scope.
      await scoped.openSession("claude-code", acting());
      expect(made).toHaveLength(1);
      expect(reqs[1]).toEqual(acting());

      // A connector whose openSession throws leaves no scope answering.
      await expect(scoped.openSession("cursor", acting(), { tools })).rejects.toThrow("made-up failure");
      expect(made).toHaveLength(2);
      expect(await status(made[1])).toBe(404);

      // Closing the service closes every scope it holds.
      await scoped.openSession("claude-code", acting(), { tools });
      expect(await status(made[2])).not.toBe(404);
      await scoped.close();
      expect(await status(made[2])).toBe(404);
      expect(await status(server.url())).not.toBe(404);
    } finally {
      await server.close();
    }
  }, TIMEOUT);
});

// A connector server on a loopback port the OS says is free, with stand-in commands; a clash picks another port.
async function connectorServer(): Promise<ConnectorServer> {
  const commands = { run: async () => ({ ok: true as const, value: null }), onBoardChange: () => () => {} };
  for (let tries = 1; ; tries++) {
    const port = await new Promise<number>((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address() as { port: number };
        probe.close(() => resolve(free));
      });
    });
    try {
      return await startConnectorServer({ commands, port, token: randomBytes(32).toString("hex") });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || tries >= 5) throw error;
    }
  }
}

// The status a tools/list with no session gets at an address: 404 when no scope answers there.
function status(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  });
}
