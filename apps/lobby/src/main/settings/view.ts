// The settings view: a WebContentsView over the whole window, with a preload of its own, served from
// lobby-app://settings/. It exists only while open. Its calls are the only ones that reach a harness, a setting
// or a permission, and each is registered for the settings caller alone: this view's main frame, known by its
// place and the token of the first document it committed, never by the address it reports.
import { join } from "node:path";
import { ipcMain, WebContentsView, type BrowserWindow, type Event, type WebFrameMain } from "electron";
import {
  AGENT_CONNECT, AGENT_DISCONNECT, AGENT_PLAN, AGENT_STATUS, CONFIG_OPENED_DAYS, CONFIG_SET_TASK_AGENT, CONFIG_SET_TASK_CHOICE, CONFIG_SET_TASK_MODEL, CONFIG_TASK_AGENT, CONFIG_TASK_CHOICES, CONFIG_TASK_MODEL, SETTINGS_AGENT_PAGE, HARNESS_CONNECT, HARNESS_DISCONNECT, HARNESS_PLAN,
  HARNESS_STATUS, HARNESS_STATUS_CHANGED, SETTINGS_CHROME, SETTINGS_CLOSE, SETTINGS_COMMUNITY_ADD, SETTINGS_MAKING_ADD, SETTINGS_OPEN_COMMUNITY, SETTINGS_COMMUNITY_APP, SETTINGS_COMMUNITY_PLACE, SETTINGS_OPEN_DOCS, SETTINGS_DOCS_PLACE, SETTINGS_CLOSE_DOCS, SETTINGS_HOME, SETTINGS_FULL_SCREEN, SETTINGS_JOIN_STEP, SETTINGS_MICROAPPS_CHANGED, SETTINGS_READY, SETTINGS_SHOWN, SETTINGS_TABS, SETTINGS_OPEN_TAB, SETTINGS_CLOSE_TAB, SETTINGS_SEPARATE, SETTINGS_TABS_CHANGED, SETTINGS_PANEL_WIDTH, SETTINGS_PANEL_WIDTH_CHANGED,
  SETTINGS_GENERAL, SETTINGS_SET_GENERAL,
  SETTINGS_PRIVACY_BACKUPS, SETTINGS_PRIVACY_CLEAR_OPENS, SETTINGS_PRIVACY_CLEAR_SESSIONS, SETTINGS_PRIVACY_SHOW_BACKUPS,
  SETTINGS_PRIVACY_SHOW_FOLDER, SETTINGS_UPDATES, SETTINGS_UPDATES_CHANGED, SETTINGS_UPDATES_CHECK, SETTINGS_UPDATES_INSTALL,
  SETTINGS_UPDATES_RELEASES, SETTINGS_UPDATES_SET_AUTOMATIC,
  SETTINGS_COMPONENTS, SETTINGS_COMPONENTS_CHANGED, SETTINGS_COMPONENTS_REMOVE, SETTINGS_COMPONENTS_SHOW_FOLDER,
} from "../../shared/ipc";
import type { ComponentId, Components } from "../components/components";
import type { TaskAgentChoices } from "../../shared/task-agents";
import { isHarnessId } from "../../shared/harness-ids";
import type { HarnessId } from "../../shared/types";
import type { AgentConnector } from "../connector/agent";
import type { createGeneral, GeneralSettings } from "../general";
import { callerCheck, handleFor } from "../host/callers";
import type { Launcher } from "../launcher";
import type { MicroappSettings } from "../microapps/settings";
import { openedDays } from "../opens";
import type { SessionsService } from "../sessions";
import { barFrom } from "../window-chrome";
import { registerMicroappChannels, type MakingReview } from "./microapps";
import type { createPrivacy } from "./privacy";
import { registerSessionChannels, type SessionChannelDeps } from "./sessions";
import type { createUpdates } from "../updates";
import type { CommunityApp } from "../microapps/catalog";

// Where the Community tab can be asked to open: an app's page, or that of an app being made (ADR 0104).
const isCommunityView = (view: unknown): view is string => isAppId(view) || (typeof view === "string" && /^making:[1-9][0-9]{0,8}$/.test(view));
const isAppId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id);

// `prepare` makes the view ahead of a likely open (the pointer or the keyboard on the gear), hidden; `open` then shows
// it at once. Prepared and never opened, it goes again soon after the gear is left.
// Where settings opens: Microapps, or Microapps with "Add from a folder", "Add from git" or "Add a Claude artifact" open (from Home's add menu),
// or the join step a lobby: link fills in (Task 101). A microapp's own page in settings is microapp:<id>, opened when a
// microapp's permission ask says Open settings. community:<id> opens the review of that app of Lobby's public microapps
// repository, from Install in the Community tab (ADR 0056), and making:<n> the review of an app made there (ADR 0104).
export type SettingsSection = "microapps" | "updates" | "add-folder" | "add-git" | "add-artifact" | "join" | `microapp:${string}` | `community:${string}` | `making:${string}` | "agents";
export interface SettingsView { open(section?: SettingsSection): void; prepare(on: boolean): void; close(): void; isOpen(): boolean }
// `panelWidth` passes on the side panels' width dragged on Home, to a view made ahead and not yet shown (ADR 0072).
export interface SettingsHost extends SettingsView { isSettings(frame: WebFrameMain): boolean; panelWidth(width: number): void }

const SETTINGS_URL = "lobby-app://settings/";

function harnessId(id: unknown): HarnessId {
  if (!isHarnessId(id)) throw new Error("Not a harness id");
  return id;
}

export function createSettingsView(deps: {
  window: BrowserWindow; sessions: SessionsService; microapps: MicroappSettings; making?: MakingReview;
  launcher: Launcher; chooseFolder: () => Promise<string | null>; chooseArtifact: () => Promise<string | null>; stopArtifactLink: () => void; dir: string; today(): string;
  usage: () => unknown;                                                // what each running microapp uses, read when asked
  // The board's Community tab (ADR 0057): on its list (null), on an app's page (its id), or where it was (undefined).
  openCommunity?: (view: string | null | undefined) => void;
  // A Community app on the last list read, and where the board's Community tab is among the apps' tabs (null when it
  // is closed), so settings' bar shows it there.
  community?: { appOf(id: string): CommunityApp | undefined; place(): number | null };
  // The board's Docs tab (ADR 0061): where it is, as Community's, and the board told to bring it to the front (true) or
  // close it (false).
  docs?: { place(): number | null; show(open: boolean): void };
  showHome?: () => void;                                               // Home in front on the board, as its Home tab does
  shared: Omit<SessionChannelDeps, "check">;
  // Open at login, the menu bar, sound, the Dock badge and the theme (Task 111): read and changed from here only.
  general: Pick<ReturnType<typeof createGeneral>, "get" | "set">;
  privacy: ReturnType<typeof createPrivacy>;
  // Settings › Components (ADR 0091), and the folder they are kept in shown in Finder.
  components?: Pick<Components, "view" | "remove" | "onChange"> & { showFolder(): void | Promise<void> };
  // Lobby's own updates (ADR 0071), and the releases page opened in the person's browser: its address is the main
  // process's, never the page's.
  updates: Pick<ReturnType<typeof createUpdates>, "state" | "check" | "install" | "setAutomatic" | "onChange"> & { openReleases(): void };
  // The window's bar, as the board gets it: the page draws its own bar the same height, past the traffic lights; and
  // the side panels' width (ADR 0072).
  chrome?: () => { barHeight: number; inset: number; end?: number; panelWidth?: number };
  // The sidebar's edge dragged: the side panels' width, for Home's list too.
  setPanelWidth?: (width: unknown) => void;
  // "Let my agent operate Lobby" (Task 29): the connector's switch per harness. Absent, its channels answer that it is off.
  agent?: Pick<AgentConnector, "status" | "plan" | "connect" | "disconnect">;
  // What each agent offers Lobby's tasks, and its saved model and effort (ADR 0083). Absent: Claude Code's list only.
  taskChoices?: (id: HarnessId) => Promise<TaskAgentChoices>;
  // Opens the web page an agent's words name, in the browser. The address is the main process's own.
  openAgentPage?: (id: HarnessId) => void;
  // The end-to-end tests' quiet mode: focusing a view would make Lobby the active app, so the view is never focused.
  quiet?: boolean;
  // The apps open inside, so the page's bar shows their tabs as Home's does, none of them in front while settings is.
  tabs?: {
    current(): { tabs: { id: string; name: string; split?: "left" | "right" }[]; front: string | null };
    onChange(cb: () => void): () => void;
    open(id: string): void | Promise<void>;
    close(id: string): void;
    separate(id: string): void;
  };
}): SettingsHost {
  const { window, sessions, microapps } = deps;

  // The view while it exists (prepared or open), and the token of its first settings document once that has committed.
  // `wanted` once the person has opened it; `ready` once its page has laid itself out; `shown` once on screen.
  interface State {
    view: WebContentsView; token: string | undefined; stop(): void; section: SettingsSection | undefined;
    wanted: boolean; ready: boolean; failed: boolean; shown: boolean;
    reveal?: ReturnType<typeof setTimeout>; discard?: ReturnType<typeof setTimeout>;
  }
  let open: State | undefined;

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

  // The page fades in on this word: until then it is clear, over Home.
  function tellShown(state: State): void {
    const main = state.view.webContents.mainFrame;
    if (isSettings(main)) main.send(SETTINGS_SHOWN);
  }

  // On screen, and the page told so it fades in. A page that never said it was ready is shown as it is, faded in or not.
  function reveal(state: State, unready: boolean): void {
    const contents = state.view.webContents;
    if (open !== state || state.shown || contents.isDestroyed()) return;
    state.shown = true;
    clearTimeout(state.reveal);
    if (unready) void contents.insertCSS("body { opacity: 1 !important; }").catch(() => undefined);
    state.view.setVisible(true);
    if (!deps.quiet) contents.focus();
    tellShown(state);
  }

  // Opens on its first section, or on Microapps when asked (from Home's add menu); the page reads which from its address.
  // A view prepared for the same section is shown at once; one for another section is replaced. A view already open stays
  // as it is, except that the join step is pushed to its page, with nothing in it (the page asks for the invitation), and
  // so is a Community app's folder, whose review the page then opens.
  function show(section?: SettingsSection): void {
    if (window.isDestroyed()) return;
    if (open !== undefined && open.wanted) {
      const contents = open.view.webContents;
      if (section === "join" && !contents.isDestroyed() && isSettings(contents.mainFrame)) contents.mainFrame.send(SETTINGS_JOIN_STEP);
      if (section?.startsWith("community:") && !contents.isDestroyed() && isSettings(contents.mainFrame)) {
        contents.mainFrame.send(SETTINGS_COMMUNITY_ADD, section.slice("community:".length));
      }
      if (section?.startsWith("making:") && !contents.isDestroyed() && isSettings(contents.mainFrame)) {
        contents.mainFrame.send(SETTINGS_MAKING_ADD, section.slice("making:".length));
      }
      return;
    }
    if (open !== undefined && open.section !== section) close();
    const state = open ?? make(section);
    state.wanted = true;
    clearTimeout(state.discard);
    // Shown when its page is laid out, or after a second whatever happens.
    if (state.ready || state.failed) reveal(state, state.failed);
    else state.reveal = setTimeout(() => reveal(state, true), 1000);
  }

  function prepare(on: boolean): void {
    if (window.isDestroyed()) return;
    if (on) {
      if (open !== undefined) clearTimeout(open.discard);
      else make(undefined);
      return;
    }
    const state = open;
    if (state === undefined || state.wanted) return;
    clearTimeout(state.discard);
    state.discard = setTimeout(() => {
      if (open === state && !state.wanted) close();
    }, 1500);
  }

  function make(section: SettingsSection | undefined): State {
    const view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, "../preload/settings.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const state: State = { view, token: undefined, stop: () => {}, section, wanted: false, ready: false, failed: false, shown: false };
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
    // The open apps' tabs changed (one was closed from here, say): pushed with nothing in it; the page asks again.
    const unsubscribeTabs = deps.tabs?.onChange(() => {
      if (contents.isDestroyed()) return;
      const main = contents.mainFrame;
      if (isSettings(main)) main.send(SETTINGS_TABS_CHANGED);
    }) ?? (() => {});
    // A change to the microapps' settings, pushed to the same frame with nothing in it: the page asks again.
    const unsubscribeMicroapps = microapps.onChange(() => {
      if (contents.isDestroyed()) return;
      const main = contents.mainFrame;
      if (isSettings(main)) main.send(SETTINGS_MICROAPPS_CHANGED);
    });
    // A component downloading, downloaded or deleted, pushed with nothing in it: the page asks again.
    const unsubscribeComponents = deps.components?.onChange(() => {
      if (contents.isDestroyed()) return;
      const main = contents.mainFrame;
      if (isSettings(main)) main.send(SETTINGS_COMPONENTS_CHANGED);
    }) ?? (() => {});
    // Lobby's update state, pushed with nothing in it on each change: the page asks again.
    const unsubscribeUpdates = deps.updates.onChange(() => {
      if (contents.isDestroyed()) return;
      const main = contents.mainFrame;
      if (isSettings(main)) main.send(SETTINGS_UPDATES_CHANGED);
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
      unsubscribeTabs();
      unsubscribeMicroapps();
      unsubscribeComponents();
      unsubscribeUpdates();
      window.off("resize", fit);
      window.off("enter-full-screen", fullScreen);
      window.off("leave-full-screen", fullScreen);
    };

    open = state;
    // Hidden until opened and its page has laid itself out: its first frames would otherwise show the bar before its
    // real inset arrives, and Home would jump.
    view.setVisible(false);
    // Clear, so Home shows through while the page fades in over it.
    view.setBackgroundColor("#00000000");
    contents.once("did-fail-load", () => {
      state.failed = true;
      if (state.wanted) reveal(state, true);
    });
    const stopState = state.stop;
    state.stop = () => {
      clearTimeout(state.reveal);
      clearTimeout(state.discard);
      stopState();
    };
    // Made ahead, it must not take the keyboard from the board, where the gear that made it still has focus.
    const boardHadFocus = window.webContents.isFocused();
    window.contentView.addChildView(view);
    const keepBoardFocus = () => {
      if (!state.wanted && boardHadFocus && !window.isDestroyed() && !deps.quiet) window.webContents.focus();
    };
    keepBoardFocus();
    contents.once("did-finish-load", keepBoardFocus);
    fit();
    void contents.loadURL(section === undefined ? SETTINGS_URL : `${SETTINGS_URL}#${section}`).catch(() => undefined);
    return state;
  }

  // Only this view's frame is a caller of these channels.
  const check = callerCheck({ isBoard: () => false, microappOf: () => undefined, isSettings, isTasks: () => false,
    isTransport: () => false });
  const channels: string[] = [];
  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => {
    handleFor("settings", channel, check, (_caller, ...args) => fn(...args));
    channels.push(channel);
  };

  handle(HARNESS_STATUS, async () => (await sessions.state()).harnesses);
  handle(HARNESS_PLAN, (id) => sessions.harnessPlan(harnessId(id)));
  handle(HARNESS_CONNECT, (id) => sessions.harnessConnect(harnessId(id)));
  handle(HARNESS_DISCONNECT, (id) => sessions.harnessDisconnect(harnessId(id)));
  // The connector's switch. Turning it on runs the harness's own program to add Lobby's entry, so it is the settings
  // page's alone, like the hooks above, and the page shows the plan before it connects.
  const NO_AGENT = "Lobby cannot connect an agent for this harness yet";
  handle(AGENT_STATUS, async (id) => {
    const h = harnessId(id);
    return deps.agent ? deps.agent.status(h) : { on: false, reachable: false, covers: "terminal", installed: false };
  });
  handle(AGENT_PLAN, (id) => {
    const h = harnessId(id);
    if (!deps.agent) throw new Error(NO_AGENT);
    return deps.agent.plan(h);
  });
  handle(AGENT_CONNECT, async (id) => {
    const h = harnessId(id);
    if (!deps.agent) throw new Error(NO_AGENT);
    await deps.agent.connect(h);
    return deps.agent.status(h);
  });
  handle(AGENT_DISCONNECT, async (id) => {
    const h = harnessId(id);
    if (!deps.agent) throw new Error(NO_AGENT);
    await deps.agent.disconnect(h);
    return deps.agent.status(h);
  });
  handle(CONFIG_TASK_MODEL, () => sessions.taskModel());
  handle(CONFIG_SET_TASK_MODEL, async (model) => {
    if (typeof model !== "string") throw new Error("The model name is not valid");
    await sessions.setTaskModel(model);
  });
  handle(CONFIG_TASK_AGENT, () => sessions.taskAgent());
  handle(CONFIG_SET_TASK_AGENT, (id) => sessions.setTaskAgent(harnessId(id)));
  handle(CONFIG_TASK_CHOICES, (id) => {
    const h = harnessId(id);
    return deps.taskChoices ? deps.taskChoices(h) : Promise.resolve({ ...sessions.taskChoice(h), models: [], efforts: [] });
  });
  handle(SETTINGS_AGENT_PAGE, (id) => deps.openAgentPage?.(harnessId(id)));
  // Absent or null: the agent's own default. Every value is checked again where it is saved.
  handle(CONFIG_SET_TASK_CHOICE, (id, choice) => {
    const h = harnessId(id);
    const { model, effort } = (typeof choice === "object" && choice !== null ? choice : {}) as Record<string, unknown>;
    const text = (v: unknown): string | undefined => {
      if (v === undefined || v === null) return undefined;
      if (typeof v !== "string") throw new Error("The model or effort is not valid");
      return v;
    };
    const m = text(model);
    const e = text(effort);
    return sessions.setTaskChoice(h, { ...(m === undefined ? {} : { model: m }), ...(e === undefined ? {} : { effort: e }) });
  });
  handle(CONFIG_OPENED_DAYS, () => openedDays(deps.dir, deps.today()));
  handle(SETTINGS_GENERAL, () => deps.general.get());
  // The page's change, as it came: set checks every key and value itself.
  handle(SETTINGS_SET_GENERAL, (patch) => deps.general.set(patch as Partial<GeneralSettings>));
  // The Privacy page's calls ignore whatever the page sends: what is cleared, listed or shown is the main process's own.
  handle(SETTINGS_PRIVACY_CLEAR_SESSIONS, () => deps.privacy.clearSessions());
  handle(SETTINGS_PRIVACY_CLEAR_OPENS, () => deps.privacy.clearOpens());
  handle(SETTINGS_PRIVACY_BACKUPS, () => deps.privacy.backups());
  handle(SETTINGS_PRIVACY_SHOW_BACKUPS, () => deps.privacy.showBackups());
  handle(SETTINGS_PRIVACY_SHOW_FOLDER, () => deps.privacy.showFolder());
  // Components: only the two ids Lobby knows. Settings deletes them; only a microapp's ask downloads one.
  const componentId = (id: unknown): ComponentId => {
    if (id !== "speech" && id !== "voice") throw new Error("Not a component");
    return id;
  };
  handle(SETTINGS_COMPONENTS, () => deps.components?.view() ?? { folder: "", bytes: 0, list: [] });
  handle(SETTINGS_COMPONENTS_REMOVE, (id) => deps.components?.remove(componentId(id)));
  handle(SETTINGS_COMPONENTS_SHOW_FOLDER, () => deps.components?.showFolder());
  // The Updates page: what is checked, installed and opened is the main process's own; only the switch takes a value.
  handle(SETTINGS_UPDATES, () => deps.updates.state());
  handle(SETTINGS_UPDATES_CHECK, () => deps.updates.check());
  handle(SETTINGS_UPDATES_INSTALL, () => deps.updates.install());
  handle(SETTINGS_UPDATES_SET_AUTOMATIC, (on) => deps.updates.setAutomatic(on));
  handle(SETTINGS_UPDATES_RELEASES, () => deps.updates.openReleases());
  channels.push(...registerMicroappChannels({
    check, microapps, ...(deps.making ? { making: deps.making } : {}), launcher: deps.launcher, chooseFolder: deps.chooseFolder, chooseArtifact: deps.chooseArtifact, stopArtifactLink: deps.stopArtifactLink, usage: deps.usage,
  }));
  channels.push(...registerSessionChannels({ check, ...deps.shared }));
  // The bar's size, whether the window is full screen and the side panels' width: how the page lays out its bar and
  // sidebar, nothing more.
  handle(SETTINGS_CHROME, () => ({ ...(deps.chrome?.() ?? barFrom(null)), fullScreen: window.isFullScreen() }));
  handle(SETTINGS_PANEL_WIDTH, (width) => deps.setPanelWidth?.(width));
  // The open apps' tabs, and a tab clicked in the page's bar: settings closes and that app comes to the front; its
  // close button closes the app and settings stays.
  handle(SETTINGS_TABS, () => {
    const now = deps.tabs?.current() ?? { tabs: [] };
    return now.tabs.map((t) => (t.split ? { id: t.id, name: t.name, split: t.split } : { id: t.id, name: t.name }));
  });
  // The app comes to the front under settings first, then settings closes over it, so Home is never shown in front
  // between the two and its tab never lights for a moment.
  handle(SETTINGS_OPEN_TAB, async (id) => {
    if (typeof id !== "string") throw new Error("Not an app id");
    try {
      await deps.tabs?.open(id);
    } finally {
      close();
    }
  });
  handle(SETTINGS_CLOSE_TAB, (id) => {
    if (typeof id !== "string") throw new Error("Not an app id");
    deps.tabs?.close(id);
  });
  handle(SETTINGS_SEPARATE, (id) => {
    if (typeof id !== "string") throw new Error("Not an app id");
    deps.tabs?.separate(id);
  });
  handle(SETTINGS_READY, () => {
    if (open === undefined) return;
    open.ready = true;
    // Shown after its second had passed, it may not have been listening yet, or not even have loaded: told again, or it
    // would stay clear over Home for good.
    if (open.shown) tellShown(open);
    else if (open.wanted) reveal(open, false);
  });
  // The Community tab: from Community apps in Microapps' ways to add, its tab in the page's bar, or a Community app's
  // review left or added. The board opens it, and settings closes over it.
  handle(SETTINGS_OPEN_COMMUNITY, (view) => {
    if (view !== undefined && view !== null && !isCommunityView(view)) throw new Error("Not a page of Community");
    deps.openCommunity?.(view);
    setImmediate(close);
  });
  handle(SETTINGS_COMMUNITY_APP, (id) => {
    if (!isAppId(id)) throw new Error("Not an app id");
    const app = deps.community?.appOf(id);
    return app === undefined ? null : { name: app.name, path: app.path, icon: app.icon };
  });
  handle(SETTINGS_COMMUNITY_PLACE, () => deps.community?.place() ?? null);
  // The Docs tab in the page's bar, and How to build apps on Microapps: the board brings it to the front, and settings
  // closes over it. Its close button closes it on the board, and settings stays, as with an app's tab.
  handle(SETTINGS_DOCS_PLACE, () => deps.docs?.place() ?? null);
  handle(SETTINGS_OPEN_DOCS, () => {
    deps.docs?.show(true);
    setImmediate(close);
  });
  handle(SETTINGS_CLOSE_DOCS, () => deps.docs?.show(false));
  // Home in the page's bar always shows Home, whatever was in front of the board before settings opened.
  handle(SETTINGS_HOME, () => {
    deps.showHome?.();
    setImmediate(close);
  });
  // Closed after the reply has gone, so the call that asks for it still resolves.
  handle(SETTINGS_CLOSE, () => {
    setImmediate(close);
  });

  // The channels belong to this window: the next window's view registers them again.
  window.once("closed", () => {
    close();
    for (const channel of channels) ipcMain.removeHandler(channel);
  });

  function panelWidth(width: number): void {
    const contents = open?.view.webContents;
    if (contents === undefined || contents.isDestroyed()) return;
    if (isSettings(contents.mainFrame)) contents.mainFrame.send(SETTINGS_PANEL_WIDTH_CHANGED, width);
  }

  return { open: show, prepare, close, isOpen: () => open?.wanted === true, isSettings, panelWidth };
}
