import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { taskFailureWords, type TaskFailure } from "../../shared/task-failure";
import type { AcpAgentSpec } from "./acp-agents";
import type { TaskChoice } from "../config";
import { ACP_PROTOCOL_VERSION, AgentFailure, WireError, wirePeer, type WirePeer } from "./acp-wire";
import {
  dropCutStart, hideAddress, SessionBusyError, SessionClosedError, summarizeToolInput,
  type ConnectorSession, type HarnessConnector, type PermissionAsk, type SessionRequest, type TaskEvent,
  type TaskHandle, type TaskHandlers,
} from "./types";

const KILL_AFTER_MS = 2_000;
const STDERR_LIMIT = 2_000;
const TOOLS_PLACEHOLDER = "<tools address>";
const COULD_NOT_START = "The agent could not be started";
const NO_SESSION = "The agent did not start a session";
const SESSION_CLOSED = "The session is closed";
const AGENT_GONE = "The agent has stopped. Open a new session to go on.";
const WIRE_BROKE = "The agent stopped speaking the protocol";
const PROMPT_REFUSED = "The agent answered the prompt with an error";
const STOP_REASONS: Record<string, string> = {
  max_tokens: "The agent stopped: max_tokens",
  max_turn_requests: "The agent stopped: max_turn_requests",
  refusal: "The agent stopped: refusal",
};
const OTHER_STOP_REASON = "The agent stopped for a reason Lobby does not know";
const CANCELLED = { outcome: { outcome: "cancelled" } };

type Done = Extract<TaskEvent, { type: "done" }>;
type Exit = { code: number | null; signal: NodeJS.Signals | null; spawnError?: Error; stderr: string; cut: boolean; endedByLobby: boolean }; // cut: stderr's start was dropped
type Fields = Record<string, unknown>;
type Problem = { error: string; failure: TaskFailure };
type Option = { optionId: string; name?: unknown; kind?: unknown };

const NOT_STARTED: Exit = { code: null, signal: null, stderr: "", cut: false, endedByLobby: false };

// One task is one turn: one session/prompt on the session's one protocol session.
type Turn = {
  taskId: string;
  handlers: TaskHandlers;
  ended: boolean;                                                         // done has been sent
  reply?: Promise<unknown>;                                               // the session/prompt answer, once sent
  finished: Promise<void>;
  resolveFinished: () => void;
  asks: Map<string, { toolCallId?: string; cancel: () => void }>;        // asks waiting on onPermission, by ask id
  titles: Map<string, string>;                                            // tool call id to the title first seen
  commands: Map<string, string>;                                          // tool call id to the latest rawInput.command
  rawInputs: Map<string, unknown>;                                        // tool call id to the latest rawInput
  started: Map<string, string>;                                           // tool call id to the name it started with
  endedTools: Set<string>;                                                // tool call ids that had their completed or failed
  denied: Set<string>;                                                    // tool call ids Lobby denied
  messages: Map<string, number>;                                          // message id to its number, in the order they began
  unnamed?: string;                                                       // stands in for the id of the message being written, when the agent gives none
};

const fields = (v: unknown): Fields => (typeof v === "object" && v !== null ? (v as Fields) : {});
const text = (v: unknown): string => (typeof v === "string" ? v : "");

// "always" anywhere in an option rules it out, whatever else it matches.
const saysAlways = (o: Option) => /always/i.test(`${text(o.kind)} ${o.optionId} ${text(o.name)}`);
const isAllowOnce = (o: Option) => o.kind === "allow_once" || (o.kind == null && o.optionId === "allow-once");
const isRejectOnce = (o: Option) => o.kind === "reject_once" || (o.kind == null && o.optionId === "reject-once");
const selected = (o: Option) => ({ outcome: { outcome: "selected", optionId: o.optionId } });

// The task's scope address, and its token, are hidden from the agent's stderr before it is cut.
function exitText(exit: Exit, req: SessionRequest): string {
  if (exit.spawnError) return COULD_NOT_START;
  if (exit.endedByLobby) return WIRE_BROKE;
  const kept = exit.cut ? dropCutStart(exit.stderr, [req.lobbyTools?.url]) : exit.stderr;
  const stderr = hideAddress(kept, req.lobbyTools?.url, TOOLS_PLACEHOLDER).trim().slice(-STDERR_LIMIT);
  if (stderr) return stderr;
  return exit.code === null ? `the agent was ended by ${exit.signal}` : `the agent exited with code ${exit.code}`;
}

// What the agent is told of the folders its task was given beside its work folder. Naming them to its program, where
// that can be done at all, only lets it in: Codex, OpenCode and Grok Build tell their model nothing of it, and a
// microapp can't, since it never learns a folder's path (ADR 0108). Each path is quoted, so none reads as more words.
export function foldersNote(folders: SessionRequest["extraFolders"]): string {
  if (!folders?.length) return "";
  const lines = folders.map((f) => `- ${JSON.stringify(f.path)}${f.write ? "" : " (to read, not to change)"}`);
  return `Lobby added these folders to this task, as additional working directories beside your own:\n${lines.join("\n")}\n\n`;
}

function refused(taskId: string, error: Error): TaskHandle {
  const done = Promise.reject(error);
  done.catch(() => {}); // still rejects for whoever awaits it, without an unhandled rejection otherwise
  return { id: taskId, cancel: async () => {}, done };
}

// choice: the model and effort the person chose for this agent in Settings, read as each session starts (ADR 0083).
export function acpConnector(spec: AcpAgentSpec, opts: { choice?: () => TaskChoice } = {}): HarnessConnector {
  return {
    id: spec.id,
    async available() {
      return (await spec.command()) ? { installed: true } : { installed: false, reason: taskFailureWords("not-installed", spec.id) };
    },
    openSession: (req) => openSession(spec, req, opts.choice?.() ?? {}),
  };
}

type ConfigOption = { id: string; category?: string; currentValue?: unknown; options: { value: string; name: string }[] };

// The agent's select options, flattened out of their groups. Only the model and effort ones are read.
export function configOptions(raw: unknown): ConfigOption[] {
  return (Array.isArray(raw) ? raw : []).map(fields).filter((o) => typeof o.id === "string" && o.type === "select").map((o) => {
    const flat = (Array.isArray(o.options) ? o.options : []).flatMap((x) => {
      const f = fields(x);
      return Array.isArray(f.options) ? f.options.map(fields) : [f];
    });
    const options = flat.filter((x) => typeof x.value === "string").map((x) => ({ value: x.value as string, name: typeof x.name === "string" ? x.name : x.value as string }));
    return { id: o.id as string, ...(typeof o.category === "string" ? { category: o.category } : {}), currentValue: o.currentValue, options };
  });
}

const modelOption = (list: ConfigOption[]) => list.find((o) => o.category === "model") ?? list.find((o) => o.id === "model");
const effortOption = (list: ConfigOption[]) => list.find((o) => o.category === "thought_level");

// An agent that lists its models only in the older `models` field, and selects one with session/set_model.
export function legacyModels(created: Fields): { current?: string; options: { value: string; name: string }[] } | undefined {
  const models = created.models === undefined ? undefined : fields(created.models);
  if (!models || !Array.isArray(models.availableModels)) return undefined;
  const options = models.availableModels.map(fields).filter((m) => typeof m.modelId === "string")
    .map((m) => ({ value: m.modelId as string, name: typeof m.name === "string" ? m.name : m.modelId as string }));
  return { ...(typeof models.currentModelId === "string" ? { current: models.currentModelId } : {}), options };
}

// Selects the chosen model, then the chosen effort, on a new protocol session. A choice the agent does not offer is
// refused here, so a task never runs on a model the person did not pick. Answers false when it refused.
export async function applyChoice(p: WirePeer, sessionId: string, created: Fields, choice: TaskChoice): Promise<boolean> {
  let options = configOptions(created.configOptions);
  if (choice.model !== undefined) {
    const model = modelOption(options);
    const legacy = model ? undefined : legacyModels(created);
    const offered = model?.options ?? legacy?.options ?? [];
    if (!offered.some((o) => o.value === choice.model)) return false;
    if (model && model.currentValue !== choice.model) {
      const set = fields(await p.request("session/set_config_option", { sessionId, configId: model.id, value: choice.model }));
      if (set.configOptions !== undefined) options = configOptions(set.configOptions);
    } else if (legacy && legacy.current !== choice.model) {
      await p.request("session/set_model", { sessionId, modelId: choice.model });
    }
  }
  if (choice.effort !== undefined) {
    const effort = effortOption(options);
    if (!effort?.options.some((o) => o.value === choice.effort)) return false;
    if (effort.currentValue !== choice.effort) await p.request("session/set_config_option", { sessionId, configId: effort.id, value: choice.effort });
  }
  return true;
}

function openSession(spec: AcpAgentSpec, req: SessionRequest, choice: TaskChoice): ConnectorSession {
  const mode = spec.modeFor(req.mode);
  let closed = false;
  let closing: Promise<void> | undefined;
  let current: Turn | undefined;
  let child: ChildProcess | undefined;
  let peer: WirePeer | undefined;
  let exited: Promise<Exit> | undefined;          // settles after the child's close, so stderr is drained
  let exit: Exit | undefined;
  let termSent = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let sessionId: string | undefined;              // the protocol's session id
  let prompted = false;                           // the protocol session has had its first prompt
  let draining: Promise<void> | undefined;        // a cancelled session/prompt the agent has not answered yet

  function sendTerm(): void {
    const c = child;
    if (!c || termSent || c.exitCode !== null || c.signalCode !== null) return;
    termSent = true;
    c.kill("SIGTERM");
    killTimer = setTimeout(() => c.kill("SIGKILL"), KILL_AFTER_MS);
  }

  // Ends the agent process: at once, or after graceMs if it has not exited by then on its own.
  function endAgent(graceMs: number): Promise<Exit> {
    if (!exited) return Promise.resolve(NOT_STARTED);
    if (graceMs === 0) {
      clearTimeout(graceTimer);
      sendTerm();
    } else {
      graceTimer ??= setTimeout(sendTerm, graceMs);
    }
    return exited;
  }

  function spawnAgent(file: string, args: string[], env: Record<string, string>): WirePeer | undefined {
    let c: ChildProcess;
    try {
      // No shell. With no variables of its own there is no env option: the agent inherits Lobby's environment
      // unchanged, and runs on the person's existing sign-in.
      const options = Object.keys(env).length === 0 ? {} : { env: { ...process.env, ...env } };
      c = spawn(file, args, { cwd: req.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], ...options });
    } catch {
      return undefined;
    }
    child = c;
    let stderr = "";
    let cut = false;
    let spawnError: Error | undefined;
    c.stdin?.on("error", () => {}); // an agent that ends first only breaks the pipe
    c.stderr?.setEncoding("utf8");
    c.stderr?.on("data", (chunk: string) => {
      const joined = stderr + chunk;
      if (joined.length > 2 * STDERR_LIMIT) cut = true;
      stderr = joined.slice(-2 * STDERR_LIMIT);
    });
    exited = new Promise((resolve) => {
      const done = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(graceTimer);
        clearTimeout(killTimer);
        p.close();
        exit ??= { code, signal, spawnError, stderr, cut, endedByLobby: termSent };
        resolve(exit);
      };
      c.on("error", (e) => {
        spawnError ??= e;
        if (c.pid === undefined) done(null, null);
      });
      c.on("exit", () => clearTimeout(killTimer));
      c.on("close", done);
    });
    const p = spec.peer?.(c.stdout!, c.stdin!, req) ?? wirePeer(c.stdout!, c.stdin!);
    p.onRequest(onAgentRequest);
    p.onNotification(onAgentNotification);
    return p;
  }

  // Start-up: spawn, initialize, session/new, then the mode. Resolves to the error every turn ends with, if any.
  async function start(): Promise<Problem | undefined> {
    const known = (failure: TaskFailure): Problem => ({ error: taskFailureWords(failure, spec.id), failure });
    const other = (error: string): Problem => ({ error, failure: "unknown" });
    const command = await spec.command();
    if (closed) return other(SESSION_CLOSED);
    if (!command) return known("not-installed");
    if (await spec.unsafe?.(req.cwd)) return known("setting");
    if (closed) return other(SESSION_CLOSED);
    const p = spawnAgent(command.file, command.args, { ...command.env, ...mode.env, ...spec.envFor?.(req) });
    if (!p) return other(COULD_NOT_START);
    peer = p;
    let step = "initialize";
    try {
      await p.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} });
      step = "session/new";
      // The task's scope, if it has one, as the protocol's HTTP server entry; Cursor asks about each call as it asks.
      const mcpServers = req.lobbyTools ? [{ type: "http", name: "lobby", url: req.lobbyTools.url, headers: [] }] : [];
      const folders = spec.takesFolders && req.extraFolders?.length ? { additionalDirectories: req.extraFolders.map((f) => f.path) } : {};
      const created = fields(await p.request("session/new", { cwd: req.cwd, mcpServers, ...folders }));
      if (typeof created.sessionId !== "string") {
        await endAgent(0);
        return other(NO_SESSION);
      }
      sessionId = created.sessionId;
      const modes = created.modes === undefined ? undefined : fields(created.modes);
      if (mode.setModeId !== undefined && modes?.currentModeId !== mode.setModeId) {
        // A session that cannot select its mode fails, so a read-only session never runs in the agent's default.
        step = "session/set_mode";
        await p.request("session/set_mode", { sessionId, modeId: mode.setModeId });
      }
      step = "the model or effort chosen in Settings";
      if (!await applyChoice(p, sessionId, created, choice)) {
        await endAgent(0);
        return known("model");
      }
      return undefined;
    } catch (e) {
      if (closed) return other(SESSION_CLOSED);
      if (e instanceof WireError) {
        await endAgent(0);
        // The text is Lobby's own; the agent's message is never shown.
        if (step === "session/new" && e.code === -32000) return known("signed-out");
        return other(`The agent refused ${step}`);
      }
      return other(exitText(await endAgent(KILL_AFTER_MS), req));
    }
  }

  const startup = start().catch((): Problem => ({ error: COULD_NOT_START, failure: "unknown" }));

  function emit(turn: Turn, e: TaskEvent): void {
    if (!turn.ended) turn.handlers.onEvent(e);
  }

  function toolStarted(turn: Turn, id: string): void {
    if (turn.started.has(id)) return;
    const name = turn.titles.get(id) ?? "tool";
    turn.started.set(id, name);
    emit(turn, { type: "tool", id, name, status: "started" });
  }

  function toolEnded(turn: Turn, id: string, status: "completed" | "failed"): void {
    if (turn.endedTools.has(id)) return;
    toolStarted(turn, id);
    turn.endedTools.add(id);
    emit(turn, { type: "tool", id, name: turn.started.get(id)!, status });
  }

  // An agent that gives its messages no id, as Grok Build does, begins a new one when it writes again after a tool
  // call: so a microapp can tell the answer from what was said on the way (ADR 0108).
  function messageNumber(turn: Turn, id: unknown): { message: number } {
    const key = typeof id === "string" ? id : (turn.unnamed ??= `\0${turn.messages.size}`);
    if (!turn.messages.has(key)) turn.messages.set(key, turn.messages.size);
    return { message: turn.messages.get(key)! };
  }

  function remember(turn: Turn, id: string, call: Fields): void {
    if (typeof call.title === "string" && !turn.titles.has(id)) turn.titles.set(id, call.title);
    if (call.rawInput !== undefined) turn.rawInputs.set(id, call.rawInput);
    const command = fields(call.rawInput).command;
    if (typeof command === "string") turn.commands.set(id, command);
  }

  // The turn that may receive the agent's traffic: none while a cancelled prompt is still being answered.
  function liveTurn(params: Fields): Turn | undefined {
    const turn = current;
    if (draining || !turn || turn.ended || !turn.reply || params.sessionId !== sessionId) return undefined;
    return turn;
  }

  // Maps one session/update to events. Text and tool input are never logged or kept beyond the turn.
  function onAgentNotification(method: string, params: unknown): void {
    if (method !== "session/update") return;
    const turn = liveTurn(fields(params));
    if (!turn) return;
    const update = fields(fields(params).update);
    const kind = update.sessionUpdate;
    if (kind === "agent_message_chunk") {
      const content = fields(update.content);
      if (content.type === "text" && typeof content.text === "string") emit(turn, { type: "text", text: content.text, ...messageNumber(turn, update.messageId) });
      return;
    }
    if (kind !== "tool_call" && kind !== "tool_call_update") return;
    const id = update.toolCallId;
    if (typeof id !== "string") return;
    if (!turn.titles.has(id) && !turn.started.has(id)) turn.unnamed = undefined; // a new call: what is written next is a new message
    remember(turn, id, update);
    if (turn.denied.has(id)) return; // Cursor reports a rejected call as completed
    const status = update.status;
    if (status === "completed" || status === "failed") toolEnded(turn, id, status);
    else if (status === "pending" || status === "in_progress" || (kind === "tool_call" && status == null)) toolStarted(turn, id);
  }

  function summarize(turn: Turn, id: string | undefined, call: Fields, title: string): string {
    let summary: string;
    const location = fields(Array.isArray(call.locations) ? call.locations[0] : undefined).path;
    if (call.kind === "execute") {
      summary = summarizeToolInput("Bash", { command: (id && turn.commands.get(id)) || title });
    } else if (call.kind === "edit" && typeof location === "string") {
      summary = summarizeToolInput("Edit", { file_path: location }, req.cwd);
    } else {
      const content = (Array.isArray(call.content) ? call.content : [])
        .map((c) => fields(fields(c).content))
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text as string)
        .join("\n");
      summary = summarizeToolInput(title, (id && turn.rawInputs.get(id)) ?? (content || undefined));
    }
    return summary || title;
  }

  function askPerson(turn: Turn, ask: PermissionAsk, toolCallId?: string): Promise<boolean | "cancelled"> {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (answer: boolean | "cancelled") => {
        if (settled) return; // a late answer after a cancel or close has no effect
        settled = true;
        turn.asks.delete(ask.id);
        resolve(answer);
      };
      turn.asks.set(ask.id, { toolCallId, cancel: () => settle("cancelled") });
      new Promise<{ allow: boolean }>((r) => r(turn.handlers.onPermission(ask))).then(
        (answer) => settle(answer?.allow === true),
        () => settle(false),
      );
    });
  }

  async function onPermissionRequest(params: Fields): Promise<unknown> {
    const turn = liveTurn(params);
    if (!turn) return CANCELLED;
    const call = fields(params.toolCall);
    const id = typeof call.toolCallId === "string" ? call.toolCallId : undefined;
    if (id) remember(turn, id, call);
    const title = (id && turn.titles.get(id)) || text(call.title) || "tool";
    const options = (Array.isArray(params.options) ? params.options : [])
      .map(fields)
      .filter((o): o is Option => typeof o.optionId === "string" && !saysAlways(o as Option));
    const allowOnce = options.filter(isAllowOnce);
    const rejectOnce = options.find(isRejectOnce);
    const deny = () => {
      if (id) {
        turn.denied.add(id);
        toolEnded(turn, id, "failed");
      }
      return rejectOnce ? selected(rejectOnce) : CANCELLED;
    };
    // Several allow-once options are answers to a question the person never saw, not a tool approval.
    if (req.mode === "read-only" || allowOnce.length !== 1) return deny();
    const ask: PermissionAsk = { id: randomUUID(), taskId: turn.taskId, toolName: title, summary: summarize(turn, id, call, title) };
    const answer = await askPerson(turn, ask, id);
    if (answer === "cancelled" || turn.ended) return CANCELLED;
    return answer ? selected(allowOnce[0]) : deny();
  }

  async function onAgentRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== "session/request_permission") throw new WireError(-32601, "Method not found");
    return onPermissionRequest(fields(params));
  }

  function finish(turn: Turn, done: Done): void {
    if (turn.ended) return;
    for (const ask of [...turn.asks.values()]) {
      ask.cancel();
      if (ask.toolCallId) {
        turn.denied.add(ask.toolCallId);
        toolEnded(turn, ask.toolCallId, "failed");
      }
    }
    // The session is free again before done is sent, so a handler may prompt the next turn at once.
    if (current === turn) current = undefined;
    turn.ended = true;
    turn.handlers.onEvent(done);
    turn.resolveFinished();
  }

  // Ends the turn at once. The agent's own answer to session/prompt may come much later (53 s in experiment 6);
  // until it does, the next prompt waits and the old prompt's traffic is dropped.
  function stop(turn: Turn): Promise<void> {
    if (turn.ended) return turn.finished;
    if (turn.reply && peer) {
      peer.notify("session/cancel", { sessionId });
      const drained: Promise<void> = turn.reply.then(() => {}, () => {}).then(() => {
        if (draining === drained) draining = undefined;
      });
      draining = drained;
    }
    finish(turn, { type: "done", outcome: "cancelled" });
    return turn.finished;
  }

  async function play(turn: Turn, prompt: string): Promise<Done | undefined> {
    const problem = await startup;
    if (turn.ended) return undefined;
    if (problem !== undefined) return { type: "done", outcome: "failed", ...problem };
    while (draining) await draining;
    if (turn.ended) return undefined;
    if (exit || !peer) return { type: "done", outcome: "failed", error: AGENT_GONE };
    // Said once: a follow-up is in the same conversation.
    const told = prompted ? "" : foldersNote(req.extraFolders);
    prompted = true;
    turn.reply = peer.request("session/prompt", { sessionId, prompt: [{ type: "text", text: told + prompt }] });
    try {
      const reason = fields(await turn.reply).stopReason;
      if (turn.ended) return undefined;
      if (reason === "end_turn") return { type: "done", outcome: "completed" };
      if (reason === "cancelled") return { type: "done", outcome: "cancelled" };
      return { type: "done", outcome: "failed", error: STOP_REASONS[text(reason)] ?? OTHER_STOP_REASON };
    } catch (e) {
      if (turn.ended) return undefined;
      if (e instanceof WireError) return { type: "done", outcome: "failed", error: PROMPT_REFUSED, ...(e instanceof AgentFailure ? { failure: e.failure } : {}) };
      // The connection closed: the agent exited, or broke the protocol and is ended here.
      const ended = await endAgent(KILL_AFTER_MS);
      return { type: "done", outcome: "failed", error: exitText(ended, req) };
    }
  }

  async function runTurn(turn: Turn, prompt: string): Promise<void> {
    let done: Done | undefined;
    try {
      done = await play(turn, prompt);
    } catch {
      done = { type: "done", outcome: "failed", error: COULD_NOT_START };
    }
    if (done) finish(turn, done);
  }

  return {
    id: randomUUID(),
    get sessionId() {
      return sessionId;
    },
    prompt(prompt, handlers) {
      const taskId = randomUUID();
      if (closed) return refused(taskId, new SessionClosedError("The session is closed"));
      if (current) return refused(taskId, new SessionBusyError("Another task of this session is running"));
      let resolveFinished!: () => void;
      const finished = new Promise<void>((r) => {
        resolveFinished = r;
      });
      const turn: Turn = {
        taskId, handlers, ended: false, finished, resolveFinished, asks: new Map(), titles: new Map(),
        commands: new Map(), rawInputs: new Map(), started: new Map(), endedTools: new Set(), denied: new Set(), messages: new Map(),
      };
      current = turn;
      void runTurn(turn, prompt);
      return { id: taskId, cancel: () => stop(turn), done: finished };
    },
    close() {
      if (!closing) {
        closed = true;
        if (current) void stop(current);
        closing = (async () => {
          // Lets the cancelled answers to pending asks reach the wire before it closes.
          await new Promise((r) => setImmediate(r));
          peer?.close();
          await endAgent(0);
        })();
      }
      return closing;
    },
  };
}
