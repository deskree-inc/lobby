// A microapp's page loaded unseen for a tool call, when neither its full page nor its widget is open (decision 12).
// It gets what a full page gets: the one sandboxed preload, an opaque origin from its site's policy (its load carries
// no full-page mark, so it is opaque even when its microapp declares the camera or the microphone), the same guard
// that holds it to its site, and an identity recorded from its first document. Its view is attached to no window.
// It waits at most registerTimeoutMs for a registration (decision 27), and lives only while a call waits on it, or
// while its microapp is in a shared session (ADR 0068): then it is kept loaded, registered or not, so what the session
// sends reaches the microapp with no widget or page open.
import { WebContentsView, type WebFrameMain } from "electron";
import { siteOf, type MicroappRegistry } from "../microapps/registry";
import { SCHEME } from "./scheme";
import { guard } from "./surfaces";

export interface BackgroundPages {
  frame(id: string): Promise<WebFrameMain | undefined>;      // loads, waits for a registration, gives the frame
  done(id: string): void;                                    // destroys it once no call is waiting and it is not kept
  keep(id: string): void;                                    // loads it, if it is not, and keeps it until a release: a session, a wake
  release(id: string): void;                                 // ends one keep: destroyed once no keep is held and no call waits on it
  processes(): Map<number, string>;
  microappOf(frame: WebFrameMain | null): string | undefined; // a background page's main frame, by its recorded node and token
  frames(): WebFrameMain[];                                  // each live page's recorded main frame
  registered(frame: WebFrameMain): void;                     // a registration from that frame was accepted: ends the wait
}

// A loaded page. Its main frame is recorded at its first document only, and it is given out once it registers.
interface Background {
  id: string;
  view: WebContentsView;
  recorded: { node: number; token: string } | undefined;
  committed: boolean;
  waiting: number;                                           // frame calls given this page and not yet done
  kept: number;                                              // keeps held: a shared session, a wake (ADR 0068)
  registeredOnce: boolean;
  ready: Promise<WebFrameMain | undefined>;
  settle(frame: WebFrameMain | undefined): void;
  timer: ReturnType<typeof setTimeout> | undefined;          // set only while the load waits for a registration
}

export function createBackgroundPages(deps: { registry: MicroappRegistry; preload: string; registerTimeoutMs: number }): BackgroundPages {
  const { registry, preload, registerTimeoutMs } = deps;
  const pages = new Map<string, Background>();

  // Ends a page: its timer, its contents and so its process, and its record.
  const destroy = (page: Background) => {
    if (page.timer !== undefined) clearTimeout(page.timer);
    page.timer = undefined;
    if (pages.get(page.id) === page) pages.delete(page.id);
    const contents = page.view.webContents;
    if (!contents.isDestroyed()) contents.close();
  };

  const create = (id: string, file: string): Background => {
    const view = new WebContentsView({
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    let settle: (frame: WebFrameMain | undefined) => void = () => undefined;
    const ready = new Promise<WebFrameMain | undefined>((resolve) => { settle = resolve; });
    const page: Background = { id, view, recorded: undefined, committed: false, waiting: 0, kept: 0, registeredOnce: false, ready, settle, timer: undefined };
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    guard(contents, `${SCHEME}://${siteOf(id)}`);
    // The first document to commit after the load below is the page loaded for this id; a later one is never
    // recorded over it.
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
    contents.loadURL(`${SCHEME}://${siteOf(id)}/${path}`).catch(() => undefined);
    return page;
  };

  // Every call waiting on a page that never registers is refused at once, and the page ends with them, unless it is
  // kept: then it stays, and the next call waits on it afresh.
  const waitForRegistration = (page: Background) => {
    if (page.timer !== undefined || page.registeredOnce) return;
    page.timer = setTimeout(() => {
      page.timer = undefined;
      page.settle(undefined);
      if (page.kept === 0) {
        destroy(page);
        return;
      }
      page.ready = new Promise<WebFrameMain | undefined>((resolve) => { page.settle = resolve; });
      page.waiting = 0;
    }, registerTimeoutMs);
  };

  const fileOf = (id: string): string | undefined => {
    const m = registry.get(id);
    return m?.page ?? m?.widget?.file;
  };

  const isRecorded = (page: Background, frame: WebFrameMain): boolean => {
    const r = page.recorded;
    return r !== undefined && r.node === frame.frameTreeNodeId && r.token === frame.frameToken;
  };

  return {
    frame(id) {
      const file = fileOf(id);
      if (file === undefined) return Promise.resolve(undefined);
      // A page that is loading or registered already is shared: one load and one process.
      const page = pages.get(id) ?? create(id, file);
      page.waiting += 1;
      waitForRegistration(page);
      return page.ready;
    },

    done(id) {
      const page = pages.get(id);
      if (page === undefined || page.waiting === 0) return;
      page.waiting -= 1;
      if (page.waiting === 0 && page.kept === 0) destroy(page);
    },

    keep(id) {
      const file = fileOf(id);
      if (file === undefined) return;
      const page = pages.get(id) ?? create(id, file);
      page.kept += 1;
    },

    release(id) {
      const page = pages.get(id);
      if (page === undefined || page.kept === 0) return;
      page.kept -= 1;
      if (page.waiting === 0 && page.kept === 0) destroy(page);
    },

    processes() {
      const map = new Map<number, string>();
      for (const page of pages.values()) {
        const contents = page.view.webContents;
        if (!contents.isDestroyed()) map.set(contents.getOSProcessId(), page.id);
      }
      return map;
    },

    microappOf(frame) {
      if (frame === null) return undefined;
      try {
        for (const page of pages.values()) if (isRecorded(page, frame)) return page.id;
      } catch {
        // A frame that is gone names none.
      }
      return undefined;
    },

    frames() {
      const list: WebFrameMain[] = [];
      for (const page of pages.values()) {
        try {
          const contents = page.view.webContents;
          if (contents.isDestroyed()) continue;
          const frame = contents.mainFrame;
          if (isRecorded(page, frame)) list.push(frame);
        } catch {
          // A page that is gone gives no frame.
        }
      }
      return list;
    },

    registered(frame) {
      try {
        for (const page of pages.values()) {
          if (!isRecorded(page, frame)) continue;
          page.registeredOnce = true;
          if (page.timer !== undefined) clearTimeout(page.timer);
          page.timer = undefined;
          page.settle(frame);
        }
      } catch {
        // A frame that is gone ends no wait.
      }
    },
  };
}
