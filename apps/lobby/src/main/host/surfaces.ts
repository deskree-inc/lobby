// A microapp's full page: a view of its own, inside Lobby's window below the board's strip, or moved, never
// reloaded, into a window of its own. It gets what a widget gets: the one sandboxed preload, an opaque origin
// from its site's policy, a guard that holds it to its site, and an identity recorded from its first document.
// The one difference: its load carries a full-page mark, so the page of a microapp that declares the
// camera or the microphone gets its own site as its origin (decision 16).
import { join } from "node:path";
import { app, BrowserWindow, Menu, WebContentsView, webContents, type MenuItemConstructorOptions, type WebContents, type WebFrameMain } from "electron";
import type { CommandName, Result, Surfaces, Where } from "../commands";
import { siteOf, type MicroappRegistry } from "../microapps/registry";
import { LOBBY_TRACKPAD } from "../../shared/ipc";
import type { TrackpadMoment } from "../../shared/library";
import { FULL_PAGE_HEADER, fullPageMark, SCHEME } from "./scheme";

export interface SurfaceHost extends Surfaces {
  microappOf(frame: WebFrameMain | null): string | undefined;   // a full page's main frame, by its recorded token
  isClosing(frame: WebFrameMain): boolean;                      // a page closed and still running its unload handlers
  current(): OpenInside;                                        // the pages open inside, in tab order, and which is in front
  outside(): string[];                                          // the pages open in a window of their own, the most recently moved out last
  showHome(): void;                                             // puts Home in front, keeping every page open
  moveTab(id: string, to: number): void;                        // a tab (or a split pair, by either id) dragged to another place
  splitHover(id: string, x: number | null, y: number): Electron.Rectangle | null;   // a tab dragged over the page: shown as it would leave it
  splitDrop(id: string): void;                                  // let go there: it and the page in front share the window
  separate(id: string): void;                                   // a split pair back to two tabs
  swapSides(id: string): void;                                  // a split pair's two halves change sides
  setSplitRatio(ratio: number): void;                           // the divider of the pair in front, dragged
  openBehind(id: string): Promise<void>;                        // opens a page inside with its tab, leaving the front as it is
  onChange(cb: () => void): () => void;
  popUpMenu(id: string): void;                                  // the macOS menu of a page open inside
  processes(): Map<number, string>;                             // operating-system process id to microapp id, for Task 30
  reload(id: string): boolean;                                  // Lobby's own reload of the page open for this id; false when none is
  reloadPage(contents: Electron.WebContents): boolean;          // Lobby's own reload of a full page; false when contents is none of its pages
}

// What the board's tabs show: every page open inside, in tab order, and the one in front of the board, or null while
// Home is in front. Two pages that share the window are a pair: next to each other, marked left and right, with the
// left one's share of the width; in front together whenever either is.
export interface OpenInside {
  tabs: { id: string; name: string; split?: "left" | "right"; ratio?: number }[];
  front: string | null;
}

// A split: two pages side by side, the left one's tab just before the right one's. The divider is a gap between them
// where the board shows through, and the board's handle for it sits in that gap.
interface Pair { left: string; right: string; ratio: number }
const DIVIDER = 1;          // the gap between the two halves, in px: the board draws the divider line in it
const MIN_HALF = 320;       // the narrowest either half may be
const ZONE_INSET = 8;       // the drop highlight's inset from the half it shows
// The divider's grab strip: 8 px wide, its line 3 px from its left edge, over the 1 px gap between the halves.
const GRIP = 8;
const GRIP_LINE = 3;
const GRIP_PAGE = `<!doctype html><meta charset="utf-8"><style>
html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; cursor: col-resize; user-select: none; }
.l { position: absolute; top: 0; bottom: 0; left: ${GRIP_LINE}px; width: 1px; background: rgba(255, 255, 255, .2); opacity: 0; transition: opacity .2s; }
html:hover .l, html:active .l { opacity: 1; }
</style><div class="l"></div>`;

// The tint's page: a clear page holding one box, placed by the main process. Its blue is --lobby-color-info.
const TINT_PAGE = `<!doctype html><meta charset="utf-8"><style>
html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; }
.z { position: absolute; box-sizing: border-box; border: 1px solid rgba(116, 147, 255, .7); border-radius: 12px;
  background: rgba(116, 147, 255, .2); opacity: 0; transform: scale(.97);
  transition: left 280ms cubic-bezier(.16, 1, .3, 1), top 280ms cubic-bezier(.16, 1, .3, 1), width 280ms cubic-bezier(.16, 1, .3, 1),
    height 280ms cubic-bezier(.16, 1, .3, 1), transform 280ms cubic-bezier(.16, 1, .3, 1), opacity 180ms; }
.z.on { opacity: 1; transform: none; }
@media (prefers-reduced-motion: reduce) { .z { transition: none; } }
</style><div class="z"></div><script>
const z = document.querySelector(".z");
window.place = (x, y, w, h, arriving) => {
  if (arriving) { z.classList.remove("on"); z.style.transition = "none"; }
  Object.assign(z.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
  if (arriving) { void z.offsetWidth; z.style.transition = ""; }
  z.classList.add("on");
};
window.clear = () => z.classList.remove("on");
</script>`;

// An open page. Its main frame is recorded at its first document only.
interface Page {
  id: string;
  view: WebContentsView;
  outside: BrowserWindow | undefined;
  recorded: { node: number; token: string } | undefined;
  committed: boolean;
  url: string;                                                  // the page Lobby loads for this id, and loads again on Reload
  leftAt: number;                                               // when it last tried to leave its site and was loaded again
}

const OUTSIDE_SIZE = { width: 900, height: 670 };
const LEFT = -33;           // ERR_NETWORK_ACCESS_REVOKED: a page tried to go to an address not on its list (scheme.ts)
const LEFT_AGAIN_MS = 10_000;   // a page that leaves again this soon keeps the engine's error page, so none loads for ever
const CLOSE_MS = 1000;      // how long a closing page has to run its unload handlers before it is closed outright

export function createSurfaces(deps: {
  window: BrowserWindow;
  registry: MicroappRegistry;
  headerHeight: number;
  run: (name: CommandName, input?: unknown) => Promise<Result<unknown>>;
  quiet: boolean;                                          // the end-to-end tests' quiet mode: windows show without focus
  animate?: boolean;                                       // pages glide when a drag rearranges them; off in unit tests
  // View > Reload (Cmd+R) on the contents in front: Lobby's own reload for Home, so the new Home is answered (decision
  // 22); a page's own reload for any other
  reload?: (contents: WebContents) => void;
  // Calls back with "touch", "lift", "glide" or "glide-end" as a two-finger scroll anywhere in Lobby goes through
  // them (the native add-on's watchScrollPhases). Absent where there is no add-on.
  scrollPhases?: (cb: (phase: string) => void) => void;
}): SurfaceHost {
  const { window, registry, headerHeight, run, quiet } = deps;
  // The add-on reports a two-finger scroll's touch, lift and glide for all of Lobby, with no word on where. Each goes
  // only to the full page that scroll's own wheel events reached: a touch clears the page, the scroll's next wheel
  // event over a full page names it and tells it of the touch, and the rest follow to that page. A scroll over the
  // board, settings or a widget names no page, so no microapp hears of it (ADR 0059).
  const scroll: { over: WebContents | undefined; touched: boolean } = { over: undefined, touched: false };
  const scrollOver = (contents: WebContents): void => {
    if (scroll.over === contents) return;
    scroll.over = contents;
    if (scroll.touched) contents.send(LOBBY_TRACKPAD, "touch" satisfies TrackpadMoment);
    scroll.touched = false;
  };
  deps.scrollPhases?.((phase) => {
    if (phase === "touch") {
      scroll.over = undefined;
      scroll.touched = true;
    } else if ((phase === "lift" || phase === "glide" || phase === "glide-end") && scroll.over && !scroll.over.isDestroyed()) {
      scroll.over.send(LOBBY_TRACKPAD, phase satisfies TrackpadMoment);
    }
  });
  const pages = new Map<string, Page>();
  const closing = new Set<Page>();   // pages closed but still running their unload handlers
  const inside: string[] = [];                             // pages open inside, in tab order
  const pairs: Pair[] = [];                                // split pairs among them
  let front: string | undefined;                           // the one in front of the board; none while Home is
  const outsideOrder: string[] = [];                       // pages outside, the most recently moved or opened last
  const listeners = new Set<() => void>();

  const pairOf = (id: string | undefined) => (id === undefined ? undefined : pairs.find((p) => p.left === id || p.right === id));
  // The tabs as the strip holds them: a single page, or a pair as one entry, left then right.
  const entries = (): string[][] => {
    const out: string[][] = [];
    for (let k = 0; k < inside.length; k++) {
      const pair = pairOf(inside[k]);
      if (pair && pair.left === inside[k] && inside[k + 1] === pair.right) {
        out.push([pair.left, pair.right]);
        k++;
      } else out.push([inside[k]!]);
    }
    return out;
  };
  const unpair = (pair: Pair) => {
    const at = pairs.indexOf(pair);
    if (at >= 0) pairs.splice(at, 1);
  };
  const clampRatio = (ratio: number) => {
    const [width = 0] = window.isDestroyed() ? [] : window.getContentSize();
    if (width < MIN_HALF * 2 + DIVIDER) return 0.5;
    const lo = (MIN_HALF + DIVIDER / 2) / width;
    return Math.min(1 - lo, Math.max(lo, ratio));
  };
  // Where the two halves of a pair sit, in the window's content.
  const halves = (pair: Pair) => {
    const [width = 0, height = 0] = window.getContentSize();
    const h = Math.max(0, height - headerHeight);
    const split = Math.round(width * clampRatio(pair.ratio));
    return {
      left: { x: 0, y: headerHeight, width: Math.max(0, split - Math.floor(DIVIDER / 2)), height: h },
      right: { x: split - Math.floor(DIVIDER / 2) + DIVIDER, y: headerHeight, width: Math.max(0, width - split + Math.floor(DIVIDER / 2) - DIVIDER), height: h },
    };
  };

  // A page put in its place. When a drag rearranges the pages, a page already showing glides there on one curve (expo
  // out, 280 ms, the board's drop area moves on the same); the window's resizing and the divider set it at once.
  const MOVE_MS = 280;
  const gliding = new Map<WebContentsView, ReturnType<typeof setTimeout>>();
  const place = (view: WebContentsView, to: Electron.Rectangle, glide: boolean) => {
    const was = gliding.get(view);
    if (was !== undefined) {
      clearTimeout(was);
      gliding.delete(view);
    }
    if (!glide || deps.animate === false || !view.getVisible()) {
      view.setBounds(to);
      return;
    }
    const from = view.getBounds();
    const start = Date.now();
    const step = () => {
      const k = Math.min(1, (Date.now() - start) / MOVE_MS);
      const e = k === 1 ? 1 : 1 - Math.pow(2, -10 * k);
      const at = (a: number, b: number) => Math.round(a + (b - a) * e);
      view.setBounds({ x: at(from.x, to.x), y: at(from.y, to.y), width: at(from.width, to.width), height: at(from.height, to.height) });
      if (k < 1) gliding.set(view, setTimeout(step, 16));
      else gliding.delete(view);
    };
    step();
  };

  const fitInside = (glide = false) => {
    if (window.isDestroyed()) return;
    const [width = 0, height = 0] = window.getContentSize();
    const full = { x: 0, y: headerHeight, width, height: Math.max(0, height - headerHeight) };
    for (const id of inside) {
      const pair = pairOf(id);
      const view = pages.get(id)?.view;
      if (!view) continue;
      place(view, pair ? halves(pair)[pair.left === id ? "left" : "right"] : full, glide);
    }
    placeGrip();
  };

  // Only the page in front is visible, with its other half if it is one of a pair; the others stay open, hidden.
  // A page inside that can be seen: the one in front, or the other half of its split.
  const isShown = (id: string) => {
    const pair = pairOf(front);
    return id === front || (pair !== undefined && (pair.left === id || pair.right === id));
  };
  const showVisible = () => {
    for (const id of inside) pages.get(id)?.view.setVisible(isShown(id));
    placeGrip();
  };
  const showFront = () => {
    showVisible();
    const page = front === undefined ? undefined : pages.get(front);
    // In quiet mode nothing is focused: focusing a page would make Lobby the active app.
    if (quiet) return;
    if (page) page.view.webContents.focus();
    else if (!window.isDestroyed()) window.webContents.focus();
  };
  // Not `fitInside` itself: Electron passes an event, which would count as `glide` and slide every page 280 ms behind.
  window.on("resize", () => fitInside());

  // A window coming back to the front (from another app, another Space or Mission Control) gets the keyboard in its
  // own page, the tab bar, whatever had it before: Space in a microapp did nothing until the page was clicked. The page
  // in this window that had the keyboard when it went to the back gets it back. One in a window of its own is left be.
  // macOS takes the keyboard from every page before the window hears it went to the back, so it is noted as it moves.
  let hadKeys: WebContents | undefined;
  let away = false;                                         // from the window going to the back until it is given back
  const ownsKeys = (wc: WebContents) => wc !== window.webContents && ![...pages.values()].some((p) => p.outside && p.view.webContents === wc);
  const hiddenPage = (wc: WebContents) => [...closing].some((p) => p.view.webContents === wc)
    || inside.some((id) => pages.get(id)?.view.webContents === wc && !isShown(id));
  const noteKeys = (wc: WebContents) => wc.on("focus", () => {
    if (away || window.isDestroyed() || !window.isFocused()) return;
    hadKeys = ownsKeys(wc) ? wc : undefined;
  });
  for (const wc of webContents.getAllWebContents()) noteKeys(wc);
  app.on("web-contents-created", (_event, wc) => noteKeys(wc));
  window.on("blur", () => { away = true; });
  window.on("focus", () => {
    away = false;
    if (quiet || !hadKeys) return;
    // Another page may have come to the front meanwhile, or this one closed: then the page in front gets the keyboard.
    if (hadKeys.isDestroyed() || hiddenPage(hadKeys)) {
      if (front !== undefined) pages.get(front)?.view.webContents.focus();
    } else if (ownsKeys(hadKeys)) hadKeys.focus();
  });

  // A tab dragged down over the pages: what letting go would do, shown by a tinted box over the part of the window it
  // would take; the pages themselves stay put until it is let go, so nothing has to lay itself out while it moves.
  // macOS draws pages above any plain view, so the box lives in a page of its own: a clear view over the pages, made
  // when a tab starts being dragged and closed a few seconds after the drag ends. Its own CSS fades the box in where
  // it lands (180 ms) and glides it between halves (280 ms, expo out), so moving it costs nothing of the pages.
  type Preview = { kind: "split"; id: string; side: "left" | "right" } | { kind: "out"; id: string };
  let preview: Preview | undefined;
  let tint: { view: WebContentsView; ready: Promise<unknown>; shown: boolean; closing?: ReturnType<typeof setTimeout> } | undefined;
  const ensureTint = () => {
    if (tint !== undefined) {
      clearTimeout(tint.closing);
      return tint;
    }
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    view.setBackgroundColor("#00000000");
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event) => event.preventDefault());
    const ready = view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(TINT_PAGE)}`).catch(() => undefined);
    tint = { view, ready, shown: false };
    return tint;
  };
  const showZone = (rect: Electron.Rectangle) => {
    if (window.isDestroyed()) return;
    const t = ensureTint();
    const arriving = !t.shown;
    if (arriving) {
      const [width = 0, height = 0] = window.getContentSize();
      t.view.setBounds({ x: 0, y: headerHeight, width, height: Math.max(0, height - headerHeight) });
      window.contentView.addChildView(t.view);
      t.shown = true;
    }
    const call = `place(${rect.x}, ${rect.y - headerHeight}, ${rect.width}, ${rect.height}, ${arriving})`;
    void t.ready.then(() => t.view.webContents.isDestroyed() ? undefined : t.view.webContents.executeJavaScript(call)).catch(() => undefined);
  };
  const hideZone = () => {
    const t = tint;
    if (t === undefined) return;
    if (t.shown) {
      t.shown = false;
      if (!window.isDestroyed()) window.contentView.removeChildView(t.view);
      void t.ready.then(() => t.view.webContents.isDestroyed() ? undefined : t.view.webContents.executeJavaScript("clear()")).catch(() => undefined);
    }
    clearTimeout(t.closing);
    t.closing = setTimeout(() => {
      if (tint !== t || t.shown) return;
      tint = undefined;
      if (!t.view.webContents.isDestroyed()) t.view.webContents.close();
    }, 3000);
  };
  // The divider's grab area. The line is 1 px, the gap the board shows between the halves, and the pages cover the rest,
  // so a clear strip 8 px wide sits over it, in a page of its own, while a split is in front: the resize cursor across
  // it, a brighter line while pointed at, and its presses and drags read here, from the page's input events, so the
  // halves follow the pointer with no call through the board. Double-click puts the line back in the middle.
  let grip: { view: WebContentsView; dragging: boolean; offset: number } | undefined;
  const placeGrip = () => {
    const pair = pairOf(front);
    if (pair === undefined || window.isDestroyed() || pages.get(pair.left)?.view === undefined) {
      if (grip !== undefined) {
        const g = grip;
        grip = undefined;
        if (!window.isDestroyed()) window.contentView.removeChildView(g.view);
        if (!g.view.webContents.isDestroyed()) g.view.webContents.close();
      }
      return;
    }
    if (grip === undefined) {
      const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      view.setBackgroundColor("#00000000");
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      view.webContents.on("will-navigate", (event) => event.preventDefault());
      const g = { view, dragging: false, offset: 0 };
      view.webContents.on("input-event", (_event, input) => {
        const p = pairOf(front);
        if (p === undefined || grip !== g) return;
        const at = (input as { x?: number }).x;
        if (input.type === "mouseDown") {
          if ((input as { clickCount?: number }).clickCount === 2) {
            p.ratio = 0.5;
            fitInside();
            changed();
            return;
          }
          // Where in the strip it was pressed, kept as it moves, so the line does not jump to the pointer.
          g.dragging = true;
          g.offset = typeof at === "number" ? GRIP_LINE - at : 0;
        } else if (input.type === "mouseUp") {
          g.dragging = false;
        } else if (input.type === "mouseMove" && g.dragging && typeof at === "number") {
          const [width = 0] = window.getContentSize();
          const next = clampRatio((view.getBounds().x + at + g.offset) / Math.max(1, width));
          if (next === p.ratio) return;
          p.ratio = next;
          fitInside();
          changed();
        }
      });
      void view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(GRIP_PAGE)}`).catch(() => undefined);
      grip = g;
    }
    // Just above the pages, so a view Lobby shows over everything (settings, the drag's tint) stays above it.
    const h = halves(pair);
    grip.view.setBounds({ x: h.left.width - GRIP_LINE, y: headerHeight, width: GRIP, height: h.left.height });
    const pageViews = window.contentView.children.filter((c) => [...pages.values()].some((pg) => pg.view === c));
    const last = pageViews.at(-1);
    const index = last === undefined ? 0 : window.contentView.children.indexOf(last) + 1;
    if (window.contentView.children[index] !== grip.view) window.contentView.addChildView(grip.view, index);
  };

  const endPreview = () => {
    preview = undefined;
    hideZone();
  };

  const fitOutside = (page: Page) => {
    const win = page.outside;
    if (!win || win.isDestroyed()) return;
    const [width = 0, height = 0] = win.getContentSize();
    page.view.setBounds({ x: 0, y: 0, width, height });
  };

  // The page that "Bring back into Lobby" acts on: the focused outside window's, or the most recent one.
  const bringBackTarget = (): string | undefined => {
    for (const id of outsideOrder) {
      const win = pages.get(id)?.outside;
      if (win && !win.isDestroyed() && win.isFocused()) return id;
    }
    return outsideOrder.at(-1);
  };

  const setApplicationMenu = () => {
    // (the View menu Electron gives, with its Reload and Force Reload made one Reload that goes through deps.reload:
    // a page reloading Home itself would leave Home's new document unanswered, so Home came back empty)
    const reload = deps.reload;
    const view: MenuItemConstructorOptions = reload
      ? {
        label: "View",
        submenu: [
          {
            label: "Reload", accelerator: "CmdOrCtrl+R",
            // (the contents with focus, else the window's own: Home, when a window shows without focus)
            click: (_item, win) => {
              const c = webContents.getFocusedWebContents() ?? (win instanceof BrowserWindow ? win.webContents : null);
              if (c) reload(c);
            },
          },
          { role: "toggleDevTools" }, { type: "separator" },
          { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" },
          { role: "togglefullscreen" },
        ],
      }
      : { role: "viewMenu" };
    const template: MenuItemConstructorOptions[] = [
      { role: "appMenu" }, { role: "fileMenu" }, { role: "editMenu" }, view, { role: "windowMenu" },
    ];
    if (outsideOrder.length > 0) {
      template.push({
        label: "Microapp",
        submenu: [{
          label: "Bring back into Lobby",
          click: () => {
            const id = bringBackTarget();
            if (id !== undefined) void run("open_microapp", { id, where: "inside" });
          },
        }],
      });
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  };

  const changed = () => {
    setApplicationMenu();
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch {
        // One listener's failure never stops the others.
      }
    }
  };

  const forgetOutside = (id: string) => {
    const at = outsideOrder.indexOf(id);
    if (at >= 0) outsideOrder.splice(at, 1);
  };

  // Takes the view out of whatever holds it. An outside window is closed without closing the page: its
  // `closed` handler acts only while the page still names that window.
  // A page in front that leaves puts its neighbour in front, as a browser's tabs do: the one before it, or the one
  // after it if it was first, or Home if it was the last.
  // One half of a pair that leaves leaves the other as a tab of its own, in front if the pair was.
  const detach = (page: Page) => {
    const at = inside.indexOf(page.id);
    if (at >= 0) {
      const pair = pairOf(page.id);
      inside.splice(at, 1);
      if (!window.isDestroyed()) window.contentView.removeChildView(page.view);
      if (pair) {
        unpair(pair);
        const other = pair.left === page.id ? pair.right : pair.left;
        if (front === page.id || front === other) front = other;
        fitInside(true);
        showFront();
      } else if (front === page.id) {
        front = inside[Math.max(0, at - 1)];
        showFront();
      }
    }
    const win = page.outside;
    if (win) {
      page.outside = undefined;
      forgetOutside(page.id);
      if (!win.isDestroyed()) {
        win.contentView.removeChildView(page.view);
        win.close();
      }
    }
  };

  // Ends a page: its view, its window, its contents and so its process, and its record. The page closes as a
  // browser tab does, running its beforeunload, unload and pagehide, so what it sends there (a shared session's
  // goodbye) still reaches Lobby: until its contents are gone it is still known by its frame. It is never asked to
  // stay, and one that has not closed within CLOSE_MS is closed outright.
  const destroy = (id: string) => {
    const page = pages.get(id);
    if (!page) return;
    pages.delete(id);
    detach(page);
    const contents = page.view.webContents;
    if (contents.isDestroyed()) return;
    closing.add(page);
    contents.once("destroyed", () => closing.delete(page));
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    contents.close({ waitForBeforeUnload: true });
    setTimeout(() => {
      closing.delete(page);
      if (!contents.isDestroyed()) contents.close();
    }, CLOSE_MS);
  };

  // A new page inside gets a tab after the others and comes to the front, unless it was opened behind; the pages
  // already open stay open.
  const placeInside = (page: Page, toFront = true) => {
    detach(page);
    inside.push(page.id);
    if (toFront) front = page.id;
    // Lowest of the window's views, just above the board: a view Lobby shows over everything, such as the
    // settings view, stays above it whichever opened first.
    window.contentView.addChildView(page.view, 0);
    fitInside();
    showFront();
  };

  const placeOutside = (page: Page, name: string) => {
    detach(page);
    const win = new BrowserWindow({
      ...OUTSIDE_SIZE,
      useContentSize: true,
      title: name,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      ...(quiet ? { show: false } : {}),
    });
    // The title is the microapp's name as plain text; the page's own <title> never changes it.
    win.on("page-title-updated", (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    page.outside = win;
    outsideOrder.push(page.id);
    win.contentView.addChildView(page.view);
    fitOutside(page);
    if (quiet) win.showInactive();
    win.on("resize", () => fitOutside(page));
    // Its close button closes the microapp. A move back inside has already let go of this window.
    win.on("closed", () => {
      if (pages.get(page.id)?.outside !== win) return;
      destroy(page.id);
      changed();
    });
  };

  // Loads the page as Lobby opened it: a new mark for its own load, and the next document to commit is recorded as
  // this id's. Reload goes through here too, so a reloaded page is answered (decision 22, as for Home).
  const load = (page: Page) => {
    page.committed = false;
    page.recorded = undefined;
    page.view.webContents.loadURL(page.url, { extraHeaders: `${FULL_PAGE_HEADER}: ${fullPageMark()}` }).catch(() => undefined);
  };

  const create = (id: string, file: string): Page => {
    const view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, "../preload/lobby.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const path = file.split("/").map(encodeURIComponent).join("/");
    const page: Page = { id, view, outside: undefined, recorded: undefined, committed: false, url: `${SCHEME}://${siteOf(id)}/${path}`, leftAt: -Infinity };
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    guard(contents, `${SCHEME}://${siteOf(id)}`);
    // A trackpad gesture reaches a page only as wheel steps: never "the fingers lifted". The page is told that, and
    // nothing with it, so what it pans or zooms can let go when the fingers do (ADR 0059). A pinch's end comes from
    // Chromium, for this page alone. A scroll's wheel events here name this page as the one the scroll is over.
    contents.on("input-event", (_event, input) => {
      if (contents.isDestroyed()) return;
      if (input.type === "gesturePinchEnd") contents.send(LOBBY_TRACKPAD, "pinch-end" satisfies TrackpadMoment);
      else if (input.type === "mouseWheel") scrollOver(contents);
    });
    // The first document to commit after the load below is the page Lobby opened for this id; a later one is
    // never recorded over it.
    contents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame) => {
      if (!isMainFrame || page.committed) return;
      page.committed = true;
      try {
        const frame = contents.mainFrame;
        page.recorded = { node: frame.frameTreeNodeId, token: frame.frameToken };
      } catch {
        // A frame that is gone records nothing.
      }
    });
    // A page that tries to leave its site is replaced by the engine's error page (ADR 0110), so Lobby loads it again.
    contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
      if (!isMainFrame || code !== LEFT || contents.isDestroyed() || pages.get(id) !== page) return;
      const now = Date.now();
      if (now - page.leftAt < LEFT_AGAIN_MS) return;
      page.leftAt = now;
      load(page);
    });
    pages.set(id, page);
    load(page);
    return page;
  };

  // Every page this host holds ends with Lobby's window.
  window.on("closed", () => {
    if (pages.size === 0) return;
    for (const id of [...pages.keys()]) destroy(id);
    changed();
  });

  // The page whose recorded document this frame holds.
  const named = (among: Iterable<Page>, frame: WebFrameMain): Page | undefined => {
    try {
      for (const page of among) {
        const r = page.recorded;
        if (r !== undefined && r.node === frame.frameTreeNodeId && r.token === frame.frameToken) return page;
      }
    } catch {
      // A frame that is gone names none.
    }
    return undefined;
  };

  const where = (id: string): "no" | Where => {
    if (!pages.has(id)) return "no";
    return inside.includes(id) ? "inside" : "outside";
  };

  setApplicationMenu();

  return {
    where,

    reload(id) {
      const page = pages.get(id);
      if (!page) return false;
      load(page);
      return true;
    },

    reloadPage(contents) {
      const page = [...pages.values()].find((p) => p.view.webContents === contents);
      if (!page) return false;
      load(page);
      return true;
    },

    async open(id, to) {
      const m = registry.get(id);
      if (!m || m.page === undefined) throw new Error("That microapp has no page.");
      const page = pages.get(id);
      if (page) {
        if (where(id) === to) {
          // Opening a page that is already inside brings it to the front, as it was.
          if (to === "inside" && front !== id) {
            front = id;
            showFront();
            changed();
          }
          return;
        }
        if (to === "inside") placeInside(page);
        else placeOutside(page, m.name);
      } else {
        const created = create(id, m.page);
        if (to === "inside") placeInside(created);
        else placeOutside(created, m.name);
      }
      changed();
    },

    // Cmd-click on Home's apps list: a tab after the others, the page loading hidden behind whatever is in front. A page
    // already open, inside or out, is left where it is.
    async openBehind(id) {
      const m = registry.get(id);
      if (!m || m.page === undefined) throw new Error("That microapp has no page.");
      if (pages.has(id)) return;
      placeInside(create(id, m.page), false);
      changed();
    },

    async close(id) {
      if (!pages.has(id)) return;
      destroy(id);
      changed();
    },

    bringForward() {
      if (window.isDestroyed()) return;
      if (!window.isVisible()) {
        if (quiet) window.showInactive();
        else window.show();
      }
      if (window.isMinimized()) window.restore();
      if (!quiet) window.focus();
    },

    microappOf(frame) {
      if (frame === null) return undefined;
      return (named(pages.values(), frame) ?? named(closing, frame))?.id;
    },

    isClosing: (frame) => named(closing, frame) !== undefined,

    current() {
      const tabs: OpenInside["tabs"] = [];
      for (const id of inside) {
        const m = registry.get(id);
        if (!m) continue;
        const pair = pairOf(id);
        tabs.push(pair ? { id: m.id, name: m.name, split: pair.left === id ? "left" : "right", ratio: clampRatio(pair.ratio) } : { id: m.id, name: m.name });
      }
      return { tabs, front: front ?? null };
    },

    outside() {
      return [...outsideOrder];
    },

    // Home in front: every page inside stays open, hidden, with its tab; opening one again shows it.
    showHome() {
      if (front === undefined || window.isDestroyed()) return;
      front = undefined;
      showFront();
      changed();
    },

    // The tab of a page open inside, dragged to another place among the tabs. Only the order changes.
    // `to` counts the strip's entries, a pair as one, and a pair moves whole.
    moveTab(id, to) {
      const list = entries();
      const from = list.findIndex((e) => e.includes(id));
      if (from < 0 || !Number.isInteger(to)) return;
      const place = Math.max(0, Math.min(list.length - 1, to));
      if (place === from) return;
      const [entry] = list.splice(from, 1);
      list.splice(place, 0, entry!);
      inside.splice(0, inside.length, ...list.flat());
      changed();
    },

    // A tab dragged down over the page in front. A single tab: the half it would take beside that page is tinted (over
    // a split, the half it would replace). A half of the split in front: the whole window is tinted, which the other
    // half would fill. Nothing happens over Home, over the dragged tab's own page, or above the pages. The board is
    // told nothing back: the tint is over the pages, where the board cannot draw.
    splitHover(id, x, y) {
      const own = pairOf(id);
      const target = front;
      if (x !== null && y < headerHeight && !window.isDestroyed()) {
        // Still over the tabs: the tint's page is made now, so it is ready by the time the pointer reaches a page.
        endPreview();
        ensureTint();
        return null;
      }
      if (x === null || window.isDestroyed() || !inside.includes(id)) {
        endPreview();
        return null;
      }
      const inset = (r: Electron.Rectangle) => ({ x: r.x + ZONE_INSET, y: r.y + ZONE_INSET, width: Math.max(0, r.width - ZONE_INSET * 2), height: Math.max(0, r.height - ZONE_INSET * 2) });
      const [width = 0, height = 0] = window.getContentSize();
      if (own) {
        if (target !== own.left && target !== own.right) {
          endPreview();
          return null;
        }
        preview = { kind: "out", id };
        const rect = inset({ x: 0, y: headerHeight, width, height: Math.max(0, height - headerHeight) });
        showZone(rect);
        return rect;
      }
      if (target === undefined || target === id) {
        endPreview();
        return null;
      }
      const pair = pairOf(target);
      const h = halves(pair ?? { left: "", right: "", ratio: 0.5 });
      const side: "left" | "right" = x < h.right.x ? "left" : "right";
      preview = { kind: "split", id, side };
      const rect = inset(h[side]);
      showZone(rect);
      return rect;
    },

    // Let go where the preview showed. A single tab takes the half beside the page in front (over a split, the half it
    // was let go on, whose page becomes a tab of its own just after the pair). A half of a split leaves it: the other
    // half stays in front, full width.
    splitDrop(id) {
      const p = preview;
      endPreview();
      const target = front;
      if (p === undefined || p.id !== id || !inside.includes(id)) return;
      if (p.kind === "out") {
        const pair = pairOf(id);
        if (pair) {
          unpair(pair);
          front = pair.left === id ? pair.right : pair.left;
        }
        fitInside(true);
        showFront();
        changed();
        return;
      }
      if (target === undefined || target === id) return;
      const side = p.side;
      const own = pairOf(id);
      if (own) unpair(own);
      inside.splice(inside.indexOf(id), 1);
      const pair = pairOf(target);
      if (pair) {
        // The pair stays together, left then right, where it was, and the page it replaced follows it.
        const replaced = pair[side];
        pair[side] = id;
        const at = Math.min(...[pair.left === id ? pair.right : pair.left, replaced].map((x) => inside.indexOf(x)));
        for (const x of [pair.left, pair.right, replaced]) {
          const k = inside.indexOf(x);
          if (k >= 0) inside.splice(k, 1);
        }
        inside.splice(at, 0, pair.left, pair.right, replaced);
      } else {
        pairs.push(side === "left" ? { left: id, right: target, ratio: 0.5 } : { left: target, right: id, ratio: 0.5 });
        const at = inside.indexOf(target);
        inside.splice(side === "left" ? at : at + 1, 0, id);
      }
      front = id;
      fitInside();
      showFront();
      changed();
    },

    separate(id) {
      const pair = pairOf(id);
      if (!pair) return;
      unpair(pair);
      if (front === pair.left || front === pair.right) front = id;
      fitInside(true);
      showFront();
      changed();
    },

    swapSides(id) {
      const pair = pairOf(id);
      if (!pair) return;
      const at = inside.indexOf(pair.left);
      [pair.left, pair.right] = [pair.right, pair.left];
      pair.ratio = 1 - pair.ratio;
      inside.splice(at, 2, pair.left, pair.right);
      fitInside(true);
      changed();
    },

    setSplitRatio(ratio) {
      const pair = pairOf(front);
      if (!pair || !Number.isFinite(ratio)) return;
      const next = clampRatio(ratio);
      if (next === pair.ratio) return;
      pair.ratio = next;
      fitInside();
      changed();
    },

    onChange(cb) {
      const own = () => cb();
      listeners.add(own);
      return () => { listeners.delete(own); };
    },

    popUpMenu(id) {
      if (!inside.includes(id) || window.isDestroyed()) return;
      // A half of a split also offers to change sides with the other half, or to go back to a tab of its own.
      const split: MenuItemConstructorOptions[] = pairOf(id)
        ? [{ label: "Swap sides", click: () => this.swapSides(id) }, { label: "Separate", click: () => this.separate(id) }, { type: "separator" }]
        : [];
      Menu.buildFromTemplate([
        ...split,
        { label: "Close", click: () => void run("close_microapp", { id }) },
      ]).popup({ window });
    },

    processes() {
      const map = new Map<number, string>();
      for (const page of pages.values()) {
        const contents = page.view.webContents;
        if (!contents.isDestroyed()) map.set(contents.getOSProcessId(), page.id);
      }
      return map;
    },
  };
}

// Any frame of a page may navigate only within its own site. The target's own address is read, never the
// address a frame reports: after a blocked navigation it may report the address it tried to reach.
export function guard(contents: WebContents, site: string): void {
  contents.on("will-frame-navigate", (event) => {
    try {
      if (event.frame === null) {
        event.preventDefault();
        return;
      }
      const target = new URL(event.url);
      if (`${target.protocol}//${target.host}` !== site) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
}
