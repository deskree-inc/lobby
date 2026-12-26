import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent, WebFrameMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Launcher } from "../launcher";
import type { GeneralSettings } from "../general";
import type { Drafts } from "../microapps/drafts";
import type { MicroappSettings } from "../microapps/settings";
import type { SessionsService } from "../sessions";
import type { createPrivacy } from "./privacy";
import type { SessionChannelDeps } from "./sessions";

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
  insertCSS = vi.fn(async () => "key");
  focus = vi.fn();
  close = vi.fn(() => {
    this.destroyed = true;
    this.emit("destroyed");
  });
}

const views: { options: unknown; webContents: FakeContents; setBounds: ReturnType<typeof vi.fn>; visible: boolean }[] = [];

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
    this.visible = true;
    this.setBackgroundColor = vi.fn();
    this.setVisible = vi.fn((on: boolean) => {
      this.visible = on;
    });
    views.push(this as unknown as (typeof views)[number]);
    (this as { options: unknown }).options = options;
  }),
}));

const electron = await import("electron");
const { createSettingsView } = await import("./view");

class FakeWindow extends EventEmitter {
  destroyed = false;
  webContents = { isFocused: vi.fn(() => true), focus: vi.fn() };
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
  const unsubscribeMicroapps = vi.fn();
  const microapps = {
    list: vi.fn(() => []),
    setPermission: vi.fn(async () => ({ ok: true })),
    setCap: vi.fn(async () => ({ ok: true })),
    chooseFolder: vi.fn(async () => ({ ok: true })),
    forgetAlwaysRun: vi.fn(async () => {}),
    stageFolder: vi.fn(async () => ({})),
    stageGit: vi.fn(async () => ({})),
    approve: vi.fn(async () => ({ ok: true, id: "notes" })),
    discard: vi.fn(async () => {}),
    checkForUpdate: vi.fn(async () => ({})),
    remove: vi.fn(async () => ({ ok: true })),
    onChange: vi.fn((_cb: () => void) => unsubscribeMicroapps),
  };
  const drafts = { start: vi.fn(async () => ({ ok: true, draft: "1", sessionId: "s" })), stage: vi.fn(async () => ({})) };
  const launcher = { status: vi.fn(async () => ({})), install: vi.fn(async () => ({})), remove: vi.fn(async () => ({})) };
  const chooseFolder = vi.fn(async (): Promise<string | null> => "/made-up/chosen");
  const openTasks = vi.fn();
  // The shared sessions' deps (stage 4 Task 93), every one a spy.
  const shared = {
    sessions: { of: vi.fn(() => undefined), invitation: vi.fn(() => undefined), join: vi.fn(async () => ({ ok: true })), remove: vi.fn(),
      leave: vi.fn(async () => {}) },
    settings: { relay: vi.fn(() => undefined), accessKey: vi.fn(() => undefined), relayOnly: vi.fn(() => false), ownRelay: vi.fn(() => false),
      discovery: vi.fn(() => undefined), name: vi.fn(() => ""), set: vi.fn(async () => ({ ok: true })) },
    prepare: vi.fn(async () => ({ step: "ready" })),
    digestOf: vi.fn(async () => "d".repeat(64)),
    installed: vi.fn(() => ["notes"]),
    clipboard: { writeText: vi.fn() },
    pending: vi.fn(() => undefined),
    clearPending: vi.fn(),
    connect: vi.fn(),
  };
  // The general settings (Task 111).
  const settings = { openAtLogin: false, menuBar: false, sound: true, dockBadge: true, theme: "system" } as GeneralSettings;
  const general = { get: vi.fn(() => settings), set: vi.fn(() => ({ ok: true as const, settings })) };
  // The Privacy page's calls (Task 113), every one a spy.
  const privacy = {
    clearSessions: vi.fn(async () => {}), clearOpens: vi.fn(async () => {}), backups: vi.fn(() => [{ path: "/made-up/settings.json.lobby-backup", savedAt: 0 }]),
    showBackups: vi.fn(), showFolder: vi.fn(),
  };
  // The Updates page's calls (ADR 0071), every one a spy.
  const unsubscribeUpdates = vi.fn();
  const updates = {
    state: vi.fn(() => ({ version: "0.2.0", phase: { kind: "idle" }, automatic: true })),
    check: vi.fn(() => ({ version: "0.2.0", phase: { kind: "checking" }, automatic: true })),
    install: vi.fn(() => false), setAutomatic: vi.fn(), openReleases: vi.fn(), onChange: vi.fn(() => unsubscribeUpdates),
  };
  const openAgentPage = vi.fn();
  return { openAgentPage, sessions, microapps, unsubscribeMicroapps, drafts, launcher, chooseFolder, openTasks, shared, general, privacy, updates, unsubscribeUpdates };
}

function make(quiet?: boolean) {
  const window = new FakeWindow();
  const s = standIns();
  const host = createSettingsView({
    window: window as unknown as BrowserWindow,
    sessions: s.sessions as unknown as SessionsService,
    microapps: s.microapps as unknown as MicroappSettings,
    drafts: s.drafts as unknown as Pick<Drafts, "start" | "stage">,
    launcher: s.launcher as unknown as Launcher,
    chooseFolder: s.chooseFolder, chooseArtifact: s.chooseFolder, stopArtifactLink: () => {},
    usage: () => [],
    openTasks: s.openTasks,
    openAgentPage: s.openAgentPage,
    dir: "/nonexistent",
    today: () => "2026-12-01",
    shared: { ...s.shared, allowLoopback: false } as unknown as Omit<SessionChannelDeps, "check">,
    general: s.general,
    privacy: s.privacy as unknown as ReturnType<typeof createPrivacy>,
    updates: s.updates as unknown as Parameters<typeof createSettingsView>[0]["updates"],
    ...(quiet === undefined ? {} : { quiet }),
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
    const { host, sessions, microapps, drafts, launcher, chooseFolder, openTasks, shared, general, privacy, updates } = make();
    // Open, so a settings frame exists while the others call; opening adds its listeners, cleared here.
    host.open();
    sessions.onChange.mockClear();
    microapps.onChange.mockClear();
    updates.onChange.mockClear();
    const channels = [...handlers.keys()];
    expect(channels.length).toBeGreaterThan(0);

    for (const channel of channels) {
      for (const frame of [boardFrame, widgetFrame, strayFrame, null]) {
        await expect(call(channel, frame, "claude-code", "sessions", true), channel).rejects.toThrow();
      }
    }
    const used = [sessions.state, sessions.onChange, sessions.harnessPlan, sessions.harnessConnect, sessions.harnessDisconnect,
      sessions.taskModel, sessions.setTaskModel, ...Object.values(microapps), ...Object.values(drafts), ...Object.values(launcher),
      chooseFolder, openTasks, ...Object.values(shared.sessions), ...Object.values(shared.settings), shared.prepare, shared.digestOf, shared.installed,
      shared.clipboard.writeText, shared.pending, shared.clearPending, shared.connect, ...Object.values(general), ...Object.values(privacy),
      ...Object.values(updates)];
    for (const fn of used) expect(fn).not.toHaveBeenCalled();

    // Every channel the preload invokes is among those registered here, and the new ones are all there.
    const preload = readFileSync(join(__dirname, "../../preload/settings.ts"), "utf8");
    const invoked = [...preload.matchAll(/ipcRenderer\.invoke\("([^"]+)"/g)].map((m) => m[1]);
    expect(invoked.length).toBeGreaterThan(0);
    for (const channel of invoked) expect(channels).toContain(channel);
    for (const channel of ["settings:microapps", "settings:set-permission", "settings:set-cap", "settings:usage", "settings:choose-folder-for",
      "settings:forget-always-run", "settings:choose-folder-to-import", "settings:import-dropped-folder", "settings:import-git",
      "settings:approve-import", "settings:discard-import", "settings:check-for-update", "settings:update-all", "settings:update-all-state", "settings:remove-microapp",
      "settings:start-draft", "settings:stage-draft", "settings:launcher-status", "settings:install-launcher",
      "settings:remove-launcher", "settings:sessions-settings", "settings:sessions-set-settings", "settings:sessions-read-invitation",
      "settings:sessions-pending-invitation", "settings:sessions-join", "settings:sessions-list", "settings:sessions-copy-invitation",
      "settings:sessions-remove", "settings:sessions-leave", "settings:sessions-check-relay", "settings:privacy-clear-sessions",
      "settings:privacy-clear-opens", "settings:privacy-backups", "settings:privacy-show-backups", "settings:privacy-show-folder",
      "settings:general", "settings:set-general", "settings:updates", "settings:updates-check", "settings:updates-install",
      "settings:updates-set-automatic", "settings:updates-releases", "settings:agent-page", "agent:status", "agent:plan", "agent:connect", "agent:disconnect"]) {
      expect(invoked).toContain(channel);
      expect(channels).toContain(channel);
    }
    // The pushes are never registered channels.
    expect(channels).not.toContain("settings:microapps-changed");
    expect(channels).not.toContain("settings:join-step");
    expect(channels).not.toContain("settings:updates-changed");
    expect(invoked).toContain("settings:sessions-join-pending");
    expect(channels).toContain("settings:sessions-join-pending");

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

  it("the agent connector's switch is reached from the settings view only, for a real harness id", async () => {
    handlers.clear();
    const window = new FakeWindow();
    const s = standIns();
    const status = { on: true, reachable: true, covers: "terminal" as const, installed: true };
    const agent = { status: vi.fn(async () => status), plan: vi.fn(async () => "claude mcp add-json ..."),
      connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}) };
    const host = createSettingsView({
      window: window as unknown as BrowserWindow, sessions: s.sessions as unknown as SessionsService,
      microapps: s.microapps as unknown as MicroappSettings, drafts: s.drafts as unknown as Pick<Drafts, "start" | "stage">,
      launcher: s.launcher as unknown as Launcher, chooseFolder: s.chooseFolder, chooseArtifact: s.chooseFolder, stopArtifactLink: () => {}, usage: () => [], openTasks: s.openTasks,
      dir: "/nonexistent", today: () => "2026-12-01", shared: { ...s.shared, allowLoopback: false } as unknown as Omit<SessionChannelDeps, "check">,
      general: s.general, privacy: s.privacy as unknown as ReturnType<typeof createPrivacy>,
      updates: s.updates as unknown as Parameters<typeof createSettingsView>[0]["updates"], agent,
    });
    host.open();
    const main = views[0]!.webContents.mainFrame;
    for (const channel of ["agent:status", "agent:plan", "agent:connect", "agent:disconnect"]) {
      await expect(call(channel, boardFrame, "claude-code"), channel).rejects.toThrow();
      await expect(call(channel, widgetFrame, "claude-code"), channel).rejects.toThrow();
      await expect(call(channel, main, "not-a-harness"), channel).rejects.toThrow();
    }
    expect(agent.connect).not.toHaveBeenCalled();
    expect(agent.disconnect).not.toHaveBeenCalled();
    await expect(call("agent:plan", main, "claude-code")).resolves.toBe("claude mcp add-json ...");
    await expect(call("agent:connect", main, "claude-code")).resolves.toEqual(status);
    expect(agent.connect).toHaveBeenCalledWith("claude-code");
    await expect(call("agent:disconnect", main, "claude-code")).resolves.toEqual(status);
    expect(agent.disconnect).toHaveBeenCalledWith("claude-code");
  });

  it("with no agent connector its status says off and connecting is refused", async () => {
    const { host } = make();
    host.open();
    const main = views[0]!.webContents.mainFrame;
    await expect(call("agent:status", main, "claude-code")).resolves.toEqual({ on: false, reachable: false, covers: "terminal", installed: false });
    await expect(call("agent:connect", main, "claude-code")).rejects.toThrow();
  });

  it("the privacy calls from the settings view run with nothing the page sent", async () => {
    const { host, privacy } = make();
    host.open();
    const main = views[0]!.webContents.mainFrame;
    await call("settings:privacy-clear-sessions", main, "/made-up/elsewhere");
    await call("settings:privacy-clear-opens", main, "/made-up/elsewhere");
    await expect(call("settings:privacy-backups", main, "/made-up/elsewhere")).resolves.toEqual([{ path: "/made-up/settings.json.lobby-backup", savedAt: 0 }]);
    await call("settings:privacy-show-backups", main, "/made-up/elsewhere");
    await call("settings:privacy-show-folder", main, "/made-up/elsewhere");
    for (const fn of Object.values(privacy)) expect(fn).toHaveBeenCalledExactlyOnceWith();
  });

  it("an agent's page is opened by the agent's id, never by an address the page sends", async () => {
    const { host, openAgentPage } = make();
    host.open();
    const main = views[0]!.webContents.mainFrame;
    await call("settings:agent-page", main, "antigravity", "https://made-up.example/");
    expect(openAgentPage).toHaveBeenCalledExactlyOnceWith("antigravity");
    await expect((async () => call("settings:agent-page", main, "https://made-up.example/"))()).rejects.toThrow();
    expect(openAgentPage).toHaveBeenCalledTimes(1);
  });

  it("the update calls from the settings view run with nothing the page sent but the switch, and a change is pushed", async () => {
    const { host, updates, unsubscribeUpdates } = make();
    host.open();
    const main = views[0]!.webContents.mainFrame;
    await expect(call("settings:updates", main, "/made-up/elsewhere")).resolves.toMatchObject({ phase: { kind: "idle" } });
    await call("settings:updates-check", main, "https://made-up.example/feed");
    await call("settings:updates-install", main, "/made-up/elsewhere");
    await call("settings:updates-releases", main, "https://made-up.example/");
    await call("settings:updates-set-automatic", main, false);
    for (const fn of [updates.state, updates.check, updates.install, updates.openReleases]) expect(fn).toHaveBeenCalledExactlyOnceWith();
    expect(updates.setAutomatic).toHaveBeenCalledExactlyOnceWith(false);
    const push = (updates.onChange.mock.calls as unknown as [() => void][])[0]![0];
    push();
    expect(main.send).toHaveBeenCalledWith("settings:updates-changed");
    host.close();
    expect(unsubscribeUpdates).toHaveBeenCalled();
  });

  it("the view stays hidden until its page says it is laid out, or a second has passed", async () => {
    vi.useFakeTimers();
    try {
      const { host } = make();
      host.open();
      const view = views[0]!;
      expect(view.visible).toBe(false);
      await call("settings:ready", view.webContents.mainFrame);
      expect(view.visible).toBe(true);
      host.close();

      host.open();
      const late = views[1]!;
      expect(late.visible).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(late.visible).toBe(true);
      // Never laid out: shown as it is, its fade-in skipped.
      expect(late.webContents.insertCSS).toHaveBeenCalled();
      expect(view.webContents.insertCSS).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a page shown before it was laid out is told again once it is, or it would stay clear", async () => {
    vi.useFakeTimers();
    try {
      const { host } = make();
      host.open();
      const late = views[0]!;
      vi.advanceTimersByTime(1000);
      const main = late.webContents.mainFrame;
      // The word sent then can come before the page listens for it.
      main.send.mockClear();
      await call("settings:ready", main);
      expect(main.send).toHaveBeenCalledExactlyOnceWith("settings:shown");
    } finally {
      vi.useRealTimers();
    }
  });

  it("in quiet mode neither the board nor the view is focused; out of it both are", async () => {
    for (const quiet of [true, false]) {
      views.length = 0;
      handlers.clear();
      const { host, window } = make(quiet);
      host.prepare(true);
      await call("settings:ready", views[0]!.webContents.mainFrame);
      host.open();
      expect(window.webContents.focus).toHaveBeenCalledTimes(quiet ? 0 : 1);
      expect(views[0]!.webContents.focus).toHaveBeenCalledTimes(quiet ? 0 : 1);
      host.close();
    }
  });

  it("a view prepared from the gear is made hidden, shown at once on open, and told it is on screen", async () => {
    const { host, window } = make();
    host.prepare(true);
    // The gear that made it keeps the keyboard.
    expect(window.webContents.focus).toHaveBeenCalled();
    expect(views).toHaveLength(1);
    const view = views[0]!;
    expect(view.visible).toBe(false);
    expect(host.isOpen()).toBe(false);
    await call("settings:ready", view.webContents.mainFrame);
    expect(view.visible).toBe(false);
    expect(view.webContents.mainFrame.send).not.toHaveBeenCalledWith("settings:shown");
    host.open();
    expect(views).toHaveLength(1);
    expect(view.visible).toBe(true);
    expect(host.isOpen()).toBe(true);
    expect(view.webContents.focus).toHaveBeenCalled();
    expect(view.webContents.mainFrame.send).toHaveBeenCalledWith("settings:shown");
    // Leaving the gear once it is open closes nothing.
    host.prepare(false);
    expect(host.isOpen()).toBe(true);
  });

  it("a prepared view never opened goes again a moment after the gear is left, unless the gear is come back to", () => {
    vi.useFakeTimers();
    try {
      const { host } = make();
      host.prepare(true);
      const view = views[0]!;
      host.prepare(false);
      vi.advanceTimersByTime(1000);
      host.prepare(true);
      vi.advanceTimersByTime(1000);
      expect(view.webContents.close).not.toHaveBeenCalled();
      host.prepare(false);
      vi.advanceTimersByTime(1500);
      expect(view.webContents.close).toHaveBeenCalled();
      expect(views).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a view prepared on the first section is replaced when Microapps is asked for", () => {
    const { host } = make();
    host.prepare(true);
    const first = views[0]!;
    host.open("microapps");
    expect(first.webContents.close).toHaveBeenCalled();
    expect(views).toHaveLength(2);
    expect(views[1]!.webContents.loadURL).toHaveBeenCalledWith("lobby-app://settings/#microapps");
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

  it("a microapps change is sent to the settings frame only while it is open", () => {
    const { host, microapps, unsubscribeMicroapps } = make();
    expect(microapps.onChange).not.toHaveBeenCalled();
    host.open();
    expect(microapps.onChange).toHaveBeenCalledTimes(1);
    const main = views[0]!.webContents.mainFrame;
    const changed = microapps.onChange.mock.calls[0]![0];
    changed();
    expect(main.send).toHaveBeenCalledTimes(1);
    expect(main.send).toHaveBeenCalledWith("settings:microapps-changed");

    // A frame that is no longer the recorded one is sent nothing.
    main.frameToken = "token-2";
    changed();
    expect(main.send).toHaveBeenCalledTimes(1);
    main.frameToken = "token-1";

    expect(unsubscribeMicroapps).not.toHaveBeenCalled();
    host.close();
    expect(unsubscribeMicroapps).toHaveBeenCalledTimes(1);
    expect(microapps.onChange).toHaveBeenCalledTimes(1);
  });

  it("open(\"join\") while the view is open sends the join step to the settings frame only", () => {
    const { host } = make();
    // Opened on the join step, it loads that address; nothing is pushed while it opens.
    host.open("join");
    expect(views).toHaveLength(1);
    const view = views[0]!;
    expect(view.webContents.loadURL).toHaveBeenCalledWith("lobby-app://settings/#join");
    const main = view.webContents.mainFrame;
    expect(main.send).not.toHaveBeenCalledWith("settings:join-step");

    // A second link while it is open: the same view is told, once, and nothing is loaded again.
    host.open("join");
    expect(views).toHaveLength(1);
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(1);
    expect(main.send.mock.calls.filter((c) => c[0] === "settings:join-step")).toEqual([["settings:join-step"]]);

    // Any other open of the open view pushes nothing.
    host.open();
    host.open("microapps");
    expect(main.send.mock.calls.filter((c) => c[0] === "settings:join-step")).toHaveLength(1);

    // A frame that is no longer the recorded one is sent nothing.
    main.frameToken = "token-2";
    host.open("join");
    expect(main.send.mock.calls.filter((c) => c[0] === "settings:join-step")).toHaveLength(1);
    main.frameToken = "token-1";

    // Closed, the next open("join") makes a new view on the join step and pushes nothing to the old one.
    host.close();
    host.open("join");
    expect(views).toHaveLength(2);
    expect(views[1]!.webContents.loadURL).toHaveBeenCalledWith("lobby-app://settings/#join");
    expect(main.send.mock.calls.filter((c) => c[0] === "settings:join-step")).toHaveLength(1);
    expect(views[1]!.webContents.mainFrame.send).not.toHaveBeenCalledWith("settings:join-step");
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
