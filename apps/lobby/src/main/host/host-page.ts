// The page nobody sees that runs a microapp's host.js for one shared session (stage 4 decision 5). It is built as a
// background page is: the one sandboxed preload, a view attached to no window, new windows denied, the guard that
// holds it to its site, and an identity recorded from its first document. Its document is Lobby's fixed host.html,
// served under the microapp's own policy with no full-page mark, so its origin is opaque. It is the same caller as
// the microapp's page and gets nothing more: no camera, no microphone and no tool registration, since those are
// given only to a full page and to a widget or background page. One more argument tells the preload it is a host
// page, and the main process accepts a host-only call only from a frame sessionOf knows. The page lives exactly as
// long as its session: stop, a crash and the microapp's removal each destroy it.
import { WebContentsView, type WebFrameMain } from "electron";
import { LOBBY_HOST_STARTED } from "../../shared/ipc";
import { siteOf, type MicroappRegistry } from "../microapps/registry";
import type { HostRunner } from "../sessions/service";
import type { SessionId } from "../sessions/wire";
import { handleFrameFor, type Caller, type CallerCheck } from "./callers";
import { HOST_PAGE, SCHEME } from "./scheme";
import { guard } from "./surfaces";

const LEFT = -33;           // ERR_NETWORK_ACCESS_REVOKED: the page tried to go to an address not on its list (scheme.ts)

export const HOST_ARGUMENT = "--lobby-surface=host";

// Fixed words: none carries anything from the page.
const NOT_STARTED = "This microapp's host.js could not start.";
const CRASHED = "This microapp's host.js stopped unexpectedly, so the session ended.";
const REMOVED = "This microapp was removed, so the session ended.";
const NOT_ALLOWED = "This call is not allowed from this page.";

type Started = { ok: true } | { ok: false; reason: string };

export interface HostPages extends HostRunner {
  microappOf(frame: WebFrameMain | null): string | undefined;
  sessionOf(frame: WebFrameMain | null): SessionId | undefined;      // only a host page's own main frame has one
  processes(): Map<number, string>;                                  // for the usage numbers
  frames(): WebFrameMain[];                                          // each live host page's recorded main frame
  removed(id: string): void;                                         // the microapp was removed: its host page goes
  onGone(cb: (session: SessionId, reason: string) => void): () => void;
  ran(session: SessionId, ok: boolean): void;                        // the page's start signal, from handleHostCalls only
}

// A host page. Its main frame is recorded at its first document only. starting is set while start waits for the
// page's signal.
interface HostPage {
  id: string;
  session: SessionId;
  view: WebContentsView;
  recorded: { node: number; token: string } | undefined;
  committed: boolean;
  starting: { resolve(r: Started): void; timer: ReturnType<typeof setTimeout> } | undefined;
}

export function createHostPages(deps: { registry: MicroappRegistry; preload: string; loadTimeoutMs: number }): HostPages {
  const { registry, preload, loadTimeoutMs } = deps;
  const pages = new Map<SessionId, HostPage>();
  const listeners = new Set<(session: SessionId, reason: string) => void>();

  // Ends a page: its contents and so its process, and its record. A start still waiting is refused.
  const destroy = (page: HostPage) => {
    const starting = page.starting;
    page.starting = undefined;
    if (starting !== undefined) clearTimeout(starting.timer);
    if (pages.get(page.session) === page) pages.delete(page.session);
    const contents = page.view.webContents;
    if (!contents.isDestroyed()) contents.close();
    starting?.resolve({ ok: false, reason: NOT_STARTED });
  };

  // A page that has started and goes: destroyed, and every listener told, so its session ends.
  const gone = (page: HostPage, reason: string) => {
    const started = page.starting === undefined;
    destroy(page);
    if (!started) return;
    for (const cb of [...listeners]) {
      try {
        cb(page.session, reason);
      } catch {
        // One listener's failure stops neither the others nor the page's end.
      }
    }
  };

  const isRecorded = (page: HostPage, frame: WebFrameMain): boolean => {
    const r = page.recorded;
    return r !== undefined && r.node === frame.frameTreeNodeId && r.token === frame.frameToken;
  };

  const pageOf = (frame: WebFrameMain | null): HostPage | undefined => {
    if (frame === null) return undefined;
    try {
      for (const page of pages.values()) if (isRecorded(page, frame)) return page;
    } catch {
      // A frame that is gone names none.
    }
    return undefined;
  };

  return {
    start(microapp, session) {
      const m = registry.get(microapp);
      if (m === undefined || !(m.declared ?? []).includes("shared-sessions") || pages.has(session)) {
        return Promise.resolve({ ok: false, reason: NOT_STARTED });
      }
      // A view attached to no window is a hidden page, whose timers Chromium slows to one a second, then one a minute
      // after five minutes. host.js runs a session's clock on its timers, so they run at full speed.
      const view = new WebContentsView({
        webPreferences: {
          preload, sandbox: true, contextIsolation: true, nodeIntegration: false, additionalArguments: [HOST_ARGUMENT], backgroundThrottling: false,
        },
      });
      const page: HostPage = { id: microapp, session, view, recorded: undefined, committed: false, starting: undefined };
      const started = new Promise<Started>((resolve) => {
        page.starting = { resolve, timer: setTimeout(() => destroy(page), loadTimeoutMs) };
      });
      pages.set(session, page);
      const contents = view.webContents;
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      guard(contents, `${SCHEME}://${siteOf(microapp)}`);
      // The first document to commit after the load below is the host document; a later one is never recorded over
      // it. One that is not served whole ends the start.
      contents.on("did-frame-navigate", (_event, _url, code, _status, isMainFrame) => {
        if (!isMainFrame || page.committed) return;
        page.committed = true;
        if (code !== 200) {
          destroy(page);
          return;
        }
        try {
          const frame = contents.mainFrame;
          page.recorded = { node: frame.frameTreeNodeId, token: frame.frameToken };
        } catch {
          // A frame that is gone records nothing.
        }
      });
      // A host page that tries to leave its site is replaced by the engine's error page (ADR 0110): it has stopped.
      contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
        if (!isMainFrame) return;
        if (page.starting !== undefined) destroy(page);
        else if (code === LEFT && pages.get(session) === page) gone(page, CRASHED);
      });
      contents.on("render-process-gone", () => {
        if (pages.get(session) === page) gone(page, CRASHED);
      });
      contents.loadURL(`${SCHEME}://${siteOf(microapp)}${HOST_PAGE}`).catch(() => {
        if (page.starting !== undefined) destroy(page);
      });
      return started;
    },

    stop(session) {
      const page = pages.get(session);
      if (page !== undefined) destroy(page);
    },

    ran(session, ok) {
      const page = pages.get(session);
      const starting = page?.starting;
      if (page === undefined || starting === undefined) return;
      if (!ok) {
        destroy(page);
        return;
      }
      clearTimeout(starting.timer);
      page.starting = undefined;
      starting.resolve({ ok: true });
    },

    removed(id) {
      for (const page of [...pages.values()]) if (page.id === id) gone(page, REMOVED);
    },

    onGone(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },

    microappOf: (frame) => pageOf(frame)?.id,
    sessionOf: (frame) => pageOf(frame)?.session,

    processes() {
      const map = new Map<number, string>();
      for (const page of pages.values()) {
        const contents = page.view.webContents;
        if (!contents.isDestroyed()) map.set(contents.getOSProcessId(), page.id);
      }
      return map;
    },

    frames() {
      const frames: WebFrameMain[] = [];
      for (const page of pages.values()) {
        try {
          const contents = page.view.webContents;
          if (contents.isDestroyed()) continue;
          const frame = contents.mainFrame;
          if (isRecorded(page, frame)) frames.push(frame);
        } catch {
          // A frame that is gone is not listed.
        }
      }
      return frames;
    },
  };
}

// The one way a host-only call is registered: a microapp channel that is also refused unless the frame is a host
// page's own, and that hands fn the session that frame runs.
export function handleForHost(channel: string, check: CallerCheck, pages: Pick<HostPages, "sessionOf">,
  fn: (session: SessionId, caller: Extract<Caller, { kind: "microapp" }>, ...args: unknown[]) => unknown): void {
  handleFrameFor("microapp", channel, check, (caller, frame, ...args) => {
    const session = pages.sessionOf(frame);
    if (session === undefined) throw new Error(NOT_ALLOWED);
    return fn(session, caller, ...args);
  });
}

// Every host-only call. In this task that is the page's start signal: whether host.js ran without an error.
export function handleHostCalls(check: CallerCheck, pages: HostPages): void {
  handleForHost(LOBBY_HOST_STARTED, check, pages, (session, _caller, ok) => pages.ran(session, ok === true));
}
