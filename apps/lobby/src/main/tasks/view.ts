// The task view (plan Task 13): a WebContentsView under the board's bar, with a preload of its own, served from
// lobby-app://tasks/. It exists only while open. It shows the asks of the tasks microapps and drafts start, and is the
// only caller of the permission channels, each registered for the tasks caller alone: this view's main frame, known by
// its place and the token of the first document it committed, never by the address it reports. It starts no session
// of its own: the product owner took the person's own tasks out of Lobby on 2026-12-09 (ADR 0051).
import { join } from "node:path";
import { ipcMain, WebContentsView, type BrowserWindow, type Event, type WebFrameMain } from "electron";
import { PERMISSION_ANSWER, PERMISSION_PENDING, PERMISSION_REQUEST, TASKS_CLOSE } from "../../shared/ipc";
import type { PermissionAsk } from "../connectors/types";
import { callerCheck, handleFor } from "../host/callers";
import type { TaskService } from "./service";

export interface TasksView { open(): void; close(): void; isOpen(): boolean }
export interface TasksHost extends TasksView { isTasks(frame: WebFrameMain): boolean }

// Every pending ask, as the microapps' service reports them (each of a microapp's tasks carries its startedBy), and the
// list of now, which a view opened while an ask waits shows at once.
export interface PermissionFeed { current(): PermissionAsk[]; onChange(cb: (pending: PermissionAsk[]) => void): () => void }

const TASKS_URL = "lobby-app://tasks/";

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

export function createTasksView(deps: {
  window: BrowserWindow;
  // The service whose asks the feed reports: an answer goes back to it.
  tasks: Pick<TaskService, "answerPermission">;
  feed: PermissionFeed;
  // The window's bar, as the board gets it: the view sits below it.
  chrome(): { barHeight: number };
  // The end-to-end tests' quiet mode: focusing the view would make Lobby the active app, so it is never focused.
  quiet?: boolean;
}): TasksHost {
  const { window, tasks } = deps;

  // The view while it is open, and the token of its first tasks document once that has committed.
  interface State { view: WebContentsView; token: string | undefined; stop(): void }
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

  // Closing it answers nothing: an ask stays pending until it is answered or its task ends.
  function close(): void {
    if (open === undefined) return;
    const { view, stop } = open;
    open = undefined;
    stop();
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
    const state: State = { view, token: undefined, stop: () => {} };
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
    const unsubscribeAsks = deps.feed.onChange((pending) => send(PERMISSION_REQUEST, pending));
    state.stop = () => {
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

  handle(PERMISSION_ANSWER, (id, allow) => {
    if (typeof id !== "string" || typeof allow !== "boolean") throw new Error("Not an ask id and an answer");
    tasks.answerPermission(id, allow);
  });
  handle(PERMISSION_PENDING, () => deps.feed.current());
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
