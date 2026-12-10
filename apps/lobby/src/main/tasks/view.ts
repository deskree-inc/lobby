// The task view (plan Task 13): a WebContentsView under the board's bar, with a preload of its own, served from
// lobby-app://tasks/. It exists only while open. It is the only caller of the session, task and permission channels,
// each registered for the tasks caller alone: this view's main frame, known by its place and the token of the first
// document it committed, never by the address it reports. A session it opens gets only a folder the person chose in
// the system dialog, and a mode; it ends when the view closes.
import { join } from "node:path";
import { ipcMain, WebContentsView, type BrowserWindow, type Event, type WebFrameMain } from "electron";
import {
  PERMISSION_ANSWER, PERMISSION_PENDING, PERMISSION_REQUEST, SESSION_CLOSE, SESSION_OPEN, TASK_CANCEL, TASK_EVENT, TASK_START,
  TASKS_CHOOSE_FOLDER, TASKS_CLOSE,
} from "../../shared/ipc";
import type { HarnessId } from "../../shared/types";
import type { PermissionAsk } from "../connectors/types";
import { callerCheck, handleFor } from "../host/callers";
import type { TaskService } from "./service";

export interface TasksView { open(): void; close(): void; isOpen(): boolean }
export interface TasksHost extends TasksView { isTasks(frame: WebFrameMain): boolean }

// Every pending ask, as the microapps' service reports them (each of a microapp's tasks carries its startedBy), and the
// list of now, which a view opened while an ask waits shows at once.
export interface PermissionFeed { current(): PermissionAsk[]; onChange(cb: (pending: PermissionAsk[]) => void): () => void }

type SessionMode = "read-only" | "acting";

const TASKS_URL = "lobby-app://tasks/";
const HARNESS_IDS: readonly unknown[] = ["claude-code", "cursor"] satisfies HarnessId[];
const MODES: readonly unknown[] = ["read-only", "acting"] satisfies SessionMode[];

// The feed, subscribed once when the service is made, so it holds every ask from the first.
export function permissionFeed(service: Pick<TaskService, "onPermissions">): PermissionFeed {
  let latest: PermissionAsk[] = [];
  const listeners = new Set<(pending: PermissionAsk[]) => void>();
  service.onPermissions((pending) => {
    latest = pending;
    for (const cb of [...listeners]) cb(pending);
  });
  return {
    current: () => latest,
    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

// A service's error reaches the page as this short sentence: a connector's own message may name a path.
async function quietly<T>(call: () => Promise<T>, message: string): Promise<T> {
  try {
    return await call();
  } catch {
    throw new Error(message);
  }
}

export function createTasksView(deps: {
  window: BrowserWindow;
  // The panel's own service: Claude Code and Cursor, no Lobby tools.
  tasks: Pick<TaskService, "openSession" | "prompt" | "onTaskEvent" | "cancelTask" | "closeSession" | "answerPermission">;
  feed: PermissionFeed;
  // The system's folder dialog: the absolute path the person chose, or null.
  chooseFolder(): Promise<string | null>;
  // The window's bar, as the board gets it: the view sits below it.
  chrome(): { barHeight: number };
  // The end-to-end tests' quiet mode: focusing the view would make Lobby the active app, so it is never focused.
  quiet?: boolean;
}): TasksHost {
  const { window, tasks } = deps;

  // The view while it is open, the token of its first tasks document once that has committed, the folders the dialog
  // gave it, and the sessions it opened that are still open.
  interface State { view: WebContentsView; token: string | undefined; stop(): void; folders: Set<string>; sessions: Set<string> }
  let open: State | undefined;

  function isTasks(frame: WebFrameMain): boolean {
    if (open === undefined || open.token === undefined) return false;
    try {
      const contents = open.view.webContents;
      if (contents.isDestroyed()) return false;
      return frame.frameTreeNodeId === contents.mainFrame.frameTreeNodeId && frame.frameToken === open.token;
    } catch {
      return false;
    }
  }

  // Ends every session the view opened: each child process ends and anything it had pending is denied.
  function close(): void {
    if (open === undefined) return;
    const { view, stop, sessions } = open;
    open = undefined;
    stop();
    for (const id of sessions) void tasks.closeSession(id).catch(() => undefined);
    if (!window.isDestroyed()) window.contentView.removeChildView(view);
    // Removing the view does not end its renderer; closing its contents does.
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  // Opened again while open, it comes back to the front and nothing else changes.
  function show(): void {
    if (window.isDestroyed()) return;
    if (open !== undefined) {
      window.contentView.addChildView(open.view);
      if (!deps.quiet) open.view.webContents.focus();
      return;
    }
    make();
  }

  function make(): void {
    const view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, "../preload/tasks.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const state: State = { view, token: undefined, stop: () => {}, folders: new Set(), sessions: new Set() };
    const contents = view.webContents;

    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("did-frame-navigate", (_event, url, _code, _status, isMainFrame) => {
      if (isMainFrame && state.token === undefined && url === TASKS_URL) state.token = contents.mainFrame.frameToken;
    });
    // The main frame stays on its first tasks document, and a subframe never navigates.
    const guard = (event: Event & { isMainFrame?: boolean }) => {
      if (event.isMainFrame === false || state.token !== undefined) event.preventDefault();
    };
    contents.on("will-navigate", guard);
    contents.on("will-frame-navigate", guard);
    contents.on("will-redirect", guard);
    contents.on("destroyed", () => {
      if (open === state) close();
    });

    const fit = () => {
      const [width, height] = window.getContentSize();
      const top = deps.chrome().barHeight;
      view.setBounds({ x: 0, y: top, width: width!, height: Math.max(0, height! - top) });
    };
    window.on("resize", fit);

    // Pushed to the view's own frame only. The page alone picks which asks it shows.
    const send = (channel: string, ...args: unknown[]) => {
      if (contents.isDestroyed()) return;
      const main = contents.mainFrame;
      if (isTasks(main)) main.send(channel, ...args);
    };
    const unsubscribeEvents = tasks.onTaskEvent((taskId, e) => send(TASK_EVENT, taskId, e));
    const unsubscribeAsks = deps.feed.onChange((pending) => send(PERMISSION_REQUEST, pending));
    state.stop = () => {
      unsubscribeEvents();
      unsubscribeAsks();
      window.off("resize", fit);
    };

    open = state;
    window.contentView.addChildView(view);
    fit();
    void contents.loadURL(TASKS_URL).catch(() => undefined);
    if (!deps.quiet) contents.focus();
  }

  // Only this view's frame is a caller of these channels.
  const check = callerCheck({ isBoard: () => false, microappOf: () => undefined, isSettings: () => false, isTasks,
    isTransport: () => false });
  const channels: string[] = [];
  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => {
    handleFor("tasks", channel, check, (_caller, ...args) => fn(...args));
    channels.push(channel);
  };

  // The service gets a new request holding the folder and the mode, nothing else: no title, no Lobby tools, and no
  // startedBy, so the session's asks are the person's own.
  handle(SESSION_OPEN, async (harness, req) => {
    if (!HARNESS_IDS.includes(harness)) throw new Error("Not a harness the task view offers");
    const { cwd, mode } = (typeof req === "object" && req !== null ? req : {}) as { cwd?: unknown; mode?: unknown };
    if (!MODES.includes(mode)) throw new Error("Not a mode");
    const state = open;
    if (typeof cwd !== "string" || state === undefined || !state.folders.has(cwd)) throw new Error("Choose the folder first");
    const id = await quietly(() => tasks.openSession(harness as HarnessId, { cwd, mode: mode as SessionMode }),
      "The session could not be opened.");
    // A view closed while the session opened leaves no session behind.
    if (open === state) state.sessions.add(id);
    else void tasks.closeSession(id).catch(() => undefined);
    return id;
  });
  handle(TASK_START, (session, text) => {
    if (typeof session !== "string" || typeof text !== "string") throw new Error("Not a session and a prompt");
    return quietly(() => tasks.prompt(session, text), "The prompt could not be sent.");
  });
  handle(TASK_CANCEL, async (taskId) => {
    if (typeof taskId !== "string") throw new Error("Not a task id");
    await quietly(() => tasks.cancelTask(taskId), "The task could not be cancelled.");
  });
  handle(SESSION_CLOSE, async (session) => {
    if (typeof session !== "string") throw new Error("Not a session id");
    await quietly(() => tasks.closeSession(session), "The session could not be closed.");
    open?.sessions.delete(session);
  });
  handle(PERMISSION_ANSWER, (id, allow) => {
    if (typeof id !== "string" || typeof allow !== "boolean") throw new Error("Not an ask id and an answer");
    tasks.answerPermission(id, allow);
  });
  handle(PERMISSION_PENDING, () => deps.feed.current());
  // The folder the dialog gave is the one a session may open in, until the view closes.
  handle(TASKS_CHOOSE_FOLDER, async () => {
    const state = open;
    const path = await quietly(() => deps.chooseFolder(), "The folder could not be chosen.");
    if (path === null || state === undefined || open !== state) return null;
    state.folders.add(path);
    return path;
  });
  // Closed after the reply has gone, so the call that asks for it still resolves.
  handle(TASKS_CLOSE, () => {
    setImmediate(close);
  });

  // The channels belong to this window: the next window's view registers them again.
  window.once("closed", () => {
    close();
    for (const channel of channels) ipcMain.removeHandler(channel);
  });

  return { open: show, close, isOpen: () => open !== undefined, isTasks };
}
