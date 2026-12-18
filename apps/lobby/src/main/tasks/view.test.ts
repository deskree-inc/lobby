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

const CHOSEN = "/made-up/work";

function standIns() {
  const tasks = { answerPermission: vi.fn() };
  const unsubscribeAsks = vi.fn();
  const feed = { current: vi.fn((): PermissionAsk[] => []), onChange: vi.fn((_cb: unknown) => unsubscribeAsks) };
  return { tasks, feed, unsubscribeAsks };
}

function make(over: { feed?: Parameters<typeof createTasksView>[0]["feed"]; quiet?: boolean } = {}) {
  const window = new FakeWindow();
  const s = standIns();
  const host = createTasksView({
    window: window as unknown as BrowserWindow,
    tasks: s.tasks,
    feed: over.feed ?? s.feed,
    chrome: () => ({ barHeight: 52 }),
    ...(over.quiet === undefined ? {} : { quiet: over.quiet }),
  });
  return { window, host, ...s };
}

const call = (channel: string, senderFrame: unknown, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!({ senderFrame } as IpcMainInvokeEvent, ...args));

// Stand-in frames of other callers, told apart by their place and token.
const boardFrame = { frameTreeNodeId: 1, frameToken: "board", url: "lobby-app://board/" } as unknown as WebFrameMain;
const widgetFrame = { frameTreeNodeId: 2, frameToken: "widget", url: "lobby-app://m-notes/widget.html" } as unknown as WebFrameMain;
const strayFrame = { frameTreeNodeId: 3, frameToken: "stray", url: "about:blank" } as unknown as WebFrameMain;

// Every call the preload makes, with arguments of the right types.
const CALLS: [string, unknown[]][] = [
  ["permission:answer", ["ask-1", true]],
  ["permission:pending", []],
  ["tasks:close", []],
];

// The view's main frame, once open.
function opened(host: ReturnType<typeof make>["host"]) {
  host.open();
  return views.at(-1)!.webContents.mainFrame;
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
    // The push is sent, never registered, and no channel starts a session.
    expect(channels).not.toContain("permission:request");
    expect(channels.filter((c) => c.startsWith("session:") || c.startsWith("task:"))).toEqual([]);
    expect(electron.ipcMain.on).not.toHaveBeenCalled();

    // The view's own frame is a tasks caller; its call runs.
    const main = views[0]!.webContents.mainFrame;
    expect(host.isTasks(main as unknown as WebFrameMain)).toBe(true);
    await expect(call("permission:pending", main)).resolves.toEqual([]);
  });

  it("a call from the board's frame or a microapp's frame to answerPermission, the pending asks or close is refused and no service is asked", async () => {
    const { host, tasks, feed } = make();
    opened(host);
    for (const [channel, args] of CALLS) {
      for (const frame of [boardFrame, widgetFrame, strayFrame, null]) {
        await expect(call(channel, frame, ...args), channel).rejects.toThrow("This call is not allowed from this page.");
      }
    }
    for (const fn of [tasks.answerPermission, feed.current]) expect(fn).not.toHaveBeenCalled();
    await new Promise((r) => setImmediate(r));
    expect(host.isOpen()).toBe(true);
  });

  it("a frame at the recorded place with another token is refused", async () => {
    const { host, tasks } = make();
    opened(host);
    const other = { frameTreeNodeId: 9, frameToken: "token-2", url: "lobby-app://tasks/" };
    await expect(call("permission:answer", other, "ask-1", true)).rejects.toThrow();
    // A frame elsewhere is refused too, though its url reads lobby-app://tasks/.
    const elsewhere = { frameTreeNodeId: 10, frameToken: "token-1", url: "lobby-app://tasks/" };
    await expect(call("permission:answer", elsewhere, "ask-1", true)).rejects.toThrow();
    expect(tasks.answerPermission).not.toHaveBeenCalled();
  });

  it("after close the recorded frame is refused", async () => {
    const { host, tasks, window } = make();
    const main = opened(host);
    const view = views[0]!;
    host.close();
    expect(host.isOpen()).toBe(false);
    expect(view.webContents.close).toHaveBeenCalled();
    expect(window.contentView.removeChildView).toHaveBeenCalledWith(view);
    expect(host.isTasks(main as unknown as WebFrameMain)).toBe(false);
    await expect(call("permission:answer", main, "ask-1", true)).rejects.toThrow();
    expect(tasks.answerPermission).not.toHaveBeenCalled();
  });

  it("a wrong argument type is refused before any service is asked", async () => {
    const { host, tasks } = make();
    const main = opened(host);
    const wrong: [string, unknown[]][] = [
      ["permission:answer", ["ask-1", "yes"]],
      ["permission:answer", [1, true]],
    ];
    for (const [channel, args] of wrong) await expect(call(channel, main, ...args), `${channel} ${JSON.stringify(args)}`).rejects.toThrow();
    expect(tasks.answerPermission).not.toHaveBeenCalled();
  });

  it("the pending asks carry a microapp ask with its startedBy", async () => {
    // The real service over a stand-in connector whose every turn asks once.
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
    const feed = permissionFeed(microapps);
    const window = new FakeWindow();
    const host = createTasksView({ window: window as unknown as BrowserWindow, tasks: microapps, feed,
      chrome: () => ({ barHeight: 52 }) });
    try {
      // The microapp's ask waits before the view opens.
      const theirs = await microapps.openSession("claude-code", { cwd: CHOSEN, mode: "acting" }, { startedBy: "Made-up microapp" });
      const theirTask = await microapps.prompt(theirs, "Made-up prompt");
      const main = opened(host);
      const pending = [{ id: `${theirTask}-ask`, taskId: theirTask, toolName: "Write", summary: "hello.txt", startedBy: "Made-up microapp" }];
      expect(await call("permission:pending", main)).toEqual(pending);

      // A second task's ask joins it, and both are pushed to the view's frame. (Another session: one session runs
      // one turn at a time, and the first is still waiting on its ask.)
      const other = await microapps.openSession("claude-code", { cwd: CHOSEN, mode: "acting" }, { startedBy: "Made-up microapp" });
      const second = await microapps.prompt(other, "Made-up prompt");
      const both = await call("permission:pending", main) as PermissionAsk[];
      expect(both.map((a) => a.taskId).sort()).toEqual([theirTask, second].sort());
      expect(views[0]!.webContents.mainFrame.send).toHaveBeenLastCalledWith("permission:request", both);

      // An answer from the view settles the ask on the broker.
      await call("permission:answer", main, `${second}-ask`, false);
      expect(await call("permission:pending", main)).toEqual(pending);
    } finally {
      host.close();
      await microapps.close();
    }
  });

  it("closing the view answers no ask and stops its pushes", async () => {
    const { host, tasks, unsubscribeAsks, window } = make();
    const main = opened(host);
    await call("tasks:close", main);
    await new Promise((r) => setImmediate(r));
    expect(host.isOpen()).toBe(false);
    expect(tasks.answerPermission).not.toHaveBeenCalled();
    expect(unsubscribeAsks).toHaveBeenCalledTimes(1);
    // (its window goes too, which takes its channels with it, so the next window's view can register them)
    window.destroyed = true;
    window.emit("closed");

    // The window closing closes it too, and answers nothing.
    const second = make();
    opened(second.host);
    second.window.destroyed = true;
    second.window.emit("closed");
    expect(second.host.isOpen()).toBe(false);
    expect(second.tasks.answerPermission).not.toHaveBeenCalled();
  });

  it("asks are pushed to the view's frame only while it is the recorded one", async () => {
    const { host, feed } = make();
    const main = opened(host);
    const asks = vi.mocked(feed.onChange).mock.calls[0]![0] as (pending: PermissionAsk[]) => void;
    asks([]);
    expect(main.send.mock.calls).toEqual([["permission:request", []]]);
    main.frameToken = "token-2";
    asks([]);
    expect(main.send).toHaveBeenCalledTimes(1);
  });

  it("the view sits below the bar, is opened once, and comes back to the front when opened again", async () => {
    const { host, window } = make();
    expect(views).toHaveLength(0);
    host.open();
    expect(views).toHaveLength(1);
    expect(views[0]!.options).toMatchObject({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    expect((views[0]!.options as { webPreferences: { preload: string } }).webPreferences.preload).toMatch(/preload[\\/]tasks\.js$/);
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
