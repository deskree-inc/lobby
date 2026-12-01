// The connector contract (plan Task 12), a Vitest suite that every connector runs against its own fake:
// Claude Code here, the protocol connector in Tasks 14 and 17.
//
// What a fake program must do for this suite:
// - Read FAKE_SCENARIO from its environment and play that scenario on every prompt (every launch, or every
//   turn of a long-running agent).
// - Append one line per launch, {"pid":<its process id>,"args":[<its arguments>]}, to the file named by
//   FAKE_ARGS_OUT.
// - In allow-flow, send some text, start one tool call, and ask permission for it. Only when the tool call runs
//   (it was allowed) write the marker file hello.txt in its working folder. Then send more text and end the turn.
// - In exit-nonzero, send one text chunk, write a line containing "exit-nonzero" to stderr and exit with code 1.
// - In hangs, send one text chunk, then nothing until it is ended.
// The suite sets FAKE_SCENARIO and FAKE_ARGS_OUT before calling make(s) and restores them afterwards. The fake
// inherits them through the connector's unchanged environment, so a connector never needs an env option.
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SessionBusyError, SessionClosedError,
  type ConnectorSession, type HarnessConnector, type PermissionAsk, type TaskEvent, type TaskHandle,
} from "./types";

export type Scenario = "allow-flow" | "exit-nonzero" | "hangs";
// allow-flow: two text chunks, one tool call, one permission ask, then done
// exit-nonzero: one text chunk, then the process exits with code 1
// hangs: one text chunk, then nothing until cancelled

const TIMEOUT = 20_000;
const MARKER = "hello.txt";

type Answer = "allow" | "deny" | "never";
type Turn = {
  handle: TaskHandle;
  events: TaskEvent[];
  asks: PermissionAsk[];
  firstAsk: Promise<PermissionAsk>;
  firstText: Promise<void>;
  ended: Promise<Extract<TaskEvent, { type: "done" }>>;
  answerLate(allow: boolean): void; // settles every "never" answer given so far
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function prompt(session: ConnectorSession, text: string, answer: Answer): Turn {
  const events: TaskEvent[] = [];
  const asks: PermissionAsk[] = [];
  const firstAsk = deferred<PermissionAsk>();
  const firstText = deferred<void>();
  const ended = deferred<Extract<TaskEvent, { type: "done" }>>();
  const late: ((v: { allow: boolean }) => void)[] = [];
  const handle = session.prompt(text, {
    onEvent(e) {
      events.push(e);
      if (e.type === "text") firstText.resolve();
      if (e.type === "done") ended.resolve(e);
    },
    onPermission(ask) {
      asks.push(ask);
      firstAsk.resolve(ask);
      if (answer === "never") return new Promise((r) => late.push(r));
      return Promise.resolve({ allow: answer === "allow" });
    },
  });
  return {
    handle, events, asks, firstAsk: firstAsk.promise, firstText: firstText.promise, ended: ended.promise,
    answerLate: (allow) => late.forEach((r) => r({ allow })),
  };
}

function toolEvents(events: TaskEvent[]) {
  return events.filter((e): e is Extract<TaskEvent, { type: "tool" }> => e.type === "tool");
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

export function describeConnectorContract(name: string, make: (s: Scenario) => HarnessConnector): void {
  describe(`${name} connector contract`, () => {
    let cwd: string;
    let argsDir: string;
    let argsOut: string;
    let saved: { FAKE_SCENARIO?: string; FAKE_ARGS_OUT?: string };
    let sessions: ConnectorSession[];

    beforeEach(async () => {
      cwd = await mkdtemp(join(tmpdir(), "lobby-contract-cwd-"));
      argsDir = await mkdtemp(join(tmpdir(), "lobby-contract-args-"));
      argsOut = join(argsDir, "args.ndjson");
      saved = { FAKE_SCENARIO: process.env.FAKE_SCENARIO, FAKE_ARGS_OUT: process.env.FAKE_ARGS_OUT };
      sessions = [];
    });

    afterEach(async () => {
      for (const s of sessions) await s.close();
      for (const key of ["FAKE_SCENARIO", "FAKE_ARGS_OUT"] as const) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      await rm(cwd, { recursive: true, force: true });
      await rm(argsDir, { recursive: true, force: true });
    });

    function open(s: Scenario): ConnectorSession {
      process.env.FAKE_SCENARIO = s;
      process.env.FAKE_ARGS_OUT = argsOut;
      const session = make(s).openSession({ cwd, mode: "acting" });
      sessions.push(session);
      return session;
    }

    function launches(): { pid: number; args: string[] }[] {
      if (!existsSync(argsOut)) return [];
      return readFileSync(argsOut, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    }

    // A cancel or close while an ask waits: the asked tool fails before done, and a late allow changes nothing.
    async function expectPendingDenied(turn: Turn) {
      const ask = await turn.firstAsk;
      const done = await turn.ended;
      expect(done.outcome).toBe("cancelled");
      const failed = toolEvents(turn.events).filter((e) => e.status === "failed");
      expect(failed.length).toBeGreaterThanOrEqual(1);
      expect(turn.events.indexOf(failed[0])).toBeLessThan(turn.events.indexOf(done));
      expect(ask.taskId).toBe(turn.handle.id);
      const before = turn.events.length;
      turn.answerLate(true);
      await settle();
      expect(turn.events.length).toBe(before);
      expect(turn.events.at(-1)).toBe(done);
      expect(existsSync(join(cwd, MARKER))).toBe(false);
    }

    describe("Turns", () => {
      it("streams text then done completed", async () => {
        const turn = prompt(open("allow-flow"), "say hello", "allow");
        await turn.handle.done;
        const done = turn.events.at(-1);
        expect(done).toEqual({ type: "done", outcome: "completed" });
        expect(turn.events.filter((e) => e.type === "done")).toHaveLength(1);
        expect(turn.events.findIndex((e) => e.type === "text")).toBeGreaterThanOrEqual(0);
      }, TIMEOUT);

      it("tool events arrive in started-then-completed order", async () => {
        const turn = prompt(open("allow-flow"), "make a file", "allow");
        await turn.handle.done;
        const tools = toolEvents(turn.events);
        expect(tools.length).toBeGreaterThanOrEqual(2);
        const id = tools[0].id;
        expect(tools.filter((e) => e.id === id).map((e) => e.status)).toEqual(["started", "completed"]);
        expect(tools.filter((e) => e.id === id).every((e) => e.name === tools[0].name)).toBe(true);
      }, TIMEOUT);

      it("a permission ask reaches onPermission and allow lets the task finish", async () => {
        const turn = prompt(open("allow-flow"), "make a file", "allow");
        await turn.handle.done;
        expect(turn.asks).toHaveLength(1);
        expect(turn.asks[0].taskId).toBe(turn.handle.id);
        expect(turn.asks[0].toolName).not.toBe("");
        expect(turn.asks[0].summary).not.toBe("");
        expect(existsSync(join(cwd, MARKER))).toBe(true);
        expect(turn.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
      }, TIMEOUT);

      it("deny ends the task without the edit", async () => {
        const turn = prompt(open("allow-flow"), "make a file", "deny");
        await turn.handle.done;
        expect(turn.asks).toHaveLength(1);
        const tools = toolEvents(turn.events);
        const id = tools[0].id;
        expect(tools.filter((e) => e.id === id).map((e) => e.status)).toEqual(["started", "failed"]);
        expect(tools.some((e) => e.status === "completed")).toBe(false);
        expect(existsSync(join(cwd, MARKER))).toBe(false);
        expect(turn.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
      }, TIMEOUT);

      it("cancel ends with outcome cancelled and denies anything pending", async () => {
        const turn = prompt(open("allow-flow"), "make a file", "never");
        await turn.firstAsk;
        await turn.handle.cancel();
        expect(turn.events.at(-1)?.type).toBe("done");
        await turn.handle.done;
        await expectPendingDenied(turn);
        await turn.handle.cancel(); // a cancel after the end does nothing
        expect(turn.events.filter((e) => e.type === "done")).toHaveLength(1);
      }, TIMEOUT);

      it("a child that exits non-zero ends with outcome failed and the error text", async () => {
        const turn = prompt(open("exit-nonzero"), "say hello", "allow");
        await turn.handle.done;
        const done = turn.events.at(-1);
        expect(done?.type === "done" && done.outcome).toBe("failed");
        expect(done?.type === "done" && done.error).toContain("exit-nonzero");
        expect(turn.events.filter((e) => e.type === "done")).toHaveLength(1);
      }, TIMEOUT);
    });

    describe("Sessions", () => {
      it("a second prompt after the first task is done runs as a task of the same session and ends done completed", async () => {
        const session = open("allow-flow");
        const first = prompt(session, "make a file", "allow");
        await first.handle.done;
        expect(first.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
        const second = prompt(session, "and again", "allow");
        await second.handle.done;
        expect(second.handle.id).not.toBe(first.handle.id);
        expect(second.events.at(-1)).toEqual({ type: "done", outcome: "completed" });
        expect(second.asks.every((a) => a.taskId === second.handle.id)).toBe(true);
        expect(launches().length).toBeGreaterThanOrEqual(1);
      }, TIMEOUT);

      it("cancel leaves the session open for the next prompt", async () => {
        const session = open("hangs");
        const first = prompt(session, "wait", "allow");
        await first.firstText;
        await first.handle.cancel();
        expect(first.events.at(-1)).toEqual({ type: "done", outcome: "cancelled" });
        const second = prompt(session, "wait again", "allow");
        await second.firstText;
        expect(second.events.some((e) => e.type === "done")).toBe(false);
        await second.handle.cancel();
        await second.handle.done;
        expect(second.events.at(-1)).toEqual({ type: "done", outcome: "cancelled" });
      }, TIMEOUT);

      it("close during a task ends it with outcome cancelled, ends the child process and denies anything pending", async () => {
        const session = open("allow-flow");
        const turn = prompt(session, "make a file", "never");
        await turn.firstAsk;
        await session.close();
        expect(turn.events.at(-1)?.type).toBe("done");
        await turn.handle.done;
        await expectPendingDenied(turn);
        const started = launches();
        expect(started.length).toBeGreaterThanOrEqual(1);
        for (const { pid } of started) expect(isAlive(pid)).toBe(false);
      }, TIMEOUT);

      it("a prompt after close rejects with SessionClosedError and starts nothing", async () => {
        const session = open("allow-flow");
        await session.close();
        const turn = prompt(session, "too late", "allow");
        await expect(turn.handle.done).rejects.toBeInstanceOf(SessionClosedError);
        await settle();
        expect(turn.events).toEqual([]);
        expect(turn.asks).toEqual([]);
        expect(launches()).toEqual([]);
      }, TIMEOUT);

      it("a prompt while a task runs rejects with SessionBusyError", async () => {
        const session = open("hangs");
        const first = prompt(session, "wait", "allow");
        await first.firstText;
        const before = launches().length;
        const second = prompt(session, "me too", "allow");
        await expect(second.handle.done).rejects.toBeInstanceOf(SessionBusyError);
        await settle();
        expect(second.events).toEqual([]);
        expect(launches().length).toBe(before);
        expect(first.events.some((e) => e.type === "done")).toBe(false);
        await first.handle.cancel();
        expect(first.events.at(-1)).toEqual({ type: "done", outcome: "cancelled" });
      }, TIMEOUT);

      it("close twice does nothing the second time", async () => {
        const session = open("hangs");
        const turn = prompt(session, "wait", "allow");
        await turn.firstText;
        await session.close();
        expect(turn.events.at(-1)).toEqual({ type: "done", outcome: "cancelled" });
        const count = turn.events.length;
        await session.close();
        await settle();
        expect(turn.events.length).toBe(count);
        for (const { pid } of launches()) expect(isAlive(pid)).toBe(false);
      }, TIMEOUT);
    });
  });
}
