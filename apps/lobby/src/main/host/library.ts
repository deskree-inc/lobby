// The library behind window.lobby in a microapp's frame. Every call is a microapp caller's, and the sessions
// permission is checked on every call and every push. State needs no permission: each call reads and writes
// only the caller's own. An agent task is started and cancelled as the caller, and its events go to its frames only.
// A direct command is run as the caller. A tool is registered by name only, from the caller's own widget, open full
// page or background page, and a call to another microapp's tool is the registry's to allow.
import { clipboard, type WebFrameMain } from "electron";
import {
  LOBBY_AGENT_CANCEL, LOBBY_AGENT_EVENT, LOBBY_AGENT_RUN, LOBBY_COMMANDS_RUN, LOBBY_COPY_RESUME, LOBBY_OPEN_SETTINGS, LOBBY_SESSIONS_CHANGED, LOBBY_SESSIONS_READ,
  LOBBY_STATE_GET, LOBBY_STATE_KEYS, LOBBY_STATE_REMOVE, LOBBY_STATE_SET, LOBBY_TOOL_CALL, LOBBY_TOOL_REGISTER, LOBBY_TOOL_REPLY, LOBBY_TOOL_UNREGISTER,
} from "../../shared/ipc";
import type { JsonValue, MicroappTaskEvent, SessionsFeed } from "../../shared/library";
import type { SessionRecord } from "../../shared/types";
import type { MicroappTasks } from "../microapps/agent";
import type { Grants } from "../microapps/grants";
import type { MicroappState, StateResult } from "../microapps/state";
import type { ToolRegistry } from "../microapps/tools";
import type { SessionsService, SessionsState } from "../sessions";
import { handleFor, handleFrameFor, type CallerCheck } from "./callers";
import type { FrameIdentity } from "./frames";
import type { DirectCommands } from "./run-command";

// The resume command's one argument is a plain id, so pasting it into a terminal runs nothing else.
const PLAIN_ID = /^[A-Za-z0-9_-]{1,64}$/;

const BAD_KEY = "The key is not valid.";
const NOT_JSON = "The value is not JSON.";
const NOT_SERVING = "Only the microapp's own widget or page can serve a tool.";
const BAD_NAME = "The tool's name is not valid.";

// JSON: null, a boolean, a finite number, a string, an array of JSON, or a plain object of JSON with no cycle.
// The same rule is written out again in the preload, which may require nothing but electron.
function isJson(value: unknown, path: Set<object> = new Set()): value is JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || path.has(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return false;
  path.add(value);
  const ok = Object.values(value).every((v) => isJson(v, path));
  path.delete(value);
  return ok;
}

const NOT_GRANTED = (): SessionsFeed => ({ granted: false, records: [], harnesses: [] });

// Built field by field: nothing else from the state is copied, and a harness's reason never leaves here.
function feedOf(state: SessionsState): SessionsFeed {
  return {
    granted: true,
    records: state.records.map((r) => {
      const record: SessionRecord = {
        key: r.key, harness: r.harness, sessionId: r.sessionId, cwd: r.cwd, origin: r.origin, status: r.status,
        lastEventAt: r.lastEventAt,
      };
      if (r.title !== undefined) record.title = r.title;
      if (r.waitingTool !== undefined) record.waitingTool = r.waitingTool;
      return record;
    }),
    harnesses: state.harnesses.map((h) => ({ id: h.id, state: h.hooks })),
  };
}

export function startLibrary(deps: {
  check: CallerCheck;
  grants: Grants;
  sessions: SessionsService;
  identity: Pick<FrameIdentity, "microappOf">;
  widgets(): WebFrameMain[];                               // the board's direct children and the open full pages' main frames
  openSettings(): void;
  state: MicroappState;
  agent?: MicroappTasks;
  commands?: DirectCommands;
  tools?: {
    registry: ToolRegistry;
    servesTools(frame: WebFrameMain, id: string): boolean;  // this microapp's widget, open full page or background page, by node and token
    registered(frame: WebFrameMain, id: string): void;      // a name from that frame was accepted
    reply(from: WebFrameMain, requestId: string, outcome: { ok: true; value: unknown } | { ok: false }): void;
  };
}): () => void {
  const { check, grants, sessions, identity } = deps;

  const feedFor = async (id: string): Promise<SessionsFeed> =>
    grants.has(id, "sessions") ? feedOf(await sessions.state()) : NOT_GRANTED();

  handleFor("microapp", LOBBY_SESSIONS_READ, check, (caller) => feedFor(caller.id));

  handleFor("microapp", LOBBY_COPY_RESUME, check, async (caller, key) => {
    if (typeof key !== "string" || !grants.has(caller.id, "sessions")) return false;
    const record = (await sessions.state()).records.find((r) => r.key === key);
    if (record === undefined || record.harness !== "claude-code" || !PLAIN_ID.test(record.sessionId)) return false;
    // Asked again after the wait, so a grant switched off meanwhile writes nothing.
    if (!grants.has(caller.id, "sessions")) return false;
    clipboard.writeText(`claude --resume ${record.sessionId}`);
    return true;
  });

  // Opens the settings view and does nothing else: no grant changes and nothing comes back.
  handleFor("microapp", LOBBY_OPEN_SETTINGS, check, () => {
    deps.openSettings();
  });

  // Each state call is the caller's own: nothing in the arguments names whose state it is. The store's result
  // goes back as it is, so the preload rejects with exactly its reason.
  const keyed = <T>(key: unknown, work: (key: string) => Promise<StateResult<T>>): Promise<StateResult<T>> =>
    typeof key === "string" ? work(key) : Promise.resolve({ ok: false, reason: BAD_KEY });
  handleFor("microapp", LOBBY_STATE_GET, check, (caller, key) => keyed(key, (k) => deps.state.get(caller.id, k)));
  handleFor("microapp", LOBBY_STATE_SET, check, (caller, key, value) => keyed(key, (k) =>
    isJson(value) ? deps.state.set(caller.id, k, value) : Promise.resolve({ ok: false, reason: NOT_JSON })));
  handleFor("microapp", LOBBY_STATE_REMOVE, check, (caller, key) => keyed(key, (k) => deps.state.remove(caller.id, k)));
  handleFor("microapp", LOBBY_STATE_KEYS, check, (caller) => deps.state.keys(caller.id));

  if (deps.agent) {
    const agent = deps.agent;
    // A task's events go to each frame of the microapp that started it, checked again just before each send.
    const sendEvent = (id: string, taskId: string, event: MicroappTaskEvent): void => {
      for (const frame of deps.widgets()) {
        try {
          if (identity.microappOf(frame) === id) frame.send(LOBBY_AGENT_EVENT, { taskId, event });
        } catch {
          // A frame that went away never stops the send to the others.
        }
      }
    };
    // The task's id is known only once start resolves, so the events that come first wait for it. The request
    // is checked by start, and nothing in it names who the caller is.
    handleFor("microapp", LOBBY_AGENT_RUN, check, async (caller, req) => {
      let taskId: string | undefined;
      const early: MicroappTaskEvent[] = [];
      const result = await agent.start(caller.id, req as Parameters<MicroappTasks["start"]>[1], (event) => {
        if (taskId === undefined) early.push(event);
        else sendEvent(caller.id, taskId, event);
      });
      if (result.ok) {
        taskId = result.taskId;
        for (const event of early) sendEvent(caller.id, taskId, event);
      }
      return result;
    });
    handleFor("microapp", LOBBY_AGENT_CANCEL, check, async (caller, taskId) => {
      if (typeof taskId === "string") await agent.cancel(caller.id, taskId);
    });
  }

  if (deps.commands) {
    const commands = deps.commands;
    // run checks the arguments, and nothing in them names who the caller is.
    handleFor("microapp", LOBBY_COMMANDS_RUN, check, (caller, argv, opts) =>
      commands.run(caller.id, argv as string[], opts as { timeoutMs?: number } | undefined));
  }

  if (deps.tools) {
    const tools = deps.tools;
    // Only the name crosses: the definition listed is always the manifest's. A tool is served only from the
    // microapp's widget frame, its open full page's main frame or its background page's main frame, never from a
    // frame nested in any of them.
    handleFrameFor("microapp", LOBBY_TOOL_REGISTER, check, (caller, frame, name) => {
      if (!tools.servesTools(frame, caller.id)) return { ok: false, reason: NOT_SERVING };
      if (typeof name !== "string") return { ok: false, reason: BAD_NAME };
      const result = tools.registry.register(caller.id, name);
      if (!result.ok) return result;
      tools.registered(frame, caller.id);
      return { ok: true };
    });
    handleFrameFor("microapp", LOBBY_TOOL_UNREGISTER, check, (caller, frame, name) => {
      if (tools.servesTools(frame, caller.id) && typeof name === "string") tools.registry.unregister(caller.id, name);
    });
    // The caller is always the sending frame's microapp; the registry checks the tool and the caller's use of it.
    handleFor("microapp", LOBBY_TOOL_CALL, check, (caller, microapp, tool, input) =>
      typeof microapp === "string" && typeof tool === "string"
        ? tools.registry.call({ kind: "microapp", id: caller.id }, microapp, tool, input)
        : { ok: false, reason: BAD_NAME });
    // The runner settles a call only from the frame it sent the call to. Anything but a plain success is a failure.
    handleFrameFor("microapp", LOBBY_TOOL_REPLY, check, (_caller, frame, requestId, outcome) => {
      if (typeof requestId !== "string") return;
      const ok = typeof outcome === "object" && outcome !== null && (outcome as { ok?: unknown }).ok === true;
      tools.reply(frame, requestId, ok ? { ok: true, value: (outcome as { value?: unknown }).value } : { ok: false });
    });
  }

  // Pushed on each change, one push at a time, to each widget frame that is a known microapp.
  let queue: Promise<void> = Promise.resolve();
  const push = async (): Promise<void> => {
    for (const frame of deps.widgets()) {
      const id = identity.microappOf(frame);
      if (id === undefined) continue;
      try {
        const feed = await feedFor(id);
        if (identity.microappOf(frame) === id) frame.send(LOBBY_SESSIONS_CHANGED, feed);
      } catch {
        // A frame that went away, or a state that failed, never stops the push to the others.
      }
    }
  };
  const schedule = () => {
    queue = queue.then(push, push);
  };
  const stopSessions = sessions.onChange(schedule);
  // A grant switched in settings reaches the widget at once, not at the next session change.
  const stopGrants = grants.onChange(schedule);
  return () => {
    stopSessions();
    stopGrants();
  };
}
