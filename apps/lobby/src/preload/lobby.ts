// The one preload, run in the window's page and in every frame inside it. The board's own page gets
// window.lobbyBoard and every other frame gets window.lobby. That split is a convenience: the main process
// checks the sending frame of every call. A sandboxed preload cannot import src/shared/ipc.ts, so the channel
// names are repeated here as literals. The shared/library import is type-only, so the build erases it.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { JsonValue, LobbyLibrary, MicroappTaskEvent, SessionsFeed } from "../shared/library";

const NOT_JSON = "The value is not JSON.";

// The main process's JSON rule, written out again because this preload may require nothing but electron.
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

// A state call resolves to the store's value, or rejects with exactly the store's reason.
async function stateCall<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = await ipcRenderer.invoke(channel, ...args) as { ok: true; value: T } | { ok: false; reason: string };
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

type AgentResult = { ok: true; taskId: string } | { ok: false; reason: string };
type AgentMessage = { taskId: string; event: MicroappTaskEvent };

// Each task's events go to the onEvent of the run that started it, until its done. Every frame of the microapp
// gets them, so an id not known yet is held only while a run of this frame waits for its own id.
const agentRuns = new Map<string, (e: MicroappTaskEvent) => void>();
let agentStarting = 0;
let agentEarly: AgentMessage[] = [];
let agentListening = false;

function agentDeliver({ taskId, event }: AgentMessage): void {
  const onEvent = agentRuns.get(taskId);
  if (onEvent === undefined) return;
  if (event.type === "done") agentRuns.delete(taskId);
  try {
    onEvent(event);
  } catch {
    // The page's own error never stops the events of its other tasks.
  }
}

async function agentRun(req: unknown, onEvent: (e: MicroappTaskEvent) => void): Promise<AgentResult> {
  if (!agentListening) {
    agentListening = true;
    ipcRenderer.on("lobby:agent-event", (_event: IpcRendererEvent, message: AgentMessage) => {
      if (agentRuns.has(message.taskId)) agentDeliver(message);
      else if (agentStarting > 0) agentEarly.push(message);
    });
  }
  agentStarting += 1;
  try {
    const result = await ipcRenderer.invoke("lobby:agent-run", req) as AgentResult;
    if (result.ok) {
      agentRuns.set(result.taskId, onEvent);
      const held = agentEarly.filter((m) => m.taskId === result.taskId);
      agentEarly = agentEarly.filter((m) => m.taskId !== result.taskId);
      for (const message of held) agentDeliver(message);
    }
    return result;
  } finally {
    agentStarting -= 1;
    if (agentStarting === 0) agentEarly = [];
  }
}

const onBoard = window.top === window && location.href.startsWith("lobby-app://board/");

if (onBoard) {
  contextBridge.exposeInMainWorld("lobbyBoard", {
    run: (name: unknown, input?: unknown) => ipcRenderer.invoke("board:run", name, input),
    onBoard(cb: (layout: unknown) => void): () => void {
      const listener = (_event: IpcRendererEvent, layout: unknown) => cb(layout);
      ipcRenderer.on("board:changed", listener);
      return () => {
        ipcRenderer.removeListener("board:changed", listener);
      };
    },
    microapps: () => ipcRenderer.invoke("board:microapps"),
    openSettings(): void {
      ipcRenderer.invoke("board:open-settings").catch(() => undefined);
    },
    onSurface(cb: (open: { id: string; name: string } | null) => void): () => void {
      const listener = (_event: IpcRendererEvent, open: { id: string; name: string } | null) => cb(open);
      ipcRenderer.on("board:surface", listener);
      return () => {
        ipcRenderer.removeListener("board:surface", listener);
      };
    },
    surfaceMenu(): void {
      ipcRenderer.invoke("board:surface-menu").catch(() => undefined);
    },
    usage: () => ipcRenderer.invoke("board:usage"),
  });
} else {
  contextBridge.exposeInMainWorld("lobby", {
    sessions: {
      read: () => ipcRenderer.invoke("lobby:sessions-read"),
      onChange(cb: (feed: SessionsFeed) => void): () => void {
        const listener = (_event: IpcRendererEvent, feed: SessionsFeed) => cb(feed);
        ipcRenderer.on("lobby:sessions-changed", listener);
        return () => {
          ipcRenderer.removeListener("lobby:sessions-changed", listener);
        };
      },
      copyResumeCommand: (key: unknown) => ipcRenderer.invoke("lobby:copy-resume", key),
    },
    openSettings: () => ipcRenderer.invoke("lobby:open-settings"),
    state: {
      get: (key: unknown) => stateCall<JsonValue | undefined>("lobby:state-get", key),
      set: (key: unknown, value: unknown) => isJson(value)
        ? stateCall<null>("lobby:state-set", key, value).then(() => undefined)
        : Promise.reject(new Error(NOT_JSON)),
      remove: (key: unknown) => stateCall<null>("lobby:state-remove", key).then(() => undefined),
      keys: () => stateCall<string[]>("lobby:state-keys"),
    },
    agent: {
      run: agentRun,
      cancel: (taskId: unknown) => ipcRenderer.invoke("lobby:agent-cancel", taskId).then(() => undefined),
    },
    commands: {
      run: (argv: unknown, opts?: unknown) => ipcRenderer.invoke("lobby:commands-run", argv, opts),
    },
  } satisfies LobbyLibrary);
}
