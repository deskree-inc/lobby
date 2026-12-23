// Codex's own protocol, `codex app-server`, behind the calls of the Agent Client Protocol (ADR 0086), so a Codex task
// runs through the same connector, asks and stops as every other agent's. Written from the types codex-cli 0.179.0
// generates and from runs of it. Nothing here logs a message, and no error carries anything Codex sent.
import { randomUUID } from "node:crypto";
import { summarizeToolInput, type SessionRequest } from "./types";
import { AgentFailure, WireError, wirePeer, type WirePeer } from "./acp-wire";
import type { TaskFailure } from "../../shared/task-failure";

type Fields = Record<string, unknown>;
type Model = { id: string; name: string; efforts: string[]; effort?: string };
type Turn = { id?: string; cancelled?: boolean; resolve(v: unknown): void; reject(e: Error): void };

// The person's Codex may hold a server named "lobby", from Settings' switch. Codex would merge the task's own with it,
// and it serves more than the task was given, so it is off for a task, and the task's has a name of its own.
const TASK_SERVER = "lobby_task_";
const PERSONS_SERVER = [{ command: "lobby" }, { url: "http://127.0.0.1" }]; // whichever kind it is: Codex refuses a mix
const serverName = (name: string) => (name.startsWith(TASK_SERVER) ? "lobby" : name);
const REASON_LIMIT = 300;
// Codex keeps trying while it has no network. A turn that has only been retrying for this long is ended as offline.
export const RETRY_MS = 60_000;
const SIGNED_OUT = -32000; // the Agent Client Protocol's own code for it
const OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
];

const fields = (v: unknown): Fields => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Fields) : {});
const list = (v: unknown): Fields[] => (Array.isArray(v) ? v.map(fields) : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

// Why a turn failed, from codexErrorInfo: a word, or an object whose one key is the word.
export function codexFailure(info: unknown): TaskFailure {
  const word = typeof info === "string" ? info : Object.keys(fields(info))[0] ?? "";
  const status = fields(fields(info)[word]).httpStatusCode;
  if (word === "unauthorized" || status === 401) return "signed-out";
  if (word === "usageLimitExceeded" || word === "rateLimitExceeded" || status === 429) return "limit";
  if (/SpendLimitExceeded$/.test(word)) return "billing";
  if (word === "modelNotFound") return "model";
  if (word === "serverOverloaded" || word === "internalServerError") return "service";
  if (/^(httpConnectionFailed|responseStream|responseTooManyFailedAttempts)/.test(word)) return typeof status === "number" ? "service" : "offline";
  return "unknown";
}

// What an edit does to each file it touches, so none is left out of what the person is asked.
type Edit = { path: string; does: "Edit" | "Create" | "Delete" | "Move"; to?: string };
function editedFiles(changes: unknown): Edit[] {
  return list(changes).flatMap((c): Edit[] => {
    const path = text(c.path);
    const { type, move_path } = fields(c.kind);
    if (path === "") return [];
    if (text(move_path) !== "") return [{ path, does: "Move", to: text(move_path) }];
    return [{ path, does: type === "delete" ? "Delete" : type === "add" ? "Create" : "Edit" }];
  });
}
function editLine(e: Edit, cwd: string): string {
  const shown = (path: string) => summarizeToolInput("Edit", { file_path: path }, cwd); // inside the task's folder: from there
  return `${e.does} ${shown(e.path)}${e.to === undefined ? "" : ` to ${shown(e.to)}`}`;
}

function editCall(toolCallId: unknown, files: Edit[], cwd: string, more: string[] = []): Fields {
  const [first] = files;
  if (files.length === 1 && more.length === 0 && first?.does === "Edit") return { toolCallId, kind: "edit", title: "Edit", locations: [{ path: first.path }] };
  const title = files.length === 1 ? first!.does : `Change ${files.length} files`;
  return { toolCallId, kind: "other", title, rawInput: [...more, ...files.map((e) => editLine(e, cwd))] };
}

// One of Codex's items as a tool call, or undefined for one that is no tool, such as a message.
function toolCall(item: Fields, cwd: string): Fields | undefined {
  const toolCallId = item.id;
  if (item.type === "commandExecution") return { toolCallId, kind: "execute", title: text(item.command), rawInput: { command: item.command } };
  if (item.type === "fileChange") return editCall(toolCallId, editedFiles(item.changes), cwd);
  if (item.type === "mcpToolCall") return { toolCallId, kind: "other", title: `${serverName(text(item.server))}: ${text(item.tool)}`, rawInput: item.arguments };
  if (item.type === "webSearch") return { toolCallId, kind: "fetch", title: "Web search" };
  return undefined;
}

export function codexPeer(fromAgent: NodeJS.ReadableStream, toAgent: NodeJS.WritableStream, req: SessionRequest, opts: { retryMs?: number } = {}): WirePeer {
  const wire = wirePeer(fromAgent, toAgent, {
    bare: true,
    onClose: () => settle((t) => t.reject(new Error("The connection to Codex closed"))),
  });
  const readOnly = req.mode === "read-only";
  let onRequest: ((method: string, params: unknown) => Promise<unknown>) | undefined;
  let onNotification: ((method: string, params: unknown) => void) | undefined;
  let threadId: string | undefined;
  let models: Model[] = [];
  let model = "";
  let effort: string | undefined;                 // what the person chose, or what the thread started with
  let turn: Turn | undefined;
  let retrying: ReturnType<typeof setTimeout> | undefined;
  let trouble: TaskFailure = "offline";           // why Codex last said it is retrying
  const calls = new Map<string, Fields>();        // this turn's tool calls, by item id
  const edits = new Map<string, Edit[]>();      // the files of this turn's edits, by item id

  function settle(end: (t: Turn) => void): void {
    clearTimeout(retrying);
    retrying = undefined;
    const t = turn;
    turn = undefined;
    calls.clear();
    edits.clear();
    if (t) end(t);
  }

  // Before Codex has named the turn there is nothing to interrupt yet: its answer to turn/start does it then.
  function interrupt(t: Turn): void {
    t.cancelled = true;
    if (threadId !== undefined && t.id !== undefined) wire.request("turn/interrupt", { threadId, turnId: t.id }).catch(() => undefined);
  }

  const update = (change: Fields) => onNotification?.("session/update", { sessionId: threadId, update: change });

  wire.onNotification((method, raw) => {
    const params = fields(raw);
    // A subagent's thread is another one; only its asks concern the person.
    if (!turn || params.threadId !== threadId) return;
    if (method === "error") {
      // Codex goes on by itself while willRetry; a failure that ends the turn comes with turn/completed.
      if (params.willRetry === true) {
        const why = codexFailure(fields(params.error).codexErrorInfo);
        trouble = why === "unknown" ? "offline" : why;
        retrying ??= setTimeout(() => {
          if (turn) interrupt(turn);
          settle((t) => t.reject(new AgentFailure(trouble)));
        }, opts.retryMs ?? RETRY_MS);
      }
      return;
    }
    if (method === "turn/completed") {
      const done = fields(params.turn);
      if (turn.id !== undefined && done.id !== turn.id) return;
      const failure = codexFailure(fields(done.error).codexErrorInfo);
      settle((t) => {
        if (done.status === "completed") t.resolve({ stopReason: "end_turn" });
        else if (done.status === "interrupted") t.resolve({ stopReason: "cancelled" });
        else t.reject(new AgentFailure(failure));
      });
      return;
    }
    if (!method.startsWith("item/")) return;
    clearTimeout(retrying);
    retrying = undefined;
    if (method === "item/agentMessage/delta") {
      update({ sessionUpdate: "agent_message_chunk", messageId: params.itemId, content: { type: "text", text: text(params.delta) } });
      return;
    }
    if (method !== "item/started" && method !== "item/completed") return;
    const item = fields(params.item);
    const call = toolCall(item, req.cwd);
    if (!call || typeof item.id !== "string") return;
    calls.set(item.id, call);
    if (item.type === "fileChange") edits.set(item.id, editedFiles(item.changes));
    if (method === "item/started") update({ sessionUpdate: "tool_call", ...call, status: "in_progress" });
    else update({ sessionUpdate: "tool_call_update", ...call, status: item.status === undefined || item.status === "completed" ? "completed" : "failed" });
  });

  // Asks the person through the connector, which refuses every ask of a read-only task by itself.
  async function ask(toolCall: Fields): Promise<"allow" | "deny" | "cancel"> {
    const answer = fields(fields(await onRequest?.("session/request_permission", { sessionId: threadId, toolCall, options: OPTIONS })).outcome);
    if (answer.outcome !== "selected") return "cancel";
    return answer.optionId === "allow" ? "allow" : "deny";
  }
  const DECISIONS = { allow: "accept", deny: "decline", cancel: "cancel" } as const;

  wire.onRequest(async (method, raw) => {
    const params = fields(raw);
    const toolCallId = params.itemId;
    const known = calls.get(text(toolCallId));
    // The reason is Codex's, or the model's own words for running a command outside the sandbox: nothing in the ask
    // tells the two apart, so it is quoted, with what allowing it may mean.
    const reason = text(params.reason).slice(0, REASON_LIMIT);
    const why = reason === "" ? "" : `\n(Codex says: "${reason}". This may run outside its sandbox.)`;
    const folder = text(params.cwd);
    const where = folder === "" || folder === req.cwd ? "" : `\n(in ${folder})`;
    if (method === "item/commandExecution/requestApproval") {
      const host = text(fields(params.networkApprovalContext).host);
      const command = text(params.command) || (host === "" ? text(known?.title) : "");
      const what = `${command}${host === "" ? "" : `${command === "" ? "" : "\n"}Network access to ${host}`}`;
      if (what === "") return { decision: "decline" };
      return { decision: DECISIONS[await ask({ toolCallId, kind: "execute", title: known?.title ?? what, rawInput: { command: `${what}${where}${why}` } })] };
    }
    if (method === "item/fileChange/requestApproval") {
      const files = edits.get(text(toolCallId)) ?? [];
      // An edit whose files are not known is never put to the person as if they were.
      if (files.length === 0) return { decision: "decline" };
      const root = text(params.grantRoot);
      const more = [...(root === "" ? [] : [`Write anywhere under ${root}`]), ...(reason === "" ? [] : [`Codex says: "${reason}"`])];
      return { decision: DECISIONS[await ask(editCall(toolCallId, files, req.cwd, more))] };
    }
    if (method === "mcpServer/elicitation/request") {
      const meta = fields(params._meta);
      // Only the approval of a tool call. A server's own question or link is not one, and is declined.
      if (meta.codex_approval_kind !== "mcp_tool_call") return { action: "decline", content: null, _meta: null };
      const title = `${serverName(text(params.serverName))}: ${text(meta.tool_name)}`;
      // The ask names no item, so it is matched to the call of that tool that is under way.
      const under = [...calls.values()].filter((c) => c.title === title).at(-1);
      const answer = await ask({ toolCallId: under?.toolCallId ?? `${text(params.turnId)}:${title}`, kind: "other", title, rawInput: meta.tool_params });
      return { action: { allow: "accept", deny: "decline", cancel: "cancel" }[answer], content: answer === "allow" ? {} : null, _meta: null };
    }
    // Wider permissions for the rest of a turn: none are given, so each command goes on being asked.
    if (method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
    throw new WireError(-32601, "Method not found");
  });

  function options(): Fields[] {
    const current = models.find((m) => m.id === model);
    const offered = models.some((m) => m.id === model) || model === "" ? models : [{ id: model, name: model }, ...models];
    const select = { type: "select" };
    return [
      { ...select, id: "model", category: "model", currentValue: model, options: offered.map((m) => ({ value: m.id, name: m.name })) },
      ...(current === undefined || current.efforts.length === 0 ? [] : [{
        ...select, id: "effort", category: "thought_level", currentValue: effort ?? current.effort,
        options: current.efforts.map((e) => ({ value: e, name: e === "xhigh" ? "Extra high" : e.charAt(0).toUpperCase() + e.slice(1) })),
      }]),
    ];
  }

  async function open(params: Fields): Promise<unknown> {
    const account = fields(await wire.request("account/read", {}));
    // An API key or another provider needs no account, and Codex says so.
    if (account.requiresOpenaiAuth === true && !account.account) throw new WireError(SIGNED_OUT, "Not signed in");
    const servers = Object.fromEntries(list(params.mcpServers).map((s) => [text(s.name) === "lobby" ? `${TASK_SERVER}${randomUUID().slice(0, 8)}` : text(s.name), { url: s.url, default_tools_approval_mode: "prompt" }]));
    // A read-only task runs its commands in Codex's read-only sandbox with nobody asked: no file changes and no network.
    // An acting one asks for each command and edit ("untrusted"). It starts read-only too, and each turn opens its
    // work folder: a thread started writable may be saved as a trusted project in the person's config.toml.
    const approvalPolicy = readOnly ? "never" : "untrusted";
    const start = (lobby: Fields) => wire.request("thread/start", {
      cwd: params.cwd, ephemeral: true, sandbox: "read-only", approvalPolicy, approvalsReviewer: "user",
      config: { mcp_servers: { lobby: { ...lobby, enabled: false }, ...servers } },
    });
    const started = fields(await start(PERSONS_SERVER[0]!).catch((e) => {
      if (e instanceof WireError) return start(PERSONS_SERVER[1]!);
      throw e;
    }));
    const thread = fields(started.thread).id;
    // Rules an organization manages can override what was asked for. A task never runs under others than these.
    if (typeof thread !== "string" || fields(started.sandbox).type !== "readOnly" || started.approvalPolicy !== approvalPolicy || started.approvalsReviewer !== "user") {
      throw new WireError(-32603, "Codex did not take the task's rules");
    }
    threadId = thread;
    model = text(started.model);
    effort = text(started.reasoningEffort) || undefined;
    models = list(fields(await wire.request("model/list", {}).catch(() => ({}))).data)
      .filter((m) => typeof m.model === "string" && m.hidden !== true)
      .map((m) => ({
        id: m.model as string, name: text(m.displayName) || (m.model as string),
        efforts: list(m.supportedReasoningEfforts).map((e) => text(e.reasoningEffort)).filter((e) => e !== ""),
        ...(typeof m.defaultReasoningEffort === "string" ? { effort: m.defaultReasoningEffort } : {}),
      }));
    return { sessionId: thread, configOptions: options() };
  }

  function prompt(params: Fields): Promise<unknown> {
    const input = list(params.prompt).map((p) => ({ type: "text", text: text(p.text), text_elements: [] }));
    const writableRoots = (req.extraFolders ?? []).filter((f) => f.write).map((f) => f.path);
    const sandboxPolicy = readOnly ? { type: "readOnly", networkAccess: false }
      : { type: "workspaceWrite", writableRoots, networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
    return new Promise((resolve, reject) => {
      const mine: Turn = { resolve, reject };
      turn = mine;
      wire.request("turn/start", { threadId, input, sandboxPolicy, ...(model === "" ? {} : { model }), ...(effort === undefined ? {} : { effort }) }).then(
        (answer) => {
          const id = fields(fields(answer).turn).id;
          if (typeof id === "string") mine.id = id;
          if (mine.cancelled) interrupt(mine);
        },
        (e: Error) => {
          if (turn === mine) settle(() => undefined);
          reject(e);
        },
      );
    });
  }

  return {
    async request(method, raw) {
      const params = fields(raw);
      switch (method) {
        case "initialize": {
          await wire.request("initialize", { clientInfo: { name: "lobby", title: "Lobby", version: "1" }, capabilities: null });
          wire.notify("initialized", {});
          return {};
        }
        case "session/new": return open(params);
        case "session/set_config_option":
          if (params.configId === "model") {
            model = text(params.value);
            effort = models.find((m) => m.id === model)?.effort;
          } else {
            effort = text(params.value);
          }
          return { configOptions: options() };
        case "session/prompt": return prompt(params);
        default: throw new WireError(-32601, "Method not found");
      }
    },
    notify(method) {
      if (method === "session/cancel" && turn) interrupt(turn);
    },
    onRequest(handler) {
      onRequest = handler;
    },
    onNotification(handler) {
      onNotification = handler;
    },
    close() {
      wire.close();
    },
  };
}
