// Lobby's client for a relay (docs/relay/protocol.md). The relay is not trusted: the link closes on any frame outside the
// specification, checks a frame's size before parsing it, and keeps itself under the relay's limits, capped by Lobby's
// own. The size check does not bound memory: Node's own WebSocket holds a whole message before Lobby sees it, so a relay
// can make Lobby hold one very large message until Task 110 replaces it with a client that refuses it from its header.
// Plain TypeScript behind a Socket seam, so the tests need no network. Nothing connects until openOnRelay is called,
// and nothing here writes a log line: the token, the session id, the relay's address and the access key never leave it.
import { decodeControl, decodeData, encodeControl, encodeData, type FromRelay, type Kind, type Participant, type Refusal, type RelayLimits, type SessionId } from "./wire";

export interface Socket {
  send(data: string | Uint8Array): void;
  close(): void;
  on(e: { open(): void; message(data: string | Uint8Array): void; close(): void }): void;
}

export interface RelayLink {
  readonly you: Participant;
  readonly limits: RelayLimits;                                           // what this relay allows
  send(to: Participant, kind: Kind, sealed: Uint8Array): { ok: true } | { ok: false; reason: string };
  drop(participant: Participant): void;                                   // the host only
  leave(): void;
  on(e: {
    data(from: Participant, kind: Kind, sealed: Uint8Array): void;
    arrived(participant: Participant): void;
    left(participant: Participant): void;
    state(s: "connected" | "reconnecting"): void;
    ended(reason: string): void;                                          // Lobby's own words
  }): void;
}

type SocketEvents = Parameters<Socket["on"]>[0];
type LinkEvents = Parameters<RelayLink["on"]>[0];

const LOBBY_MAX_MESSAGE_BYTES = 65_536;
const LOBBY_MAX_BYTES_PER_SECOND = 1_048_576;
const MIN_LIMIT = 1_024;
const MAX_TEXT_BYTES = 4_096;
const HEADER_BYTES = 5;
const WINDOW_MS = 1_000;
const PING_MS = 20_000;
const SILENCE_MS = 60_000;
const CHURN_WINDOW_MS = 60_000;
const MAX_RESUMES_IN_WINDOW = 10;
const FIRST_ANSWER_MS = 30_000;
const GIVE_UP_MS = 30_000;
const BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000];
const MAX_WAITING = 256;

const UNREACHABLE = "The relay could not be reached.";
const NOT_ACCEPTED = "The relay sent something Lobby does not accept.";
const TOO_SMALL = "This relay's limits are too small to use.";
const SESSION_ENDED = "The session has ended.";
const RECONNECTING = "The session is reconnecting.";
const NO_PARTICIPANT = "There is no such participant.";
const ENDED_WORDS: Record<"host-left" | "dropped" | "idle", string> = {
  "host-left": "The host ended the session.",
  dropped: "The host removed you from the session.",
  idle: "The relay closed the session after a long silence.",
};
const REFUSAL_WORDS: Record<Refusal, string> = {
  "no-session": "This session is not open on the relay.",
  "session-full": "The session is full.",
  "address-limit": "The relay has too many sessions or connections from this network.",
  "access-key": "The relay's access key is missing or wrong.",
  "too-large": "The message is too large for the relay.",
  "too-fast": "Messages were sent faster than the relay allows.",
  version: "The relay speaks another version of Lobby's protocol.",
  "not-host": "Only the host can remove someone from the session.",
};

export function refusalWords(code: Refusal): string {
  return REFUSAL_WORDS[code];
}

// Node's own WebSocket. A failure is reported only as one close; send and close never throw.
export function nodeSocket(url: string): Socket {
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  let events: SocketEvents = { open() {}, message() {}, close() {} };
  let closed = false;
  const closeOnce = () => {
    if (closed) return;
    closed = true;
    events.close();
  };
  ws.addEventListener("open", () => {
    if (!closed) events.open();
  });
  ws.addEventListener("message", (ev: MessageEvent) => {
    if (closed) return;
    if (typeof ev.data === "string") events.message(ev.data);
    else if (ev.data instanceof ArrayBuffer) events.message(new Uint8Array(ev.data));
  });
  ws.addEventListener("error", closeOnce);
  ws.addEventListener("close", closeOnce);
  return {
    send(data) {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(data as string | Uint8Array<ArrayBuffer>);
      } catch {
        // the socket is going away; its close reports it
      }
    },
    close() {
      try {
        ws.close();
      } catch {
        // already closing
      }
    },
    on(e) {
      events = e;
    },
  };
}

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;
// A string's UTF-8 length is at least its length in UTF-16 units, so a long one is refused without encoding it.
const textTooLong = (text: string) => text.length > MAX_TEXT_BYTES || utf8Bytes(text) > MAX_TEXT_BYTES;
const usable = (l: RelayLimits) => l.maxMessageBytes >= MIN_LIMIT && l.bytesPerSecond >= MIN_LIMIT;
const capped = (l: RelayLimits): RelayLimits => ({
  maxMessageBytes: Math.min(l.maxMessageBytes, LOBBY_MAX_MESSAGE_BYTES),
  bytesPerSecond: Math.min(l.bytesPerSecond, LOBBY_MAX_BYTES_PER_SECOND),
});

export function openOnRelay(
  deps: { connect(url: string): Socket; now(): number; setTimer(ms: number, cb: () => void): () => void; randomHex(bytes: number): string },
  req: { relay: string; session: SessionId; as: "host" | "guest"; accessKey?: string },
): Promise<{ ok: true; link: RelayLink } | { ok: false; reason: string }> {
  return new Promise((resolve) => {
    const host = req.as === "host";
    const token = deps.randomHex(16);
    // placing: awaiting the first answer; resuming: the connection was lost and a resume is being tried.
    let phase: "placing" | "connected" | "resuming" | "over" = "placing";
    let sock: Socket | undefined;
    let you: Participant = 0;
    let limits: RelayLimits = { maxMessageBytes: 0, bytesPerSecond: 0 };
    // The largest frame Lobby sends: never more than a second's bytes, so every frame it accepts fits the rate in time.
    let sendMax = 0;
    const resumes: number[] = [];                       // when each resumed was accepted, within the churn window
    let events: LinkEvents = { data() {}, arrived() {}, left() {}, state() {}, ended() {} };
    let attempt = 0;
    const sent: { at: number; bytes: number }[] = [];   // every frame sent in the trailing window
    const controls: string[] = [];                      // ping and drop, ahead of the data
    const waiting: Uint8Array[] = [];                   // reliable data frames, in order

    const timers = new Map<string, () => void>();
    const clear = (name: string) => {
      timers.get(name)?.();
      timers.delete(name);
    };
    const later = (name: string, ms: number, cb: () => void) => {
      clear(name);
      timers.set(name, deps.setTimer(ms, () => {
        timers.delete(name);
        cb();
      }));
    };
    const clearAll = () => {
      for (const cancel of timers.values()) cancel();
      timers.clear();
    };

    // The bytes sent in the trailing window, forgetting what has left it.
    const used = () => {
      const now = deps.now();
      while (sent.length > 0 && now - sent[0].at >= WINDOW_MS) sent.shift();
      return sent.reduce((n, s) => n + s.bytes, 0);
    };
    // Milliseconds until a frame of this size fits the rate: 0 now, undefined never.
    const roomIn = (bytes: number): number | undefined => {
      let total = used();
      if (total + bytes <= limits.bytesPerSecond) return 0;
      for (const s of sent) {
        total -= s.bytes;
        if (total + bytes <= limits.bytesPerSecond) return s.at + WINDOW_MS - deps.now();
      }
      return undefined;
    };
    const setLimits = (l: RelayLimits) => {
      limits = capped(l);
      sendMax = Math.min(limits.maxMessageBytes, limits.bytesPerSecond);
    };
    const sizeOf = (frame: string | Uint8Array) => (typeof frame === "string" ? utf8Bytes(frame) : frame.length);
    const write = (frame: string | Uint8Array) => {
      sent.push({ at: deps.now(), bytes: sizeOf(frame) });
      sock?.send(frame);
    };

    const flush = () => {
      clear("flush");
      if (phase !== "connected") return;
      for (;;) {
        const frame = controls[0] ?? waiting[0];
        if (frame === undefined) return;
        const wait = roomIn(sizeOf(frame));
        // Never reached, since no frame waits that is larger than a second's bytes; a stall would be silent, so it ends.
        if (wait === undefined) return end(TOO_SMALL);
        if (wait > 0) return later("flush", wait, flush);
        if (controls.length > 0) controls.shift();
        else waiting.shift();
        write(frame);
      }
    };
    const ping = () => {
      later("ping", PING_MS, () => {
        controls.push(encodeControl({ t: "ping" }));
        flush();
        ping();
      });
    };
    // A connected relay that sends nothing at all for 60 seconds, not even a pong, is treated as gone.
    const listen = () => later("silence", SILENCE_MS, () => {
      closeSocket();
      lost();
    });

    const closeSocket = () => {
      const s = sock;
      sock = undefined;
      s?.close();
    };
    const fail = (reason: string) => {
      phase = "over";
      clearAll();
      closeSocket();
      resolve({ ok: false, reason });
    };
    const end = (reason: string) => {
      if (phase === "over") return;
      phase = "over";
      clearAll();
      closeSocket();
      controls.length = 0;
      waiting.length = 0;
      events.ended(reason);
    };
    const refuse = () => (phase === "placing" ? fail(NOT_ACCEPTED) : end(NOT_ACCEPTED));

    const connect = (): boolean => {
      let s: Socket;
      try {
        s = deps.connect(req.relay);
      } catch {
        return false;
      }
      sock = s;
      s.on({
        open: () => {
          if (sock === s) opened();
        },
        message: (data) => {
          if (sock === s) receive(data);
        },
        close: () => {
          if (sock === s) lost();
        },
      });
      return true;
    };
    const retry = () => {
      const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
      attempt++;
      later("retry", delay, () => {
        if (!connect()) retry();
      });
    };
    const sendResume = () => {
      const text = encodeControl({ t: "resume", v: 1, session: req.session, token });
      const wait = roomIn(utf8Bytes(text));
      if (wait === undefined) return;
      if (wait > 0) return later("resume", wait, sendResume);
      write(text);
    };

    const opened = () => {
      if (phase === "placing") {
        write(encodeControl(host
          ? { t: "open", v: 1, session: req.session, token, ...(req.accessKey === undefined ? {} : { accessKey: req.accessKey }) }
          : { t: "join", v: 1, session: req.session, token }));
      } else if (phase === "resuming") {
        sendResume();
      }
    };
    const lost = () => {
      sock = undefined;
      if (phase === "placing") return fail(UNREACHABLE);
      if (phase === "resuming") {
        clear("resume");
        return retry();
      }
      if (phase !== "connected") return;
      phase = "resuming";
      clear("ping");
      clear("flush");
      clear("silence");
      controls.length = 0;
      attempt = 0;
      events.state("reconnecting");
      later("giveUp", GIVE_UP_MS, () => end(UNREACHABLE));
      retry();
    };

    const receive = (data: string | Uint8Array) => {
      if (phase === "connected") listen();
      if (typeof data === "string") {
        if (textTooLong(data)) return refuse();
        const m = decodeControl(data);
        return m === undefined ? refuse() : control(m);
      }
      if (phase !== "connected" || data.length > limits.maxMessageBytes) return refuse();
      const frame = decodeData(data);
      if (frame === undefined || (host ? frame.from < 1 : frame.from !== 0)) return refuse();
      events.data(frame.from, frame.kind, frame.sealed);
    };

    const control = (m: FromRelay) => {
      if (m.t === "pong") return;
      if (phase === "placing") {
        if (m.t === "refused") return fail(refusalWords(m.code));
        if (m.t !== (host ? "opened" : "joined")) return refuse();
        if (!usable(m.limits)) return fail(TOO_SMALL);
        setLimits(m.limits);
        you = m.you;
        phase = "connected";
        clear("first");
        ping();
        listen();
        return resolve({ ok: true, link });
      }
      if (phase === "resuming") {
        if (m.t === "refused") return end(m.code === "no-session" ? UNREACHABLE : refusalWords(m.code));
        if (m.t !== "resumed" || m.you !== you) return refuse();
        if (!usable(m.limits)) return end(TOO_SMALL);
        setLimits(m.limits);
        // A frame already waiting that the new limits no longer allow is neither sent nor dropped: the link ends.
        if (waiting.some((frame) => frame.length > sendMax)) return end(TOO_SMALL);
        const now = deps.now();
        while (resumes.length > 0 && now - resumes[0] >= CHURN_WINDOW_MS) resumes.shift();
        resumes.push(now);
        if (resumes.length >= MAX_RESUMES_IN_WINDOW) return end(UNREACHABLE);
        phase = "connected";
        clear("giveUp");
        clear("retry");
        clear("resume");
        attempt = 0;
        events.state("connected");
        ping();
        listen();
        return flush();
      }
      if (phase !== "connected") return;
      if (m.t === "refused") return end(refusalWords(m.code));
      if (host && (m.t === "arrived" || m.t === "left")) return events[m.t](m.participant);
      if (m.t === "ended" && (!host || m.reason === "idle")) return end(ENDED_WORDS[m.reason]);
      refuse();
    };

    const link: RelayLink = {
      get you() {
        return you;
      },
      get limits() {
        return { ...limits };
      },
      send(to, kind, sealed) {
        if (phase !== "connected" && phase !== "resuming") return { ok: false, reason: SESSION_ENDED };
        let dest = 0;
        if (host) {
          if (!Number.isInteger(to) || to < 1 || to > 0xffffffff) return { ok: false, reason: NO_PARTICIPANT };
          dest = to;
        }
        const bytes = HEADER_BYTES + sealed.length;
        if (bytes > sendMax) return { ok: false, reason: refusalWords("too-large") };
        const now = phase === "connected" && controls.length === 0 && waiting.length === 0 && roomIn(bytes) === 0;
        if (now) {
          write(encodeData(dest, kind, sealed));
          return { ok: true };
        }
        if (kind === "fast") return { ok: true };
        if (waiting.length >= MAX_WAITING) return { ok: false, reason: phase === "resuming" ? RECONNECTING : refusalWords("too-fast") };
        waiting.push(encodeData(dest, kind, sealed));
        flush();
        return { ok: true };
      },
      drop(participant) {
        if (phase !== "connected") return;
        controls.push(encodeControl({ t: "drop", participant }));
        flush();
      },
      leave() {
        if (phase === "over" || phase === "placing") return;
        const wasConnected = phase === "connected";
        phase = "over";
        clearAll();
        controls.length = 0;
        waiting.length = 0;
        if (wasConnected) sock?.send(encodeControl({ t: "leave" }));
        closeSocket();
      },
      on(e) {
        events = e;
      },
    };

    if (!connect()) return resolve({ ok: false, reason: UNREACHABLE });
    later("first", FIRST_ANSWER_MS, () => fail(UNREACHABLE));
  });
}
