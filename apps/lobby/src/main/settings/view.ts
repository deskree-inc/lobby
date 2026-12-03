// The settings view: a WebContentsView over the whole window, with a preload of its own, served from
// lobby-app://settings/. It exists only while open. Its calls are the only ones that reach a harness, a setting
// or a permission, and each is registered for the settings caller alone: this view's main frame, known by its
// place and the token of the first document it committed, never by the address it reports.
import { join } from "node:path";
import { ipcMain, WebContentsView, type BrowserWindow, type Event, type WebFrameMain } from "electron";
import {
  CONFIG_OPENED_DAYS, CONFIG_SET_TASK_MODEL, CONFIG_TASK_MODEL, HARNESS_CONNECT, HARNESS_DISCONNECT, HARNESS_PLAN,
  HARNESS_STATUS, HARNESS_STATUS_CHANGED, SETTINGS_CHROME, SETTINGS_CLOSE, SETTINGS_FULL_SCREEN, SETTINGS_MICROAPPS_CHANGED,
} from "../../shared/ipc";
import type { HarnessId } from "../../shared/types";
import { callerCheck, handleFor } from "../host/callers";
import type { Launcher } from "../launcher";
import type { Drafts } from "../microapps/drafts";
import type { MicroappSettings } from "../microapps/settings";
import { openedDays } from "../opens";
import type { SessionsService } from "../sessions";
import { barFrom } from "../window-chrome";
import { registerMicroappChannels } from "./microapps";

export interface SettingsView { open(): void; close(): void; isOpen(): boolean }
export interface SettingsHost extends SettingsView { isSettings(frame: WebFrameMain): boolean }

const SETTINGS_URL = "lobby-app://settings/";
const HARNESS_IDS: readonly unknown[] = ["claude-code", "codex", "cursor"] satisfies HarnessId[];

function harnessId(id: unknown): HarnessId {
  if (!HARNESS_IDS.includes(id)) throw new Error("Not a harness id");
  return id as HarnessId;
}

export function createSettingsView(deps: {
  window: BrowserWindow; sessions: SessionsService; microapps: MicroappSettings; drafts: Pick<Drafts, "start" | "stage">;
  launcher: Launcher; chooseFolder: () => Promise<string | null>; dir: string; today(): string;
  // The window's bar, as the board gets it: the page draws its own bar the same height, past the traffic lights.
  chrome?: () => { barHeight: number; inset: number };
}): SettingsHost {
  const { window, sessions, microapps } = deps;

  // The view while it is open, and the token of its first settings document once that has committed.
  let open: { view: WebContentsView; token: string | undefined; stop(): void } | undefined;

  function isSettings(frame: WebFrameMain): boolean {
    if (open === undefined || open.token === undefined) return false;
    try {
      const contents = open.view.webContents;
      if (contents.isDestroyed()) return false;
      return frame.frameTreeNodeId === contents.mainFrame.frameTreeNodeId && frame.frameToken === open.token;
    } catch {
      return false;
    }
  }

  function close(): void {
    if (open === undefined) return;
    const { view, stop } = open;
    open = undefined;
    stop();
    if (!window.isDestroyed()) window.contentView.removeChildView(view);
    // Removing the view does not end its renderer; closing its contents does.
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  function show(): void {
    if (window.isDestroyed() || open !== undefined) return;
    const view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, "../preload/settings.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const state: { view: WebContentsView; token: string | undefined; stop(): void } = { view, token: undefined, stop: () => {} };
    const contents = view.webContents;

    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("did-frame-navigate", (_event, url, _code, _status, isMainFrame) => {
      if (isMainFrame && state.token === undefined && url.startsWith(SETTINGS_URL)) state.token = contents.mainFrame.frameToken;
    });
    // The main frame stays on its first settings document, and a subframe never navigates.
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
      view.setBounds({ x: 0, y: 0, width: width!, height: height! });
    };
    window.on("resize", fit);

    // The harnesses' state, pushed to the view's own frame on each change. Nothing polls.
    const unsubscribe = sessions.onChange(() => {
      sessions.state().then(({ harnesses }) => {
        if (contents.isDestroyed()) return;
        const main = contents.mainFrame;
        if (isSettings(main)) main.send(HARNESS_STATUS_CHANGED, harnesses);
      }).catch(() => undefined);
    });
    // A change to the microapps' settings, pushed to the same frame with nothing in it: the page asks again.
    const unsubscribeMicroapps = microapps.onChange(() => {
      if (contents.isDestroyed()) return;
      const main = contents.mainFrame;
      if (isSettings(main)) main.send(SETTINGS_MICROAPPS_CHANGED);
    });
    // Full screen hides the traffic lights; the page eases its bar's content to the edge, as the board does.
    const fullScreen = () => {
      if (contents.isDestroyed()) return;
      const main = contents.mainFrame;
      if (isSettings(main)) main.send(SETTINGS_FULL_SCREEN, window.isFullScreen());
    };
    window.on("enter-full-screen", fullScreen);
    window.on("leave-full-screen", fullScreen);
    state.stop = () => {
      unsubscribe();
      unsubscribeMicroapps();
      window.off("resize", fit);
      window.off("enter-full-screen", fullScreen);
      window.off("leave-full-screen", fullScreen);
    };

    open = state;
    window.contentView.addChildView(view);
    fit();
    void contents.loadURL(SETTINGS_URL).catch(() => undefined);
  }

  // Only this view's frame is a caller of these channels.
  const check = callerCheck({ isBoard: () => false, microappOf: () => undefined, isSettings, isTasks: () => false });
  const channels: string[] = [];
  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => {
    handleFor("settings", channel, check, (_caller, ...args) => fn(...args));
    channels.push(channel);
  };

  handle(HARNESS_STATUS, async () => (await sessions.state()).harnesses);
  handle(HARNESS_PLAN, (id) => sessions.harnessPlan(harnessId(id)));
  handle(HARNESS_CONNECT, (id) => sessions.harnessConnect(harnessId(id)));
  handle(HARNESS_DISCONNECT, (id) => sessions.harnessDisconnect(harnessId(id)));
  handle(CONFIG_TASK_MODEL, () => sessions.taskModel());
  handle(CONFIG_SET_TASK_MODEL, async (model) => {
    if (typeof model !== "string") throw new Error("The model name is not valid");
    await sessions.setTaskModel(model);
  });
  handle(CONFIG_OPENED_DAYS, () => openedDays(deps.dir, deps.today()));
  channels.push(...registerMicroappChannels({
    check, microapps, drafts: deps.drafts, launcher: deps.launcher, chooseFolder: deps.chooseFolder,
  }));
  // The bar's size and whether the window is full screen: how the page lays out its bar, nothing more.
  handle(SETTINGS_CHROME, () => ({ ...(deps.chrome?.() ?? barFrom(null)), fullScreen: window.isFullScreen() }));
  // Closed after the reply has gone, so the call that asks for it still resolves.
  handle(SETTINGS_CLOSE, () => {
    setImmediate(close);
  });

  // The channels belong to this window: the next window's view registers them again.
  window.once("closed", () => {
    close();
    for (const channel of channels) ipcMain.removeHandler(channel);
  });

  return { open: show, close, isOpen: () => open !== undefined, isSettings };
}
