// The page that holds direct connections (Task 96). A peer connection exists only in a page, so Lobby keeps one page of
// its own for them: a WebContentsView attached to no window, served from lobby-app://transport/, with a preload of its
// own that gives window.lobbyTransport and no window.lobby. It exists only while some session has a peer, and is
// destroyed when the last one goes; after a close from here its contents stay open at most CLOSE_BOUND_MS, so it can
// tell the other ends. Its main frame is known by its place and the token of its first document, as the settings
// view's is, and its calls are registered for the transport caller alone. The page is handed only session ids,
// participants, which end it is, a kind, signals, the discovery address and the sealed bytes given to send: never a
// key, an invitation or a plain message. Everything it sends back is checked here before it reaches on().
import { WebContentsView, type Event, type WebFrameMain } from "electron";
import type { Kind, Participant, SessionId } from "../sessions/wire";
import { callerCheck, handleFor } from "./callers";

export type Signal = { t: "offer" | "answer"; sdp: string } | { t: "candidate"; candidate: string; mid: string | null; index: number | null };
export interface Transport {
  connect(session: SessionId, peer: Participant, as: "caller" | "callee"): void;
  signal(session: SessionId, peer: Participant, s: Signal): void;              // what the other end sent
  send(session: SessionId, peer: Participant, kind: Kind, sealed: Uint8Array): boolean;   // false when not direct
  close(session: SessionId, peer?: Participant): void;
  on(e: {
    signal(session: SessionId, peer: Participant, s: Signal): void;            // to pass to the other end
    data(session: SessionId, peer: Participant, kind: Kind, sealed: Uint8Array): void;
    state(session: SessionId, peer: Participant, s: "direct" | "failed" | "closed"): void;
  }): void;
}

const TRANSPORT_URL = "lobby-app://transport/";
// The largest sealed message the page may hand back, the relay's own limit for one message (decision 2), and the
// longest text in a signal.
const MAX_SEALED_BYTES = 65_536;
const MAX_SIGNAL_CHARS = 65_536;
// Signals for one peer held while the page loads. The other end chooses how many it sends, so past this they are
// dropped rather than held.
const MAX_HELD_SIGNALS = 64;
// How long the page has, after a close of its last peer from here, to tell the other ends before its contents are
// closed. Closed in the same turn, its process could end before its peer connections sent their close, and the other
// end saw its connection fail some 15 s later rather than close. The close goes out within 13 ms even on a loaded
// machine. This is a bound, not a wait for an answer, and it stays well under the 5 s a test polls for.
export const CLOSE_BOUND_MS = 500;

type Events = Parameters<Transport["on"]>[0];
interface Peer { direct: boolean; held: number }
// The page while it exists: its view, its main frame once recorded, and the calls held until it says it is ready.
interface Page {
  view: WebContentsView;
  recorded: { node: number; token: string } | undefined;
  ready: boolean;
  held: { channel: string; args: unknown[] }[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const hasExactly = (o: object, keys: string[]) => {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
};
const isText = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_SIGNAL_CHARS;
const isKind = (v: unknown): v is Kind => v === "reliable" || v === "fast";

function isSignal(v: unknown): v is Signal {
  if (!isObject(v)) return false;
  if (v.t === "offer" || v.t === "answer") return hasExactly(v, ["t", "sdp"]) && isText(v.sdp);
  if (v.t !== "candidate" || !hasExactly(v, ["t", "candidate", "mid", "index"])) return false;
  return isText(v.candidate) && (v.mid === null || isText(v.mid))
    && (v.index === null || (Number.isInteger(v.index) && (v.index as number) >= 0 && (v.index as number) <= 0xffff));
}

export function createTransport(deps: { preload: string; discovery(): string | undefined }): Transport {
  const peers = new Map<SessionId, Map<Participant, Peer>>();
  let page: Page | undefined;
  let events: Events | undefined;

  function isTransport(frame: WebFrameMain): boolean {
    const recorded = page?.recorded;
    if (recorded === undefined) return false;
    try {
      return frame.frameTreeNodeId === recorded.node && frame.frameToken === recorded.token;
    } catch {
      return false;
    }
  }

  const peerOf = (session: unknown, peer: unknown): Peer | undefined =>
    typeof session === "string" && typeof peer === "number" ? peers.get(session)?.get(peer) : undefined;

  // Sent to the page's own main frame only, and only once that frame is the one recorded.
  function sendNow(channel: string, args: unknown[]): void {
    const contents = page?.view.webContents;
    if (contents === undefined || contents.isDestroyed()) return;
    const main = contents.mainFrame;
    if (isTransport(main)) main.send(channel, ...args);
  }

  function deliver(channel: string, ...args: unknown[]): void {
    if (page === undefined) return;
    if (page.ready) sendNow(channel, args);
    else page.held.push({ channel, args });
  }

  // Ends the page: its contents and so its process, at once or after bound ms. From now on it is no caller, is handed
  // nothing and reports nothing, and a connect makes a new one. Removing it from no window is not needed; it was never
  // in one. A view already torn down has no contents left to close.
  function destroy(bound = 0): void {
    const contents = page?.view.webContents;
    page = undefined;
    if (contents === undefined) return;
    const end = () => {
      if (!contents.isDestroyed()) contents.close();
    };
    if (bound > 0) setTimeout(end, bound);
    else end();
  }

  function forget(session: SessionId, peer: Participant): void {
    const list = peers.get(session);
    list?.delete(peer);
    if (list?.size === 0) peers.delete(session);
    if (peers.size === 0) destroy();
  }

  function create(): Page {
    const view = new WebContentsView({
      webPreferences: { preload: deps.preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const made: Page = { view, recorded: undefined, ready: false, held: [] };
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("did-frame-navigate", (_event, url, _code, _status, isMainFrame) => {
      if (!isMainFrame || made.recorded !== undefined || !url.startsWith(TRANSPORT_URL)) return;
      try {
        const frame = contents.mainFrame;
        made.recorded = { node: frame.frameTreeNodeId, token: frame.frameToken };
      } catch {
        // A frame that is gone records nothing.
      }
    });
    // The main frame stays on its first transport document, and a subframe never navigates.
    const guard = (event: Event & { isMainFrame?: boolean }) => {
      if (event.isMainFrame === false || made.recorded !== undefined) event.preventDefault();
    };
    contents.on("will-navigate", guard);
    contents.on("will-frame-navigate", guard);
    contents.on("will-redirect", guard);
    // A page that goes away by itself takes every peer it held with it: each is reported failed and forgotten.
    const gone = () => {
      if (page !== made) return;
      const lost = [...peers].flatMap(([session, list]) => [...list.keys()].map((peer) => [session, peer] as const));
      peers.clear();
      destroy();
      for (const [session, peer] of lost) events?.state(session, peer, "failed");
    };
    contents.on("render-process-gone", gone);
    contents.on("destroyed", gone);
    void contents.loadURL(TRANSPORT_URL).catch(() => undefined);
    return made;
  }

  // Only the page's own frame is a caller of these channels.
  const check = callerCheck({
    isBoard: () => false, microappOf: () => undefined, isSettings: () => false, isTasks: () => false, isTransport,
  });

  // The page has loaded and listens: what was held goes to it, in order.
  handleFor("transport", "transport:ready", check, () => {
    if (page === undefined || page.ready) return;
    page.ready = true;
    const held = page.held;
    page.held = [];
    for (const list of peers.values()) for (const peer of list.values()) peer.held = 0;
    for (const { channel, args } of held) sendNow(channel, args);
  });
  handleFor("transport", "transport:on-signal", check, (_caller, session, peer, s) => {
    if (peerOf(session, peer) === undefined || !isSignal(s)) return;
    events?.signal(session as SessionId, peer as Participant, s);
  });
  handleFor("transport", "transport:on-data", check, (_caller, session, peer, kind, sealed) => {
    if (peerOf(session, peer) === undefined || !isKind(kind) || !(sealed instanceof Uint8Array)) return;
    if (sealed.byteLength > MAX_SEALED_BYTES) return;
    events?.data(session as SessionId, peer as Participant, kind, sealed);
  });
  handleFor("transport", "transport:on-state", check, (_caller, session, peer, s) => {
    const record = peerOf(session, peer);
    if (record === undefined) return;
    if (s === "direct") {
      if (record.direct) return;
      record.direct = true;
    } else if (s === "failed" || s === "closed") {
      forget(session as SessionId, peer as Participant);
    } else {
      return;
    }
    events?.state(session as SessionId, peer as Participant, s);
  });

  return {
    connect(session, peer, as) {
      if (peers.get(session)?.has(peer)) return;
      const list = peers.get(session) ?? new Map<Participant, Peer>();
      peers.set(session, list);
      list.set(peer, { direct: false, held: 0 });
      page ??= create();
      // Read at each connect, so the setting of now is used; empty or unset, the page offers only its own addresses.
      deliver("transport:connect", session, peer, as, deps.discovery());
    },

    signal(session, peer, s) {
      const record = peerOf(session, peer);
      if (record === undefined || page === undefined || !isSignal(s)) return;
      if (!page.ready) {
        if (record.held >= MAX_HELD_SIGNALS) return;
        record.held += 1;
      }
      deliver("transport:signal", session, peer, s);
    },

    send(session, peer, kind, sealed) {
      if (peerOf(session, peer)?.direct !== true || !isKind(kind) || !(sealed instanceof Uint8Array)) return false;
      deliver("transport:send", session, peer, kind, sealed);
      return true;
    },

    close(session, peer) {
      const list = peers.get(session);
      if (list === undefined) return;
      if (peer === undefined) {
        peers.delete(session);
        deliver("transport:close", session);
      } else {
        if (!list.delete(peer)) return;
        if (list.size === 0) peers.delete(session);
        deliver("transport:close", session, peer);
      }
      // The page closes its peer connections on the close just delivered, and has the bound to get that out.
      if (peers.size === 0) destroy(CLOSE_BOUND_MS);
    },

    on(e) {
      events = e;
    },
  };
}
