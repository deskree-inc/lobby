// Opens an app being made before it is added (ADR 0104): once unseen, to see whether it starts and to take a picture of
// it, and in a window of its own when the person presses "Try it". Its page gets what an added app's page gets, the one
// sandboxed preload, the scheme's policy and the guard that holds it to its site, but it stands in a session of its own
// that keeps nothing on disk, serves this one app, lets no request out and gives no permission, and every call it makes
// is answered here (trial-answers.ts), before Lobby's own handlers, which would not know its page.
import { BrowserWindow, nativeTheme, session, type WebContents, type WebPreferences } from "electron";
import { FULL_PAGE_HEADER, fullPageMark, handler, SCHEME } from "../host/scheme";
import { guard } from "../host/surfaces";
import type { Microapp } from "../microapps/manifest";
import { siteOf, type MicroappRegistry } from "../microapps/registry";
import { plain } from "./answer";
import { trialAnswers } from "./trial-answers";
import type { Trial } from "./maker";

export interface Trials {
  run: Trial;                                 // unseen: what went wrong, and a picture
  open(key: string, app: Microapp): boolean;  // in a window; the same key's window comes to the front
  closeAll(key?: string): void;
}

const LOAD_MS = 10_000;                       // a page that hasn't loaded by then doesn't start
const SETTLE_MS = 1_500;                      // what a page does right after it has loaded
const PICTURE_MS = 5_000;
const MAX_PROBLEMS = 4;
const SIZE = { width: 1000, height: 700 };
// Dark and light --lobby-color-bg from design/tokens.css, painted before the page has loaded.
const background = () => (nativeTheme.shouldUseDarkColors ? "#0b0b0b" : "#ffffff");

// Anything a person could see: text, or an element that shows something without any.
const SHOWS = `(() => { const b = document.body; if (!b) return false;
  if (b.innerText.trim() !== "") return true;
  return [...b.querySelectorAll("img,svg,canvas,video,button,input,select,textarea,progress,meter")].some((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; }); })()`;

export function createTrials(deps: { preload: string; pagesDir: string; designDir: string; quiet?: boolean }): Trials {
  let made = 0;
  const windows = new Map<string, BrowserWindow>();

  // The session, and what the page's calls are answered. Nothing of it is on disk: its name has no persist: in front.
  function preferences(app: Microapp): WebPreferences {
    const own = session.fromPartition(`making-${++made}`);
    const registry: MicroappRegistry = { list: () => [app], get: (id) => (id === app.id ? app : undefined) };
    own.protocol.handle(SCHEME, handler({ registry, pagesDir: deps.pagesDir, designDir: deps.designDir, domainsOf: () => [], noConnections: true }));
    own.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !(details.url.startsWith(`${SCHEME}://${siteOf(app.id)}/`) || details.url.startsWith("data:") || details.url.startsWith("blob:")) });
    });
    own.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    own.setPermissionCheckHandler(() => false);
    own.setDevicePermissionHandler(() => false);
    own.on("will-download", (event) => event.preventDefault());
    return { session: own, preload: deps.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false };
  }

  function answer(contents: WebContents, app: Microapp): void {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    guard(contents, `${SCHEME}://${siteOf(app.id)}`);
    for (const [channel, reply] of Object.entries(trialAnswers(app))) contents.ipc.handle(channel, (_event, ...args: unknown[]) => reply(...args));
  }

  function load(contents: WebContents, app: Microapp): void {
    const file = (app.page ?? app.widget?.file ?? "").split("/").map(encodeURIComponent).join("/");
    // The host's own load of a full page, so an app that asks for the camera gets the origin it would have.
    contents.loadURL(`${SCHEME}://${siteOf(app.id)}/${file}`, app.page === undefined ? {} : { extraHeaders: `${FULL_PAGE_HEADER}: ${fullPageMark()}` }).catch(() => undefined);
  }

  return {
    async run(app, signal) {
      const problems: string[] = [];
      const say = (text: string) => {
        if (problems.length < MAX_PROBLEMS && !problems.includes(text)) problems.push(text);
      };
      const window = new BrowserWindow({ ...SIZE, show: false, paintWhenInitiallyHidden: true, skipTaskbar: true, focusable: false,
        backgroundColor: background(), webPreferences: preferences(app) });
      const contents = window.webContents;
      try {
        answer(contents, app);
        contents.on("console-message", (event) => {
          if (event.level !== "error" || problems.length >= MAX_PROBLEMS) return;
          // A page can print anything, at any length.
          const text = event.message.slice(0, 2_000);
          // An address its lobby.json names is switched off here, as it is until the person allows it.
          if ((app.network ?? []).some((host) => text.includes(host))) return;
          const at = event.sourceId.startsWith(`${SCHEME}://`) ? `(${event.sourceId.replace(/^[^:]+:\/\/[^/]+\//, "").replace(/[?#].*$/, "")}, line ${event.lineNumber})` : "";
          say(`While it was open, the page reported: ${plain(text.replaceAll(`${SCHEME}://${siteOf(app.id)}/`, ""), 200)}${at === "" ? "" : ` ${plain(at, 80)}`}`);
        });
        contents.on("render-process-gone", () => say("The page stopped while it was opening."));
        const loaded = new Promise<boolean>((resolve) => {
          contents.once("did-finish-load", () => resolve(true));
          contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => { if (isMainFrame && code !== -3) resolve(false); });
          contents.once("render-process-gone", () => resolve(false));
        });
        load(contents, app);
        const opened = await within(loaded, LOAD_MS, signal);
        if (signal.aborted) return { problems: [] };
        if (opened !== true) {
          say(opened === false ? "The page didn't open." : "The page didn't finish opening in 10 seconds.");
          return { problems };
        }
        await within(new Promise(() => undefined), SETTLE_MS, signal);
        if (signal.aborted || contents.isDestroyed()) return { problems };
        // In a world of Lobby's own, where the page's scripts can't answer for it.
        const shows = await within(contents.executeJavaScriptInIsolatedWorld(999, [{ code: SHOWS }]).catch(() => undefined), PICTURE_MS, signal);
        if (shows === false) say("The page is empty when it opens.");
        else if (shows === undefined) say("The page doesn't answer once it is open.");
        const image = shows === undefined ? undefined : await within(contents.capturePage(undefined, { stayHidden: true }).catch(() => undefined), PICTURE_MS, signal);
        return image === undefined || image.isEmpty() ? { problems } : { problems, picture: image.resize({ width: SIZE.width }).toPNG() };
      } finally {
        if (!window.isDestroyed()) window.destroy();
      }
    },

    open(key, app) {
      const there = windows.get(key);
      if (there !== undefined && !there.isDestroyed()) {
        if (there.isMinimized()) there.restore();
        there.show();
        return true;
      }
      const window = new BrowserWindow({ ...SIZE, minWidth: 360, minHeight: 320, show: false, backgroundColor: background(),
        title: `Trying ${plain(app.name, 60)}: nothing is kept`, webPreferences: preferences(app) });
      windows.set(key, window);
      window.setMenuBarVisibility(false);
      window.on("closed", () => {
        if (windows.get(key) === window) windows.delete(key);
      });
      // The page's own title never takes the place of Lobby's, which says what this window is.
      window.on("page-title-updated", (event) => event.preventDefault());
      answer(window.webContents, app);
      if (deps.quiet) window.showInactive();
      else window.show();
      load(window.webContents, app);
      return true;
    },

    closeAll(key) {
      for (const [k, window] of [...windows]) if ((key === undefined || k === key) && !window.isDestroyed()) window.destroy();
    },
  };
}

// The promise's answer, or undefined after `ms` or a stop.
function within<T>(work: Promise<T>, ms: number, signal: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve) => {
    const end = (value: T | undefined) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve(value);
    };
    const stop = () => end(undefined);
    const timer = setTimeout(stop, ms);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(end, stop);
  });
}
