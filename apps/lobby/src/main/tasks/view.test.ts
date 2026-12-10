import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent, WebFrameMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorSession, HarnessConnector, PermissionAsk } from "../connectors/types";
import { GlanceStore } from "../glance/store";
import { PermissionBroker } from "../permissions/broker";
import { createTaskService } from "./service";

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
const handlers = new Map<string, Handler>();

// A stand-in for the view's contents: its main frame commits lobby-app://tasks/ when it is loaded.
class FakeContents extends EventEmitter {
  destroyed = false;
  mainFrame = { frameTreeNodeId: 9, frameToken: "token-1", url: "", send: vi.fn() };
  setWindowOpenHandler = vi.fn();
  loadURL = vi.fn(async (url: string) => {
    this.mainFrame.url = url;
    this.emit("did-frame-navigate", {}, url, 200, "OK", true, 1, 1);
  });
  isDestroyed = () => this.destroyed;
  focus = vi.fn();
  close = vi.fn(() => {
    this.destroyed = true;
    this.emit("destroyed");
  });
}

const views: { options: unknown; webContents: FakeContents; setBounds: ReturnType<typeof vi.fn> }[] = [];

vi.mock("electron", () => ({
  ipcMain: {
    // Like Electron's, a second registration of the same channel throws.
    handle: vi.fn((channel: string, fn: Handler) => {
      if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
      handlers.set(channel, fn);
    }),
    removeHandler: vi.fn((channel: string) => {
      handlers.delete(channel);
    }),
    on: vi.fn(),
  },
  WebContentsView: vi.fn(function (this: Record<string, unknown>, options: unknown) {
    this.webContents = new FakeContents();
    this.setBounds = vi.fn();
    views.push(this as unknown as (typeof views)[number]);
    (this as { options: unknown }).options = options;
  }),
}));

const electron = await import("electron");
const { createTasksView, permissionFeed } = await import("./view");

class FakeWindow extends EventEmitter {
  destroyed = false;
  contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
  isDestroyed = () => this.destroyed;
  getContentSize = () => [900, 670];
}

const CHOSEN = "/made-up/chosen";

function standIns() {
  let opened = 0;
  const unsubscribeEvents = vi.fn();
  const tasks = {
    openSession: vi.fn(async () => `session-${++opened}`),
    prompt: vi.fn(async () => "task-1"),
    onTaskEvent: vi.fn((_cb: unknown) => unsubscribeEvents),
    cancelTask: vi.fn(async () => {}),
    closeSession: vi.fn(async (_session: string) => {}),
    answerPermission: vi.fn(),
  };
  const unsubscribeAsks = vi.fn();
  const feed = { current: vi.fn((): PermissionAsk[] => []), onChange: vi.fn((_cb: unknown) => unsubscribeAsks) };
  const chooseFolder = vi.fn(async (): Promise<string | null> => CHOSEN);
  return { tasks, unsubscribeEvents, feed, unsubscribeAsks, chooseFolder };
}

function make(over: { feed?: Parameters<typeof createTasksView>[0]["feed"]; quiet?: boolean } = {}) {
  const window = new FakeWindow();
  const s = standIns();
  const host = createTasksView({
    window: window as unknown as BrowserWindow,
    tasks: s.tasks,
    feed: over.feed ?? s.feed,
    chooseFolder: s.chooseFolder,
    chrome: () => ({ barHeight: 52 }),
    ...(over.quiet === undefined ? {} : { quiet: over.quiet }),
  });
  return { window, host, ...s };
}

const call = (channel: string, senderFrame: unknown, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!({ senderFrame } as IpcMainInvokeEvent, ...args));

// Stand-in frames of other callers, told apart by their place and token.
const boardFrame = { frameTreeNodeId: 1, frameToken: "board", url: "lobby-app://board/" } as unknown as WebFrameMain;
const widgetFrame = { frameTreeNodeId: 2, frameToken: "widget", url: "lobby-app://m-glance/widget.html" } as unknown as WebFrameMain;
const strayFrame = { frameTreeNodeId: 3, frameToken: "stray", url: "about:blank" } as unknown as WebFrameMain;

// Every call the preload makes, with arguments of the right types.
const CALLS: [string, unknown[]][] = [
  ["session:open", ["claude-code", { cwd: CHOSEN, mode: "read-only" }]],
  ["task:start", ["session-1", "Made-up prompt"]],
  ["task:cancel", ["task-1"]],
  ["session:close", ["session-1"]],
  ["permission:answer", ["ask-1", true]],
  ["permission:pending", []],
  ["tasks:choose-folder", []],
  ["tasks:close", []],
];

// The view's main frame, once open; a folder chosen through it, so openSession has one to accept.
async function opened(host: ReturnType<typeof make>["host"]) {
  host.open();
  const main = views.at(-1)!.webContents.mainFrame;
  await call("tasks:choose-folder", main);
  return main;
}

beforeEach(() => {
  handlers.clear();
  views.length = 0;
  vi.mocked(electron.ipcMain.on).mockClear();
});

describe("task view", () => {
  it("in quiet mode the view is never focused, opened or brought back; out of it, it is each time", () => {
    for (const quiet of [true, false]) {
      views.length = 0;
      handlers.clear();
      const { host } = make({ quiet });
      host.open();
      host.open();
      expect(views[0]!.webContents.focus).toHaveBeenCalledTimes(quiet ? 0 : 2);
      host.close();
    }
  });

  it("every tasks channel is registered for the tasks caller only", async () => {
    const { host } = make();
    host.open();
    const channels = [...handlers.keys()].sort();
    expect(channels).toEqual(CALLS.map(([c]) => c).sort());

    // Every channel the preload invokes is registered here, and none other.
    const preload = readFileSync(join(__dirname, "../../preload/tasks.ts"), "utf8");
    const invoked = [...preload.matchAll(/ipcRenderer\.invoke\("([^"]+)"/g)].map((m) => m[1]);
    expect([...new Set(invoked)].sort()).toEqual(channels);
    // The pushes are sent, never registered.
    expect(channels).not.toContain("task:event");
    expect(channels).not.toContain("permission:request");
    expect(electron.ipcMain.on).not.toHaveBeenCalled();

    // The view's own frame is a tasks caller; its call runs.
    const main = views[0]!.webContents.mainFrame;
    expect(host.isTasks(main as unknown as WebFrameMain)).toBe(true);
    await expect(call("permission:pending", main)).resolves.toEqual([]);
  });

  it("a call from the board's frame or a microapp's frame to openSession, prompt, cancelTask, closeSession, answerPermission, the pending asks, chooseFolder or close is refused and no service is asked", async () => {
    const { host, tasks, feed, chooseFolder } = make();
    await opened(host);
    chooseFolder.mockClear();
    for (const [channel, args] of CALLS) {
      for (const frame of [boardFrame, widgetFrame, strayFrame, null]) {
        await expect(call(channel, frame, ...args), channel).rejects.toThrow("This call is not allowed from this page.");
      }
    }
    for (const fn of [...Object.values(tasks).filter((f) => f !== tasks.onTaskEvent), feed.current, chooseFolder]) {
      expect(fn).not.toHaveBeenCalled();
    }
    await new Promise((r) => setImmediate(r));
    expect(host.isOpen()).toBe(true);
  });

  it("a frame at the recorded place with another token is refused", async () => {
    const { host, tasks } = make();
    await opened(host);
    const other = { frameTreeNodeId: 9, frameToken: "token-2", url: "lobby-app://tasks/" };
    await expect(call("session:open", other, "claude-code", { cwd: CHOSEN, mode: "read-only" })).rejects.toThrow();
    // A frame elsewhere is refused too, though its url reads lobby-app://tasks/.
    const elsewhere = { frameTreeNodeId: 10, frameToken: "token-1", url: "lobby-app://tasks/" };
    await expect(call("session:open", elsewhere, "claude-code", { cwd: CHOSEN, mode: "read-only" })).rejects.toThrow();
    expect(tasks.openSession).not.toHaveBeenCalled();
  });

  it("after close the recorded frame is refused", async () => {
    const { host, tasks, window } = make();
    const main = await opened(host);
    const view = views[0]!;
    host.close();
    expect(host.isOpen()).toBe(false);
    expect(view.webContents.close).toHaveBeenCalled();
    expect(window.contentView.removeChildView).toHaveBeenCalledWith(view);
    expect(host.isTasks(main as unknown as WebFrameMain)).toBe(false);
    await expect(call("session:open", main, "claude-code", { cwd: CHOSEN, mode: "read-only" })).rejects.toThrow();
    await expect(call("permission:answer", main, "ask-1", true)).rejects.toThrow();
    expect(tasks.openSession).not.toHaveBeenCalled();
    expect(tasks.answerPermission).not.toHaveBeenCalled();
  });

  it("openSession with a folder the dialog did not give is refused", async () => {
    const { host, tasks, chooseFolder } = make();
    host.open();
    const main = views[0]!.webContents.mainFrame;
    // No folder chosen yet.
    await expect(call("session:open", main, "claude-code", { cwd: CHOSEN, mode: "read-only" })).rejects.toThrow();
    // A cancelled dialog gives nothing.
    chooseFolder.mockResolvedValueOnce(null);
    await expect(call("tasks:choose-folder", main)).resolves.toBeNull();
    await expect(call("session:open", main, "claude-code", { cwd: CHOSEN, mode: "read-only" })).rejects.toThrow();
    await expect(call("tasks:choose-folder", main)).resolves.toBe(CHOSEN);
    for (const cwd of ["/made-up/other", `${CHOSEN}/`, "/made-up", undefined]) {
      await expect(call("session:open", main, "claude-code", { cwd, mode: "read-only" }), String(cwd)).rejects.toThrow();
    }
    expect(tasks.openSession).not.toHaveBeenCalled();
    // A folder given to a view that has since closed is not given to the next.
    host.close();
    host.open();
    const next = views[1]!.webContents.mainFrame;
    await expect(call("session:open", next, "claude-code", { cwd: CHOSEN, mode: "read-only" })).rejects.toThrow();
    expect(tasks.openSession).not.toHaveBeenCalled();
  });

  it("openSession passes the service only cwd and mode", async () => {
    const { host, tasks } = make();
    const main = await opened(host);
    const req = { cwd: CHOSEN, mode: "acting", title: "Made-up title", lobbyTools: { url: "http://127.0.0.1:1/x" }, extraFolders: [] };
    await expect(call("session:open", main, "cursor", req, { startedBy: "Made-up microapp" })).resolves.toBe("session-1");
    expect(tasks.openSession).toHaveBeenCalledExactlyOnceWith("cursor", { cwd: CHOSEN, mode: "acting" });
  });

  it("a wrong argument type is refused before any service is asked", async () => {
    const { host, tasks } = make();
    const main = await opened(host);
    const wrong: [string, unknown[]][] = [
      ["session:open", ["codex", { cwd: CHOSEN, mode: "read-only" }]],
      ["session:open", ["claude-code", { cwd: CHOSEN, mode: "auto" }]],
      ["session:open", ["claude-code", null]],
      ["session:open", ["claude-code", CHOSEN]],
      ["task:start", ["session-1", 7]],
      ["task:start", [{}, "Made-up prompt"]],
      ["task:cancel", [1]],
      ["session:close", [null]],
      ["permission:answer", ["ask-1", "yes"]],
      ["permission:answer", [1, true]],
    ];
    for (const [channel, args] of wrong) await expect(call(channel, main, ...args), `${channel} ${JSON.stringify(args)}`).rejects.toThrow();
    for (const fn of Object.values(tasks).filter((f) => f !== tasks.onTaskEvent)) expect(fn).not.toHaveBeenCalled();
  });

  it("a service's error reaches the page as a short message, with no path", async () => {
    const { host, tasks } = make();
    const main = await opened(host);
    tasks.openSession.mockRejectedValueOnce(new Error("spawn /made-up/bin/agent ENOENT"));
    await expect(call("session:open", main, "cursor", { cwd: CHOSEN, mode: "read-only" })).rejects.toThrow(/^The session could not be opened\.$/);
    tasks.prompt.mockRejectedValueOnce(new Error("No open session with that id at /made-up/place"));
    await expect(call("task:start", main, "session-9", "Made-up prompt")).rejects.toThrow(/^The prompt could not be sent\.$/);
  });

  it("the pending asks carry a microapp ask with its startedBy", async () => {
    // The real service over a stand-in connector whose every turn asks once, on the one broker both services share.
    const stub: HarnessConnector = {
      id: "claude-code",
      available: async () => ({ installed: true }),
      openSession() {
        const session: ConnectorSession = {
          id: `stub-${Math.random()}`,
          prompt(_text, handlers) {
            const id = `${session.id}-turn`;
            void handlers.onPermission({ id: `${id}-ask`, taskId: id, toolName: "Write", summary: "hello.txt" });
            return { id, cancel: async () => {}, done: new Promise(() => {}) };
          },
          close: async () => {},
        };
        return session;
      },
    };
    const broker = new PermissionBroker();
    const store = new GlanceStore({ now: () => Date.now(), onChange: () => {} });
    const microapps = createTaskService({ connectors: [stub], broker, store, now: () => Date.now() });
    const panel = createTaskService({ connectors: [stub], broker, store, now: () => Date.now() });
    const feed = permissionFeed(microapps);
    const window = new FakeWindow();
    const host = createTasksView({ window: window as unknown as BrowserWindow, tasks: panel, feed,
      chooseFolder: async () => CHOSEN, chrome: () => ({ barHeight: 52 }) });
    try {
      // The microapp's ask waits before the view opens.
      const theirs = await microapps.openSession("claude-code", { cwd: CHOSEN, mode: "acting" }, { startedBy: "Made-up microapp" });
      const theirTask = await microapps.prompt(theirs, "Made-up prompt");
      const main = await opened(host);
      expect(await call("permission:pending", main)).toEqual([
        { id: `${theirTask}-ask`, taskId: theirTask, toolName: "Write", summary: "hello.txt", startedBy: "Made-up microapp" },
      ]);

      // The panel's own ask joins it, with no startedBy, and both are pushed to the view's frame.
      const ours = await call("session:open", main, "claude-code", { cwd: CHOSEN, mode: "acting" }) as string;
      const ourTask = await call("task:start", main, ours, "Made-up prompt") as string;
      const pending = await call("permission:pending", main) as PermissionAsk[];
      expect(pending).toHaveLength(2);
      expect(pending.find((a) => a.taskId === theirTask)?.startedBy).toBe("Made-up microapp");
      expect(pending.find((a) => a.taskId === ourTask)).not.toHaveProperty("startedBy");
      expect(views[0]!.webContents.mainFrame.send).toHaveBeenLastCalledWith("permission:request", pending);

      // An answer from the view settles the ask on the shared broker.
      await call("permission:answer", main, `${ourTask}-ask`, false);
      expect(await call("permission:pending", main)).toEqual([pending.find((a) => a.taskId === theirTask)]);
    } finally {
      host.close();
      await panel.close();
      await microapps.close();
    }
  });

  it("closing the view closes every session it opened", async () => {
    const { host, window, tasks, unsubscribeEvents, unsubscribeAsks } = make();
    const main = await opened(host);
    await call("session:open", main, "claude-code", { cwd: CHOSEN, mode: "read-only" });
    await call("session:open", main, "cursor", { cwd: CHOSEN, mode: "acting" });
    await call("session:open", main, "claude-code", { cwd: CHOSEN, mode: "acting" });
    // One closed by the page already is not closed again.
    await call("session:close", main, "session-2");
    tasks.closeSession.mockClear();
    await call("tasks:close", main);
    await new Promise((r) => setImmediate(r));
    expect(host.isOpen()).toBe(false);
    expect(tasks.closeSession.mock.calls.map(([id]) => id).sort()).toEqual(["session-1", "session-3"]);
    expect(unsubscribeEvents).toHaveBeenCalledTimes(1);
    expect(unsubscribeAsks).toHaveBeenCalledTimes(1);

    // The window closing closes them too.
    window.destroyed = true;
    window.emit("closed");
    const second = make();
    const frame = await opened(second.host);
    await call("session:open", frame, "cursor", { cwd: CHOSEN, mode: "read-only" });
    second.window.destroyed = true;
    second.window.emit("closed");
    expect(second.tasks.closeSession).toHaveBeenCalledExactlyOnceWith("session-1");
  });

  it("task events and asks are pushed to the view's frame only while it is the recorded one", async () => {
    const { host, tasks, feed } = make();
    const main = await opened(host);
    const event = vi.mocked(tasks.onTaskEvent).mock.calls[0]![0] as (taskId: string, e: unknown) => void;
    const asks = vi.mocked(feed.onChange).mock.calls[0]![0] as (pending: PermissionAsk[]) => void;
    event("task-1", { type: "text", text: "made-up text" });
    asks([]);
    expect(main.send.mock.calls).toEqual([["task:event", "task-1", { type: "text", text: "made-up text" }], ["permission:request", []]]);
    main.frameToken = "token-2";
    event("task-1", { type: "done", outcome: "completed" });
    expect(main.send).toHaveBeenCalledTimes(2);
  });

  it("the view sits below the bar, is opened once, and comes back to the front when opened again", async () => {
    const { host, window } = make();
    expect(views).toHaveLength(0);
    host.open();
    expect(views).toHaveLength(1);
    expect(views[0]!.options).toMatchObject({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    expect((views[0]!.options as { webPreferences: { preload: string } }).webPreferences.preload).toMatch(/preload\/tasks\.js$/);
    expect(views[0]!.webContents.loadURL).toHaveBeenCalledWith("lobby-app://tasks/");
    expect(views[0]!.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 52, width: 900, height: 618 });
    window.getContentSize = () => [1000, 700];
    window.emit("resize");
    expect(views[0]!.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 52, width: 1000, height: 648 });
    host.open();
    expect(views).toHaveLength(1);
    expect(window.contentView.addChildView).toHaveBeenCalledTimes(2);
    expect(window.contentView.addChildView).toHaveBeenLastCalledWith(views[0]);
  });

  it("after the window closes, a second view registers its channels again without throwing", () => {
    const first = make();
    const channels = [...handlers.keys()];
    first.host.open();
    first.window.destroyed = true;
    first.window.emit("closed");
    expect(first.host.isOpen()).toBe(false);
    expect(handlers.size).toBe(0);
    expect(() => make()).not.toThrow();
    expect([...handlers.keys()].sort()).toEqual(channels.sort());
  });
});
