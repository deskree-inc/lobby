import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { PermissionEndpoint, PermissionRoute } from "../permissions/mcp-endpoint";
import type { TaskFailure } from "../../shared/task-failure";
import { CLAUDE_EFFORTS } from "../../shared/task-agents";
import { resolveProgram } from "./resolve-program";
import {
  dropCutStart, hideAddress, SessionBusyError, SessionClosedError,
  type ConnectorSession, type HarnessConnector, type PermissionAsk, type SessionRequest, type TaskEvent,
  type TaskHandle, type TaskHandlers,
} from "./types";

// --restricted keeps the login and keeps the person's settings, hooks, rules and instruction files out;
// --tools gives back the command tools it removes (the product owner, 2026-11-30).
export const CLAUDE_ISOLATION_FLAGS: string[] = ["--restricted", "--tools", "Bash,Read,Edit,Write,Glob,Grep"];

const READ_ONLY_ALLOWED = ["--allowedTools", "Read", "Glob", "Grep"];
const READ_ONLY_FLAGS = [...READ_ONLY_ALLOWED, "--permission-prompts", "none"];
const PERMISSION_TOOL = "mcp__lobby_perm__approve";
// The task's scope is the server named lobby, so each of its tools is named mcp__lobby__<name> (decision 28).
const LOBBY_TOOL = "mcp__lobby__";
const MIN_VERSION = [2, 1, 302];
const VERSION_TIMEOUT_MS = 10_000;
const KILL_AFTER_MS = 2_000;
const SIGNED_IN_TIMEOUT_MS = 10_000;
const STDERR_LIMIT = 2_000;
const NOT_INSTALLED = "Claude Code is not installed";
const ENDPOINT_STOPPED = "Lobby's approval endpoint stopped";
const ADDRESS_PLACEHOLDER = "<approval address>";
const TOOLS_PLACEHOLDER = "<tools address>";

type Done = Extract<TaskEvent, { type: "done" }>;
// effort: one of Claude Code's own levels, or undefined for its default (ADR 0083).
type Options = { program?: string; endpoint: PermissionEndpoint; model(): string; effort?(): string | undefined };
const EFFORTS: readonly string[] = CLAUDE_EFFORTS;

// --effort and its level, only for one of Claude Code's own: a level is never a free argument.
function effortFlag(opts: Options): string[] {
  const effort = opts.effort?.();
  return effort !== undefined && EFFORTS.includes(effort) ? ["--effort", effort] : [];
}

type Exit = { code: number | null; signal: NodeJS.Signals | null; spawnError?: Error; stderr: string; cut: boolean }; // cut: stderr's start was dropped

// One task is one turn: one launch of `claude`, its events, and its done.
type Turn = {
  taskId: string;
  handlers: TaskHandlers;
  child?: ChildProcess;
  killTimer?: ReturnType<typeof setTimeout>;
  stopRequested: boolean;                           // cancel or close
  ended: boolean;                                   // done has been sent
  finished: Promise<void>;
  resolveFinished: () => void;
  pending: Map<string, (allow: boolean) => void>;   // asks waiting on onPermission, by ask id
  started: Map<string, string>;                     // tool id to name
  endedTools: Set<string>;                          // tool ids that had their completed or failed
  messages: Map<string, number>;                    // each message's number, by the id the stream gives it, in the order they began
  writing: Map<string, string>;                     // the message being written: the task's own under "", a subagent's under its tool id
  streamed: Set<string>;                            // the messages whose text came piece by piece
  reportedSessionId?: string;
  resultError?: string;                             // a result line that is an error: its subtype
  resultText?: string;                              // and its text, when it has one
  replyError?: string;                              // the kind on the reply Claude Code wrote instead of an answer
};

// Claude Code's kind for a reply it wrote in place of an answer, and that reply's text, as Lobby's reason (ADR 0066).
// The kinds are the program's own; the four seen are in test/fixtures/claude-code/failed-*.ndjson.
export function failureOf(kind: string | undefined, text: string): TaskFailure {
  switch (kind) {
    case "authentication_failed": return "signed-out";
    case "rate_limit": return "limit";
    case "billing_error": return "billing";
    case "model_not_found": return "model";
    case "server_error": return /ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|connection|network|proxy|fetch failed/i.test(text) ? "offline" : "service";
    default: return "unknown";
  }
}

// What Claude Code answers when it found no sign-in at all. A rejected key and an ended sign-in have words of their own.
const NO_LOGIN = /^Not logged in\b/;

export function claudeCodeConnector(opts: Options): HarnessConnector {
  let found = opts.program;
  const program = async (): Promise<string | null> => {
    found ??= (await resolveProgram("claude", process.env)) ?? undefined;
    return found ?? null;
  };
  return {
    id: "claude-code",
    async available() {
      const path = await program();
      if (!path) return { installed: false, reason: NOT_INSTALLED };
      const out = await new Promise<string | null>((resolve) => {
        try {
          execFile(path, ["--version"], { timeout: VERSION_TIMEOUT_MS }, (err, stdout) => {
            // A string code (ENOENT, EACCES) means the program could not be started at all.
            resolve(err && typeof err.code === "string" ? null : String(stdout));
          });
        } catch {
          resolve(null);
        }
      });
      if (out === null) return { installed: false, reason: NOT_INSTALLED };
      const m = /(\d+)\.(\d+)\.(\d+)/.exec(out);
      if (!m) return { installed: true, reason: "Could not read Claude Code's version" };
      if (olderThan(m.slice(1).map(Number), MIN_VERSION)) {
        return { installed: true, version: m[0], reason: "Claude Code 2.1.302 or later is needed" };
      }
      return { installed: true, version: m[0] };
    },
    openSession: (req) => openSession(req, program, opts),
  };
}

function olderThan(version: number[], min: number[]): boolean {
  for (let i = 0; i < min.length; i++) {
    if (version[i] !== min[i]) return version[i] < min[i];
  }
  return false;
}

// The extra folders this launch is given, each path exactly as given. A folder since removed, or replaced by a
// link, is left out.
function givenFolders(folders: SessionRequest["extraFolders"]): string[] {
  return (folders ?? []).flatMap(({ path }) => (stillTheFolder(path) ? [path] : []));
}

function stillTheFolder(path: string): boolean {
  try {
    return realpathSync.native(path) === path && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function refused(taskId: string, error: Error): TaskHandle {
  const done = Promise.reject(error);
  done.catch(() => {}); // still rejects for whoever awaits it, without an unhandled rejection otherwise
  return { id: taskId, cancel: async () => {}, done };
}

function openSession(req: SessionRequest, program: () => Promise<string | null>, opts: Options): ConnectorSession {
  const sessionId = randomUUID(); // given to --session-id; never changes
  let lastReported: string | undefined; // the session_id the most recent turn that reported one reported
  let closed = false;
  let closing: Promise<void> | undefined;
  let current: Turn | undefined;

  function emit(turn: Turn, e: TaskEvent): void {
    if (!turn.ended) turn.handlers.onEvent(e);
  }

  function toolFailed(turn: Turn, id: string, name: string): void {
    if (turn.ended || turn.endedTools.has(id)) return;
    turn.endedTools.add(id);
    emit(turn, { type: "tool", id, name, status: "failed" });
  }

  function denyPending(turn: Turn): void {
    for (const settle of [...turn.pending.values()]) settle(false);
  }

  function onAsk(turn: Turn, ask: PermissionAsk, toolUseId: string): Promise<{ allow: boolean }> {
    if (turn.ended) return Promise.resolve({ allow: false });
    if (turn.stopRequested) {
      toolFailed(turn, toolUseId, ask.toolName);
      return Promise.resolve({ allow: false });
    }
    return new Promise((resolve) => {
      let settled = false;
      const settle = (allow: boolean) => {
        if (settled) return; // a late answer after a cancel or close has no effect
        settled = true;
        turn.pending.delete(ask.id);
        if (!allow) toolFailed(turn, toolUseId, ask.toolName);
        resolve({ allow });
      };
      turn.pending.set(ask.id, settle);
      new Promise<{ allow: boolean }>((r) => r(turn.handlers.onPermission(ask))).then(
        (answer) => settle(answer?.allow === true),
        () => settle(false),
      );
    });
  }

  // Both addresses, and their tokens, out of a text that may reach an error.
  function hidden(text: string, approvalUrl: string | undefined): string {
    return hideAddress(hideAddress(text, approvalUrl, ADDRESS_PLACEHOLDER), req.lobbyTools?.url, TOOLS_PLACEHOLDER);
  }

  // A read-only turn's answer to any tool that is not one of Lobby's: no, with nobody asked.
  function denyUnasked(turn: Turn, ask: PermissionAsk, toolUseId: string): Promise<{ allow: boolean }> {
    toolFailed(turn, toolUseId, ask.toolName);
    return Promise.resolve({ allow: false });
  }

  function stop(turn: Turn): Promise<void> {
    if (turn.ended || turn.stopRequested) return turn.finished;
    turn.stopRequested = true;
    denyPending(turn);
    const child = turn.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      turn.killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS);
    }
    return turn.finished;
  }

  // A message's number in its turn: 0 for the first to begin, 1 for the next.
  function numberOf(turn: Turn, id: string): number {
    const known = turn.messages.get(id);
    if (known !== undefined) return known;
    turn.messages.set(id, turn.messages.size);
    return turn.messages.size - 1;
  }

  // One stream_event line (experiment 12): a message begins, or a piece of its text arrives. The pieces of a tool's
  // input and of the agent's thinking are passed over.
  function onPartial(turn: Turn, msg: Record<string, unknown>): void {
    const event = (typeof msg.event === "object" && msg.event !== null ? msg.event : {}) as Record<string, unknown>;
    const parent = typeof msg.parent_tool_use_id === "string" ? msg.parent_tool_use_id : "";
    if (event.type === "message_start") {
      const id = (event.message as { id?: unknown } | undefined)?.id;
      if (typeof id !== "string") return;
      turn.writing.set(parent, id);
      numberOf(turn, id);
    } else if (event.type === "content_block_delta") {
      const delta = (typeof event.delta === "object" && event.delta !== null ? event.delta : {}) as Record<string, unknown>;
      const id = turn.writing.get(parent);
      if (id === undefined || delta.type !== "text_delta" || typeof delta.text !== "string" || delta.text === "") return;
      turn.streamed.add(id);
      emit(turn, { type: "text", text: delta.text, message: numberOf(turn, id) });
    }
  }

  // Maps one stream-json line to events. Text and tool input are never logged or kept. A message's text arrives
  // piece by piece in stream_event lines and then whole in its assistant line: the whole is sent only when no piece
  // was.
  function onLine(turn: Turn, line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const msg = parsed as Record<string, unknown>;
    if (typeof msg.session_id === "string") turn.reportedSessionId = msg.session_id;
    if (msg.type === "stream_event") return onPartial(turn, msg);
    const content = (msg.message as { content?: unknown } | undefined)?.content;
    const blocks = (Array.isArray(content) ? content : []) as Record<string, unknown>[];
    if (msg.type === "assistant") {
      // A reply Claude Code writes in place of an answer, such as "Not logged in", carries a kind in error. It is not
      // the agent's text and never reaches a page: only its kind is kept, and only the task's own, not a subagent's,
      // says how the task ends (ADR 0066).
      if (typeof msg.error === "string") {
        if (msg.parent_tool_use_id == null) turn.replyError = msg.error;
        return;
      }
      const id = (msg.message as { id?: unknown } | undefined)?.id;
      const message = typeof id === "string" ? id : "";
      for (const b of blocks) {
        if (b.type === "text" && typeof b.text === "string" && !turn.streamed.has(message)) emit(turn, { type: "text", text: b.text, message: numberOf(turn, message) });
        if (b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string" && !turn.started.has(b.id)) {
          turn.started.set(b.id, b.name);
          emit(turn, { type: "tool", id: b.id, name: b.name, status: "started" });
        }
      }
    } else if (msg.type === "user") {
      for (const b of blocks) {
        if (b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        const name = turn.started.get(b.tool_use_id);
        if (name === undefined || turn.endedTools.has(b.tool_use_id)) continue;
        turn.endedTools.add(b.tool_use_id);
        emit(turn, { type: "tool", id: b.tool_use_id, name, status: b.is_error === true ? "failed" : "completed" });
      }
    } else if (msg.type === "result") {
      const said = msg.is_error === true && typeof msg.result === "string" && msg.result.trim() !== "";
      turn.resultError = msg.is_error === true ? String(msg.subtype) : undefined;
      turn.resultText = said ? (msg.result as string) : undefined;
    }
  }

  function runChild(turn: Turn, path: string, args: string[], text: string): Promise<Exit> {
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        // No shell and no env option: the child inherits Lobby's environment unchanged.
        child = spawn(path, args, { cwd: req.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      } catch (e) {
        resolve({ code: null, signal: null, spawnError: e as Error, stderr: "", cut: false });
        return;
      }
      turn.child = child;
      // The prompt goes on stdin, never on the command line: every account can read process arguments, and
      // `claude` would parse a prompt such as "--version" as a flag. A child that ends first only breaks the pipe.
      child.stdin?.on("error", () => {});
      child.stdin?.end(text);
      let spawnError: Error | undefined;
      let stderr = "";
      let cut = false;
      let partial = "";
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        const lines = (partial + chunk).split("\n");
        partial = lines.pop() ?? "";
        for (const line of lines) onLine(turn, line);
      });
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        const joined = stderr + chunk;
        if (joined.length > 2 * STDERR_LIMIT) cut = true;
        stderr = joined.slice(-2 * STDERR_LIMIT);
      });
      child.on("error", (e) => {
        spawnError ??= e;
      });
      child.on("exit", () => clearTimeout(turn.killTimer));
      child.on("close", (code, signal) => {
        clearTimeout(turn.killTimer);
        turn.child = undefined; // the endpoint's route outlives the turn, so it keeps no process
        if (partial !== "") onLine(turn, partial);
        resolve({ code, signal, spawnError, stderr, cut });
      });
    });
  }

  // Whether Claude Code has a sign-in of its own, by the exit code of `claude auth status` and nothing else: what it
  // prints names the person's account, so its output is never taken (ADR 0102). It starts in the person's home
  // folder, so no project's settings are read, and is the turn's child, so a cancel ends it.
  function hasSignIn(turn: Turn, path: string): Promise<boolean> {
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(path, ["auth", "status"], { cwd: homedir(), windowsHide: true, stdio: "ignore", timeout: SIGNED_IN_TIMEOUT_MS, killSignal: "SIGKILL" });
      } catch {
        resolve(false);
        return;
      }
      turn.child = child;
      const end = (yes: boolean) => {
        clearTimeout(turn.killTimer);
        turn.child = undefined;
        resolve(yes);
      };
      child.on("error", () => end(false));
      child.on("close", (code) => end(code === 0));
    });
  }

  async function launch(turn: Turn, text: string, setup: { configDir?: string; url?: string }): Promise<Done> {
    const path = await program();
    if (!path) return { type: "done", outcome: "failed", error: NOT_INSTALLED, failure: "not-installed" };
    // A read-only task with Lobby's tools keeps its allow-list and gets the approval tool, so each call to the scope
    // is asked; every other tool it would ask about is denied below, unasked, as a read-only task's is without it.
    const readOnly = req.mode === "read-only";
    const modeArgs = readOnly ? [...(req.lobbyTools ? READ_ONLY_ALLOWED : READ_ONLY_FLAGS)] : [];
    let route: PermissionRoute | undefined;
    if (!readOnly || req.lobbyTools) {
      setup.configDir = await mkdtemp(join(tmpdir(), "lobby-perm-"));
      route = {
        cwd: await realpath(req.cwd),
        onAsk: (ask: PermissionAsk, id: string) => (readOnly && !ask.toolName.startsWith(LOBBY_TOOL) ? denyUnasked(turn, ask, id) : onAsk(turn, ask, id)),
      };
      setup.url = opts.endpoint.urlFor(turn.taskId, route);
      // Both addresses authorise something, so they go in a file only the person can read, never on a command line.
      const file = join(setup.configDir, "mcp.json");
      const servers = {
        lobby_perm: { type: "http", url: setup.url },
        ...(req.lobbyTools ? { lobby: { type: "http", url: req.lobbyTools.url } } : {}),
      };
      await writeFile(file, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
      await chmod(file, 0o600);
      modeArgs.push("--mcp-config", file, "--permission-prompt-tool", PERMISSION_TOOL);
    }
    if (turn.stopRequested) return { type: "done", outcome: "cancelled" };
    // From here to the spawn in runChild nothing is awaited, so the folders are checked as claude starts. The route
    // learns the same folders, for the summaries of its asks.
    const folders = givenFolders(req.extraFolders);
    if (route) route.folders = folders;
    const args = [
      "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--strict-mcp-config", "--model", opts.model(),
      ...effortFlag(opts),
      ...CLAUDE_ISOLATION_FLAGS,
      ...folders.flatMap((path) => ["--add-dir", path]),
      ...modeArgs,
      ...(lastReported === undefined ? ["--session-id", sessionId] : ["--resume", lastReported]),
    ];
    const exit = await runChild(turn, path, args, text);
    if (turn.stopRequested) return { type: "done", outcome: "cancelled" };
    if (route && opts.endpoint.stopped()) return { type: "done", outcome: "failed", error: ENDPOINT_STOPPED, failure: "stopped" };
    if (exit.spawnError) return { type: "done", outcome: "failed", error: exit.spawnError.message, failure: "unknown" };
    // A failure Claude Code explains, such as a sign-in or a usage limit, comes as a result line with its text, then
    // exit code 1 and nothing on stderr: that text is the error, before stderr. Hidden before it is cut, so no part of
    // an address is left at the cut.
    const said = turn.resultText === undefined ? undefined : hidden(turn.resultText, setup.url).trim().slice(0, STDERR_LIMIT);
    let failure = turn.resultError === undefined ? "unknown" : failureOf(turn.replyError, said ?? "");
    if (failure === "signed-out" && NO_LOGIN.test(said ?? "") && await hasSignIn(turn, path)) failure = "login-unused";
    if (turn.stopRequested) return { type: "done", outcome: "cancelled" };
    if (exit.code !== 0) {
      const kept = exit.cut ? dropCutStart(exit.stderr, [setup.url, req.lobbyTools?.url]) : exit.stderr;
      const stderr = hidden(kept, setup.url).trim().slice(-STDERR_LIMIT);
      const fallback = exit.code === null ? `claude was ended by ${exit.signal}` : `claude exited with code ${exit.code}`;
      return { type: "done", outcome: "failed", error: said ?? (stderr || fallback), failure };
    }
    if (turn.resultError !== undefined) return { type: "done", outcome: "failed", error: said ?? turn.resultError, failure };
    return { type: "done", outcome: "completed" };
  }

  async function runTurn(turn: Turn, text: string): Promise<void> {
    const setup: { configDir?: string; url?: string } = {};
    let done: Done;
    try {
      done = await launch(turn, text, setup);
    } catch (e) {
      done = turn.stopRequested
        ? { type: "done", outcome: "cancelled" }
        : { type: "done", outcome: "failed", error: e instanceof Error ? e.message : String(e), failure: "unknown" };
    }
    denyPending(turn);
    if (setup.configDir) await rm(setup.configDir, { recursive: true, force: true }).catch(() => {});
    if (done.error !== undefined) done = { ...done, error: hidden(done.error, setup.url) };
    if (turn.reportedSessionId !== undefined) lastReported = turn.reportedSessionId;
    // The session is free again before done is sent, so a handler may prompt the next turn at once.
    current = undefined;
    turn.ended = true;
    turn.handlers.onEvent(done);
    turn.resolveFinished();
  }

  return {
    id: randomUUID(),
    sessionId,
    prompt(text, handlers) {
      const taskId = randomUUID();
      if (closed) return refused(taskId, new SessionClosedError("The session is closed"));
      if (current) return refused(taskId, new SessionBusyError("Another task of this session is running"));
      let resolveFinished!: () => void;
      const finished = new Promise<void>((r) => {
        resolveFinished = r;
      });
      const turn: Turn = {
        taskId, handlers, stopRequested: false, ended: false, finished, resolveFinished,
        pending: new Map(), started: new Map(), endedTools: new Set(),
        messages: new Map(), writing: new Map(), streamed: new Set(),
      };
      current = turn;
      void runTurn(turn, text);
      return { id: taskId, cancel: () => stop(turn), done: finished };
    },
    close() {
      if (!closing) {
        closed = true;
        closing = current ? stop(current) : Promise.resolve();
      }
      return closing;
    },
  };
}
