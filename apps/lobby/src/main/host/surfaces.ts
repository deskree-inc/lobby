// A microapp's full page: a view of its own, inside Lobby's window below the board's strip, or moved, never
// reloaded, into a window of its own. It gets what a widget gets: the one sandboxed preload, an opaque origin
// from its site's policy, a guard that holds it to its site, and an identity recorded from its first document.
// The one difference: its load carries a full-page mark, so the page of a microapp that declares the
// camera or the microphone gets its own site as its origin (decision 16).
import { join } from "node:path";
import { BrowserWindow, Menu, WebContentsView, type MenuItemConstructorOptions, type WebContents, type WebFrameMain } from "electron";
import type { CommandName, Result, Surfaces, Where } from "../commands";
import { siteOf, type MicroappRegistry } from "../microapps/registry";
import { FULL_PAGE_HEADER, fullPageMark, SCHEME } from "./scheme";

export interface SurfaceHost extends Surfaces {
  microappOf(frame: WebFrameMain | null): string | undefined;   // a full page's main frame, by its recorded token
  current(): { id: string; name: string } | null;               // the one open inside
  onChange(cb: () => void): () => void;
  popUpMenu(): void;                                            // the macOS menu of the one open inside
  processes(): Map<number, string>;                             // operating-system process id to microapp id, for Task 30
}

// An open page. Its main frame is recorded at its first document only.
interface Page {
  id: string;
  view: WebContentsView;
  outside: BrowserWindow | undefined;
  recorded: { node: number; token: string } | undefined;
  committed: boolean;
}

const OUTSIDE_SIZE = { width: 900, height: 670 };

export function createSurfaces(deps: {
  window: BrowserWindow;
  registry: MicroappRegistry;
  headerHeight: number;
  run: (name: CommandName, input?: unknown) => Promise<Result<unknown>>;
  quiet: boolean;                                          // the end-to-end tests' quiet mode: windows show without focus
}): SurfaceHost {
  const { window, registry, headerHeight, run, quiet } = deps;
  const pages = new Map<string, Page>();
  let inside: string | undefined;
  const outsideOrder: string[] = [];                       // pages outside, the most recently moved or opened last
  const listeners = new Set<() => void>();

  const fitInside = () => {
    const page = inside === undefined ? undefined : pages.get(inside);
    if (!page || window.isDestroyed()) return;
    const [width = 0, height = 0] = window.getContentSize();
    page.view.setBounds({ x: 0, y: headerHeight, width, height: Math.max(0, height - headerHeight) });
  };
  window.on("resize", fitInside);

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
    const template: MenuItemConstructorOptions[] = [
      { role: "appMenu" }, { role: "fileMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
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
  const detach = (page: Page) => {
    if (inside === page.id) {
      inside = undefined;
      if (!window.isDestroyed()) window.contentView.removeChildView(page.view);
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

  // Ends a page: its view, its window, its contents and so its process, and its record.
  const destroy = (id: string) => {
    const page = pages.get(id);
    if (!page) return;
    pages.delete(id);
    detach(page);
    const contents = page.view.webContents;
    if (!contents.isDestroyed()) contents.close();
  };

  const placeInside = (page: Page) => {
    if (inside !== undefined && inside !== page.id) destroy(inside);
    detach(page);
    inside = page.id;
    // Lowest of the window's views, just above the board: a view Lobby shows over everything, such as the
    // settings view, stays above it whichever opened first.
    window.contentView.addChildView(page.view, 0);
    fitInside();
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

  const create = (id: string, file: string): Page => {
    const view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, "../preload/lobby.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const page: Page = { id, view, outside: undefined, recorded: undefined, committed: false };
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    guard(contents, `${SCHEME}://${siteOf(id)}`);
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
    pages.set(id, page);
    const path = file.split("/").map(encodeURIComponent).join("/");
    contents.loadURL(`${SCHEME}://${siteOf(id)}/${path}`, { extraHeaders: `${FULL_PAGE_HEADER}: ${fullPageMark()}` }).catch(() => undefined);
    return page;
  };

  // Every page this host holds ends with Lobby's window.
  window.on("closed", () => {
    if (pages.size === 0) return;
    for (const id of [...pages.keys()]) destroy(id);
    changed();
  });

  const where = (id: string): "no" | Where => {
    if (!pages.has(id)) return "no";
    return inside === id ? "inside" : "outside";
  };

  setApplicationMenu();

  return {
    where,

    async open(id, to) {
      const m = registry.get(id);
      if (!m || m.page === undefined) throw new Error("That microapp has no page.");
      const page = pages.get(id);
      if (page) {
        if (where(id) === to) return;
        if (to === "inside") placeInside(page);
        else placeOutside(page, m.name);
      } else {
        const created = create(id, m.page);
        if (to === "inside") placeInside(created);
        else placeOutside(created, m.name);
      }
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
      try {
        for (const page of pages.values()) {
          const r = page.recorded;
          if (r !== undefined && r.node === frame.frameTreeNodeId && r.token === frame.frameToken) return page.id;
        }
      } catch {
        // A frame that is gone names none.
      }
      return undefined;
    },

    current() {
      if (inside === undefined) return null;
      const m = registry.get(inside);
      return m ? { id: m.id, name: m.name } : null;
    },

    onChange(cb) {
      const own = () => cb();
      listeners.add(own);
      return () => { listeners.delete(own); };
    },

    popUpMenu() {
      const id = inside;
      if (id === undefined || window.isDestroyed()) return;
      Menu.buildFromTemplate([
        { label: "Open in its own window", click: () => void run("open_microapp", { id, where: "outside" }) },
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
