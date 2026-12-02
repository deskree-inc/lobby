import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent, WebFrameMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Grants } from "../microapps/grants";
import type { MicroappRegistry } from "../microapps/registry";
import type { SessionsService } from "../sessions";

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
const handlers = new Map<string, Handler>();

// A stand-in for the view's contents: its main frame commits lobby-app://settings/ when it is loaded.
class FakeContents extends EventEmitter {
  destroyed = false;
  mainFrame = { frameTreeNodeId: 7, frameToken: "token-1", url: "", send: vi.fn() };
  setWindowOpenHandler = vi.fn();
  loadURL = vi.fn(async (url: string) => {
    this.mainFrame.url = url;
    this.emit("did-frame-navigate", {}, url, 200, "OK", true, 1, 1);
  });
  isDestroyed = () => this.destroyed;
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
const { createSettingsView } = await import("./view");

class FakeWindow extends EventEmitter {
  destroyed = false;
  contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
  isDestroyed = () => this.destroyed;
  getContentSize = () => [900, 670];
}

function standIns() {
  const sessions = {
    state: vi.fn(async () => ({ records: [], harnesses: [{ id: "claude-code", installed: true, hooks: "not-installed" }] })),
    onChange: vi.fn(() => () => {}),
    harnessPlan: vi.fn(async () => "plan"),
    harnessConnect: vi.fn(async () => ({})),
    harnessDisconnect: vi.fn(async () => ({})),
    taskModel: vi.fn(() => "sonnet"),
    setTaskModel: vi.fn(async () => {}),
  };
  const grants = { has: vi.fn(() => true), set: vi.fn(async () => {}), onChange: vi.fn(() => () => {}) };
  const registry = { list: vi.fn(() => []), get: vi.fn(() => undefined) };
  return { sessions, grants, registry };
}

function make() {
  const window = new FakeWindow();
  const s = standIns();
  const host = createSettingsView({
    window: window as unknown as BrowserWindow,
    sessions: s.sessions as unknown as SessionsService,
    registry: s.registry as unknown as MicroappRegistry,
    grants: s.grants as unknown as Grants,
    dir: "/nonexistent",
    today: () => "2026-12-01",
  });
  return { window, host, ...s };
}

const call = (channel: string, senderFrame: unknown, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!({ senderFrame } as IpcMainInvokeEvent, ...args));

// Stand-in frames of other callers, told apart by their place and token.
const boardFrame = { frameTreeNodeId: 1, frameToken: "board", url: "lobby-app://board/" } as unknown as WebFrameMain;
const widgetFrame = { frameTreeNodeId: 2, frameToken: "widget", url: "lobby-app://m-sessions-probe/widget.html" } as unknown as WebFrameMain;
const strayFrame = { frameTreeNodeId: 3, frameToken: "stray", url: "about:blank" } as unknown as WebFrameMain;

beforeEach(() => {
  handlers.clear();
  views.length = 0;
  vi.mocked(electron.ipcMain.on).mockClear();
});

describe("settings view", () => {
  it("every settings channel is registered for the settings caller only", async () => {
    const { host, sessions, grants, registry } = make();
    // Open, so a settings frame exists while the others call; opening adds its one listener, cleared here.
    host.open();
    sessions.onChange.mockClear();
    const channels = [...handlers.keys()];
    expect(channels.length).toBeGreaterThan(0);

    for (const channel of channels) {
      for (const frame of [boardFrame, widgetFrame, strayFrame, null]) {
        await expect(call(channel, frame, "claude-code", "sessions", true), channel).rejects.toThrow();
      }
    }
    const used = [sessions.state, sessions.onChange, sessions.harnessPlan, sessions.harnessConnect, sessions.harnessDisconnect,
      sessions.taskModel, sessions.setTaskModel, grants.has, grants.set, registry.list, registry.get];
    for (const fn of used) expect(fn).not.toHaveBeenCalled();

    // Every channel the preload invokes is among those registered here.
    const preload = readFileSync(join(__dirname, "../../preload/settings.ts"), "utf8");
    const invoked = [...preload.matchAll(/ipcRenderer\.invoke\("([^"]+)"/g)].map((m) => m[1]);
    expect(invoked.length).toBeGreaterThan(0);
    for (const channel of invoked) expect(channels).toContain(channel);

    // The push is sent, never registered.
    expect(electron.ipcMain.on).not.toHaveBeenCalled();
  });

  it("the settings view's recorded main frame is a settings caller and its call runs", async () => {
    const { host, sessions } = make();
    host.open();
    const main = views[0]!.webContents.mainFrame;
    expect(host.isSettings(main as unknown as WebFrameMain)).toBe(true);
    await expect(call("harness:status", main)).resolves.toEqual([{ id: "claude-code", installed: true, hooks: "not-installed" }]);
    expect(sessions.state).toHaveBeenCalled();
  });

  it("a frame at the recorded place with another token is refused", async () => {
    const { host, sessions } = make();
    host.open();
    const other = { frameTreeNodeId: 7, frameToken: "token-2", url: "lobby-app://settings/" };
    await expect(call("harness:status", other)).rejects.toThrow();
    expect(sessions.state).not.toHaveBeenCalled();
  });

  it("a frame that is not the recorded one is refused, though its url reads lobby-app://settings/", async () => {
    const { host, sessions } = make();
    host.open();
    const other = { frameTreeNodeId: 8, frameToken: "token-3", url: "lobby-app://settings/" };
    await expect(call("harness:status", other)).rejects.toThrow();
    expect(sessions.state).not.toHaveBeenCalled();
  });

  it("after close the recorded frame is refused", async () => {
    const { host, sessions, window } = make();
    host.open();
    const view = views[0]!;
    const main = view.webContents.mainFrame;
    host.close();
    expect(host.isOpen()).toBe(false);
    expect(view.webContents.close).toHaveBeenCalled();
    expect(window.contentView.removeChildView).toHaveBeenCalledWith(view);
    await expect(call("harness:status", main)).rejects.toThrow();
    expect(sessions.state).not.toHaveBeenCalled();
  });

  it("nothing is created until open", () => {
    const { host, sessions } = make();
    expect(views).toHaveLength(0);
    expect(sessions.onChange).not.toHaveBeenCalled();
    expect(host.isOpen()).toBe(false);
    host.open();
    expect(views).toHaveLength(1);
    expect(sessions.onChange).toHaveBeenCalledTimes(1);
    expect(views[0]!.options).toMatchObject({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    expect((views[0]!.options as { webPreferences: Record<string, unknown> }).webPreferences.partition).toBeUndefined();
  });

  it("after the window closes, a second createSettingsView registers its channels again without throwing", () => {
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
