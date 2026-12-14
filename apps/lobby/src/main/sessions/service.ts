// The one owner of every shared session (docs/relay/protocol.md, Tasks 79 to 81 and 86). It holds the session's key and
// never lets it out: what goes to the relay is sealed, and every reason and event is fixed words. Each pair of ends first
// swaps 16 fresh bytes, bare; after that everything is sealed. A guest's first sealed message is its hello, which the
// host's Lobby checks before host.js hears of the guest. Reliable messages are kept by their sender until the receiver
// acknowledges them, since the relay keeps nothing; what each side keeps, and what it accepts from a guest, is capped.
// A guest without the microapp fetches it as a visitor (transfer.ts): its first sealed message asks for the folder, and
// host.js and the pages never hear of it. Nothing connects until open, join or fetchFolder is called. Once a guest is
// live on the relay, it and the host may try a direct connection through the transport (direct.ts), and both paths carry
// the same sealed streams. No Electron, and nothing here writes a log line.
import { randomBytes } from "node:crypto";
import type { JsonValue } from "../../shared/library";
import type { Signal, Transport } from "../host/transport";
import type { Grants } from "../microapps/grants";
import type { MicroappRegistry } from "../microapps/registry";
import { directWords } from "../microapps/words";
import { directPath, type DirectPath } from "./direct";
import { relayAddressProblem, writeInvitation, type Invitation } from "./invitation";
import { LOBBY_MAX_MESSAGE_BYTES, MAX_TEXT_BYTES, type openOnRelay, type RelayLink } from "./relay-client";
import { newSessionKey, opener, SEAL_OVERHEAD, sealer, type Opener, type Sealer, type SessionKey } from "./seal";
import type { SessionSettings } from "./settings";
import { boundedSocket } from "./socket";
import { receiveFolder, sendFolder, type FetchFromHost } from "./transfer";
import type { Kind, Participant, SessionId } from "./wire";

export const MAX_MESSAGE_BYTES = 60_000;                         // a message's JSON, before sealing; less when the relay allows less
export const MAX_MESSAGES_PER_SECOND = 200;                      // from one participant
export interface Person { participant: Participant; name: string }
export type SessionEvent =
  | { t: "people"; people: Person[] } | { t: "joined"; person: Person } | { t: "left"; participant: Participant }
  | { t: "message"; from: Participant; data: JsonValue }
  | { t: "state"; state: "live" | "reconnecting" } | { t: "ended"; reason: string }
  | { t: "path"; path: "direct" | "relay" };                     // to the pages only
export interface HostRunner {
  start(microapp: string, session: SessionId): Promise<{ ok: true } | { ok: false; reason: string }>; stop(session: SessionId): void;
  onGone?(cb: (session: SessionId, reason: string) => void): () => void;   // host.js went by itself: the session ends with these words
}
export interface Sessions {
  open(microapp: string): Promise<{ ok: true; session: SessionId } | { ok: false; reason: string }>;
  join(invitation: Invitation, name: string, opts: { sawAddressNotice: boolean }): Promise<{ ok: true; session: SessionId } | { ok: false; reason: string }>;
  of(microapp: string): { session: SessionId; role: "host" | "guest"; you: Participant; state: "live" | "reconnecting"; people: Person[];
    path: "direct" | "relay" } | undefined;
  inSession(microapp: string): boolean;
  invitation(session: SessionId): string | undefined;            // to the clipboard or Lobby's own pages; never returned to a microapp
  fromPage(microapp: string, data: JsonValue, kind: Kind): { ok: true } | { ok: false; reason: string };       // to the session's host.js
  fromHost(session: SessionId, to: Participant | "all", data: JsonValue, kind: Kind): { ok: true } | { ok: false; reason: string };
  onPage(microapp: string, cb: (e: SessionEvent) => void): () => void;
  onHost(session: SessionId, cb: (e: SessionEvent) => void): () => void;
  remove(session: SessionId, participant: Participant): void;    // the host
  leave(microapp: string): Promise<void>;                        // a guest leaves; a host ends the session
  closeAll(): Promise<void>;                                     // at quit
  fetchFolder: FetchFromHost;                                    // a guest's Lobby, as a visitor: the host's copy into a folder
}

const FRESH_BYTES = 16;
const FRAME_HEADER_BYTES = 5;                                    // a data frame's header (wire.ts)
const ENVELOPE_BYTES = '{"t":"m","d":}'.length;                  // what the service wraps around a message's JSON
const PART_ENVELOPE_BYTES = '{"t":"part","d":""}'.length;        // what it wraps around a part of a folder, in base64
const WINDOW_MS = 1_000;
const ACK_MS = 200;
const ACK_EVERY = 32;
const MAX_KEPT = 512;                                            // unacknowledged reliable messages, for each receiver
const MAX_KEPT_BYTES = 4 * 1_048_576;
const RETRY_MS = 200;                                            // after the link would not take a frame
const RESEND_MS = 1_000;                                         // with everything sent and no acknowledgement since
const ANSWER_MS = 30_000;                                        // for the host to accept a guest's hello; a fetch with nothing arriving
const MAX_NAME = 32;                                             // code points
const MAX_PEOPLE = 256;                                          // in one session, the host included
const MAX_PARTICIPANT = 0xffffffff;

// Every reason is fixed words: none holds the key, an invitation, a name or anything a participant sent.
const NOT_INSTALLED = "That microapp is not installed.";
const BEING_REMOVED = "That microapp is being removed.";
const NOT_ALLOWED = "The Shared sessions switch is off for this microapp. Turn it on in Settings › Microapps.";
const ALREADY = "That microapp is already in a session.";
const NO_RELAY = "Set a relay in settings first.";
const NO_DIGEST = "Lobby could not read that microapp's files.";
const NOT_STARTED = "Lobby could not start the session's host.js.";
const NO_NAME = "Choose a name to join with.";
const NAME_TAKEN = "Someone in this session already uses that name.";
const OTHER_COPY = "Your copy of this microapp is not the same as the host's.";
const NO_ANSWER = "The host did not answer.";
const HOST_BROKE = "The host sent something Lobby does not accept.";
const ENDED = "The session has ended.";
const YOU_LEFT = "You left the session.";
const YOU_ENDED = "You ended the session.";
const TOO_SMALL = "This relay's limits are too small to use.";
const NOT_IN_SESSION = "That microapp is not in a session.";
const NO_SESSION = "There is no such session.";
const NO_PARTICIPANT = "There is no such participant in this session.";
const NOT_JSON = "A message must be a JSON value.";
const NOT_KIND = "A message is either reliable or fast.";
const TOO_LARGE = "The message is larger than this session allows.";
const TOO_FAST = "Messages were sent faster than this session allows.";
const WAITING = "The session is waiting for the other side.";
const NOT_FETCHED = "The microapp could not be fetched from the host.";
const REFUSED_WORDS: Record<string, string> = { digest: OTHER_COPY, name: NAME_TAKEN, empty: NO_NAME };

type Result = { ok: true } | { ok: false; reason: string };
type Listener = (e: SessionEvent) => void;
type Envelope = Record<string, unknown>;
type Timer = ReturnType<typeof setTimeout>;

interface Kept { counter: number; sealed: Promise<Uint8Array>; bytes: number; transfer: boolean }

// One other end, as this end sees it.
interface Pair {
  remote: Participant;
  openers: Record<Kind, Opener>;                                 // opened with the fresh bytes this end sent
  sealers?: Record<Kind, Promise<Sealer>>;                       // sealed with the fresh bytes the other end sent
  stage: "hello" | "accepted" | "visitor";                       // the host awaits the hello; a guest awaits the welcome
  next: number;                                                  // the counter the next reliable message gets
  kept: Kept[];                                                  // sent or waiting, not yet acknowledged, in counter order
  keptBytes: number;
  sendFrom: number;                                              // the first counter not yet sent since the last resend
  pumping: boolean;
  pumpTimer?: Timer;
  resendTimer?: Timer;
  sent: number[];                                                // when each frame to the other end went, in the window
  sealing: number;                                               // fast frames given a place in the window, still being sealed
  fastWrites: Promise<void>;                                     // the last fast frame's write, so they go in counter order
  arrivals: number[];                                            // the host only: when each frame from this guest came
  accepted: number;                                              // the last reliable counter accepted, -1 for none
  unacked: number;
  ackDue: boolean;
  gap: boolean;
  ackTimer?: Timer;
  gone: boolean;
  wake?: () => void;                                             // the host: a folder's sending, waiting for its turn
  path: DirectPath;                                              // the relay, or a direct attempt through the transport
  offered: boolean;                                              // the host: it sent this guest try
}

// A guest's Lobby fetching the host's copy: what arrives is written as it comes, one part at a time.
interface Visit {
  resolve(r: Result): void;
  writer: ReturnType<typeof receiveFolder>;
  timer: Timer;
  writes: Promise<void>;
  pending: number;                                               // bytes that arrived and wait to be written
}

interface Live {
  id: SessionId; microapp: string; name: string; role: "host" | "guest"; key: SessionKey; relay: string; digest: string;
  link: RelayLink; you: Participant; state: "live" | "reconnecting"; people: Person[];
  pairs: Map<Participant, Pair>;
  rate: { page: number[]; host: number[] };                      // when each message from this Lobby's surfaces was taken
  transferSent: { at: number; bytes: number }[];                 // the host: folder parts sent to visitors, in the window
  timers: Set<Timer>;
  hostRunning: boolean;
  over: boolean;
  path: "direct" | "relay";                                      // as the pages were last told
  opening: Promise<unknown>;                                     // the last frame handed to an opener, and what came of it
  joining?: { resolve(r: { ok: true; session: SessionId } | { ok: false; reason: string }): void; name: string; timer: Timer };
  visit?: Visit;                                                 // never listed: no page, no host.js and no other call sees it
}

const refuse = (reason: string) => ({ ok: false as const, reason });
const encoder = new TextEncoder();
const isPlainObject = (v: unknown): v is Envelope => typeof v === "object" && v !== null && !Array.isArray(v);
const shaped = (m: Envelope, keys: string[]) => Object.keys(m).length === keys.length && keys.every((k) => Object.hasOwn(m, k));
const isParticipant = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_PARTICIPANT;
const cutName = (name: string) => [...name.trim()].slice(0, MAX_NAME).join("").trim();
const copyPeople = (people: Person[]) => people.map((p) => ({ ...p }));

function parse(plain: Uint8Array): Envelope | undefined {
  try {
    const m: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain));
    return isPlainObject(m) && typeof m.t === "string" ? m : undefined;
  } catch {
    return undefined;
  }
}

// A message's JSON, or undefined for a value that is not JSON.
function jsonOf(data: JsonValue): string | undefined {
  try {
    const json: unknown = JSON.stringify(data);
    return typeof json === "string" ? json : undefined;
  } catch {
    return undefined;
  }
}

// Drops the times that have left the trailing second.
function trim(times: number[], now: number): void {
  while (times.length > 0 && now - times[0] >= WINDOW_MS) times.shift();
}

export function createSessions(deps: {
  registry: MicroappRegistry; grants: Grants; settings: SessionSettings; host: HostRunner;
  openOnRelay: typeof openOnRelay; digestOf(microapp: string): Promise<string>; removing(id: string): boolean; now(): number;
  importLimits: { maxFiles: number; maxBytes: number };
  allowLoopback?: boolean;                                       // tests only: a ws:// relay on 127.0.0.1
  transport?: Transport;                                         // none: every session stays on the relay
}): Sessions {
  const allowLoopback = deps.allowLoopback === true;
  const byMicroapp = new Map<string, Live>();
  const byId = new Map<SessionId, Live>();
  const attempts = new Map<string, { cancelled: boolean }>();   // an open or join waiting on the relay
  const fetches = new Set<{ cancelled: boolean }>();             // a fetch waiting on the relay
  const visits = new Set<Live>();                                // this Lobby's fetches, as a visitor
  const pageListeners = new Map<string, Set<Listener>>();
  const hostListeners = new Map<SessionId, Set<Listener>>();

  function tell(listeners: Set<Listener> | undefined, e: SessionEvent): void {
    for (const cb of [...(listeners ?? [])]) {
      try {
        cb(e);
      } catch {
        // One listener's failure stops neither the others nor the session.
      }
    }
  }
  const toPage = (s: Live, e: SessionEvent) => tell(pageListeners.get(s.microapp), e);
  const toHost = (s: Live, e: SessionEvent) => {
    if (s.role === "host") tell(hostListeners.get(s.id), e);
  };
  const toBoth = (s: Live, e: SessionEvent) => {
    toPage(s, e);
    toHost(s, e);
  };

  function later(s: Live, ms: number, cb: () => void): Timer {
    const t = setTimeout(() => {
      s.timers.delete(t);
      cb();
    }, ms);
    s.timers.add(t);
    return t;
  }
  function cancel(s: Live, t: Timer | undefined): void {
    if (t === undefined) return;
    clearTimeout(t);
    s.timers.delete(t);
  }

  function problemWith(microapp: string): string | undefined {
    if (typeof microapp !== "string" || !deps.registry.get(microapp)) return NOT_INSTALLED;
    if (deps.removing(microapp)) return BEING_REMOVED;
    if (!deps.grants.has(microapp, "shared-sessions")) return NOT_ALLOWED;
    if (byMicroapp.has(microapp) || attempts.has(microapp)) return ALREADY;
    return undefined;
  }

  // openOnRelay's seams, built here so a session can only ever use the bounded socket. The socket reads the link's
  // limits once the link exists.
  function relayDeps(): { deps: Parameters<typeof openOnRelay>[0]; placed(link: RelayLink): void } {
    let link: RelayLink | undefined;
    return {
      deps: {
        connect: (url) => boundedSocket(url, { maxText: MAX_TEXT_BYTES, maxBinary: () => link?.limits.maxMessageBytes ?? LOBBY_MAX_MESSAGE_BYTES, allowLoopback }),
        now: deps.now,
        setTimer: (ms, cb) => {
          const t = setTimeout(cb, ms);
          return () => clearTimeout(t);
        },
        randomHex: (n) => randomBytes(n).toString("hex"),
      },
      placed: (l) => {
        link = l;
      },
    };
  }

  // The largest frame the link sends, and so the largest message, after the frame's header, the seal and the envelope.
  const linkMax = (s: Live) => Math.min(s.link.limits.maxMessageBytes, s.link.limits.bytesPerSecond);
  const messageLimit = (s: Live) => Math.min(MAX_MESSAGE_BYTES, linkMax(s) - FRAME_HEADER_BYTES - SEAL_OVERHEAD - ENVELOPE_BYTES);
  // A folder goes to visitors at no more than half the relay's rate, so the session's own messages still pass.
  const transferBudget = (s: Live) => Math.floor(s.link.limits.bytesPerSecond / 2);
  // The bytes of a folder one part carries: its sealed frame fits the link, and the budget of one second.
  const partBytes = (s: Live) =>
    Math.floor((Math.min(linkMax(s) - FRAME_HEADER_BYTES, transferBudget(s)) - SEAL_OVERHEAD - PART_ENVELOPE_BYTES) / 4) * 3;

  // ---- the session's life

  // A visitor's fetch is not listed, so of, inSession and every call by microapp or session id never find it.
  function begin(fields: Omit<Live, "you" | "state" | "people" | "pairs" | "rate" | "transferSent" | "timers" | "hostRunning" | "over" | "path" | "opening">,
    listed = true): Live {
    const s: Live = { ...fields, you: fields.link.you, state: "live", people: [], pairs: new Map(), rate: { page: [], host: [] },
      transferSent: [], timers: new Set(), hostRunning: false, over: false, path: "relay", opening: Promise.resolve() };
    if (listed) {
      byMicroapp.set(s.microapp, s);
      byId.set(s.id, s);
    }
    s.link.on({
      data: (from, kind, sealed) => {
        const p = s.pairs.get(from);
        if (p?.path.relayed(deps.now())) fallBack(s, p);
        receive(s, from, kind, sealed);
      },
      arrived: (p) => arrived(s, p),
      left: (p) => {
        const pair = s.pairs.get(p);
        if (pair && !s.over) gone(s, pair);
      },
      state: (state) => changed(s, state === "connected" ? "live" : "reconnecting"),
      // A join still waiting hears the host's answer first: a refusal arrives just before the drop that ends the link.
      ended: (reason) => {
        if (s.joining) void s.opening.then(() => end(s, reason));
        else end(s, reason);
      },
    });
    return s;
  }

  // The session ends for this person: every timer stops, host.js is stopped, and every surface is told. A join still
  // waiting resolves with the reason instead, and an open whose host.js did not start tells no one. A fetch that has not
  // finished fails, once the part being written is written, and tells no one either.
  function end(s: Live, reason: string, quiet = false): void {
    if (s.over) return;
    s.over = true;
    for (const t of s.timers) clearTimeout(t);
    s.timers.clear();
    for (const p of s.pairs.values()) {
      p.gone = true;
      p.wake?.();
    }
    s.pairs.clear();
    if (!s.visit) deps.transport?.close(s.id);
    if (byMicroapp.get(s.microapp) === s) byMicroapp.delete(s.microapp);
    if (byId.get(s.id) === s) byId.delete(s.id);
    visits.delete(s);
    if (s.visit) {
      const visit = s.visit;
      void visit.writes.then(() => visit.resolve(refuse(NOT_FETCHED)));
      return;
    }
    if (s.joining) {
      const joining = s.joining;
      s.joining = undefined;
      joining.resolve(refuse(reason));
      return;
    }
    if (quiet) {
      hostListeners.delete(s.id);
      return;
    }
    if (s.hostRunning) {
      s.hostRunning = false;
      try {
        deps.host.stop(s.id);
      } catch {
        // The session is over whatever the runner does.
      }
    }
    toBoth(s, { t: "ended", reason });
    hostListeners.delete(s.id);
  }

  // This end leaves the relay, then the session ends.
  function close(s: Live, reason: string, quiet = false): void {
    if (s.over) return;
    s.link.leave();
    end(s, reason, quiet);
  }

  // A host.js that went by itself (it crashed, or its microapp was removed) is not stopped again; its session ends.
  deps.host.onGone?.((session, reason) => {
    const s = byId.get(session);
    if (!s || s.role !== "host" || !s.hostRunning) return;
    s.hostRunning = false;
    close(s, reason);
  });

  // The shared-sessions switch going off ends the microapp's session, or the open or join still waiting, as leave does.
  deps.grants.onChange((id, p, on) => {
    if (p === "shared-sessions" && !on) void sessions.leave(id);
  });

  function changed(s: Live, state: "live" | "reconnecting"): void {
    if (s.over || s.state === state) return;
    s.state = state;
    // Back on the relay: anything either side sent meanwhile may be lost, so each side sends what it keeps again and
    // tells the other where it stands.
    if (state === "live") {
      for (const p of s.pairs.values()) {
        if (!p.sealers) continue;
        p.sendFrom = p.kept[0]?.counter ?? p.next;
        p.ackDue = true;
        p.gap = true;
        sendAck(s, p);
        void pump(s, p);
      }
      for (const p of s.pairs.values()) p.wake?.();
    }
    if (!s.joining && !s.visit) toBoth(s, { t: "state", state });
  }

  // ---- pairs

  function pairWith(s: Live, remote: Participant): Pair {
    const fresh = new Uint8Array(randomBytes(FRESH_BYTES));
    const stream = (kind: Kind) => ({ session: s.id, kind, from: remote, to: s.you, fresh });
    const p: Pair = { remote, openers: { reliable: opener(s.key, stream("reliable")), fast: opener(s.key, stream("fast")) }, stage: "hello",
      next: 0, kept: [], keptBytes: 0, sendFrom: 0, pumping: false, sent: [], sealing: 0, fastWrites: Promise.resolve(), arrivals: [], accepted: -1, unacked: 0, ackDue: false,
      gap: false, gone: false, offered: false,
      path: directPath({ now: deps.now, later: (ms, cb) => {
        const t = later(s, ms, cb);
        return () => cancel(s, t);
      }, lost: () => fallBack(s, p) }) };
    s.pairs.set(remote, p);
    write(s, p, "reliable", fresh);
    return p;
  }

  function forget(s: Live, p: Pair): void {
    p.gone = true;
    cancel(s, p.ackTimer);
    cancel(s, p.pumpTimer);
    cancel(s, p.resendTimer);
    if (p.path.fall()) deps.transport?.close(s.id, p.remote);
    if (s.pairs.get(p.remote) === p) s.pairs.delete(p.remote);
    p.wake?.();
  }

  // The host: a guest's place is gone. Everyone who knew of the guest is told.
  function gone(s: Live, p: Pair): void {
    forget(s, p);
    if (p.stage !== "accepted") return;
    s.people = s.people.filter((x) => x.participant !== p.remote);
    toBoth(s, { t: "left", participant: p.remote });
    pathChanged(s);
    for (const other of [...s.pairs.values()]) {
      if (other.stage === "accepted") tellGuest(s, other, { t: "left", participant: p.remote });
    }
  }

  // The host removes a guest from the relay.
  function drop(s: Live, p: Pair): void {
    if (p.gone) return;
    s.link.drop(p.remote);
    gone(s, p);
  }

  // A pairing that broke the rules: the host drops that guest; a guest's session ends.
  function broken(s: Live, p: Pair): void {
    if (s.role === "host") drop(s, p);
    else close(s, HOST_BROKE);
  }

  // A message about who is here, to one guest. A guest that has stopped reading and cannot take it is dropped.
  function tellGuest(s: Live, p: Pair, m: Envelope): void {
    if (!keep(s, p, JSON.stringify(m))) drop(s, p);
  }

  function arrived(s: Live, participant: Participant): void {
    if (s.over || s.role !== "host") return;
    const old = s.pairs.get(participant);
    if (old) gone(s, old);
    if (s.pairs.size >= MAX_PEOPLE - 1) {
      s.link.drop(participant);
      return;
    }
    pairWith(s, participant);
  }

  // ---- sending

  // A pair sends while the relay link is live, or while it is direct, which needs no relay: a direct pair keeps carrying
  // messages while the link reconnects. A pair on the relay waits for live.
  const canSend = (s: Live, p: Pair) => s.state === "live" || p.path.state === "direct";

  const room = (p: Pair) => {
    trim(p.sent, deps.now());
    return p.sent.length + p.sealing < MAX_MESSAGES_PER_SECOND;
  };

  // Direct while the pair is direct; a send the transport will not take puts the pair back on the relay, this frame first.
  function write(s: Live, p: Pair, kind: Kind, bytes: Uint8Array, counter?: number): Result {
    p.sent.push(deps.now());
    if (p.path.state === "direct") {
      if (deps.transport!.send(s.id, p.remote, kind, bytes)) {
        if (counter !== undefined) p.path.sent(counter, deps.now());
        return { ok: true };
      }
      fallBack(s, p);
    }
    return s.link.send(p.remote, kind, bytes);
  }

  const fits = (p: Pair, bytes: number) => p.kept.length < MAX_KEPT && p.keptBytes + bytes <= MAX_KEPT_BYTES;

  // Seals a reliable message and keeps it until it is acknowledged; false when that receiver's store is full. A part of
  // a folder is a transfer, held to the transfer's budget whenever it is sent.
  function keep(s: Live, p: Pair, text: string, transfer = false): boolean {
    const plain = encoder.encode(text);
    const bytes = plain.length + SEAL_OVERHEAD;
    if (!p.sealers || !fits(p, bytes)) return false;
    const sealed = p.sealers.reliable.then((x) => x.seal(plain));
    sealed.catch(() => undefined);
    p.kept.push({ counter: p.next++, sealed, bytes, transfer });
    p.keptBytes += bytes;
    void pump(s, p);
    return true;
  }

  // Sends what is kept, in counter order, no faster than the rate. Only while it can send: after a resume it starts over.
  async function pump(s: Live, p: Pair): Promise<void> {
    if (p.pumping) return;
    p.pumping = true;
    try {
      for (;;) {
        if (s.over || p.gone || !canSend(s, p)) return;
        const from = p.sendFrom;
        const entry = p.kept.find((k) => k.counter >= from);
        if (!entry) return resendLater(s, p);
        const sealed = await entry.sealed;
        if (s.over || p.gone || !canSend(s, p)) return;
        if (p.sendFrom !== from || !p.kept.includes(entry)) continue;
        if (entry.transfer) {
          // Sent again after a resume or a gap, a part still counts against the budget. One that no longer fits the
          // link's limits costs that visitor its fetch, never the session.
          const wait = transferWait(s, sealed.length);
          if (wait === undefined || FRAME_HEADER_BYTES + sealed.length > linkMax(s)) return drop(s, p);
          if (wait > 0) {
            if (p.pumpTimer === undefined) {
              p.pumpTimer = later(s, wait, () => {
                p.pumpTimer = undefined;
                void pump(s, p);
              });
            }
            return;
          }
        }
        if (FRAME_HEADER_BYTES + sealed.length > linkMax(s)) return close(s, TOO_SMALL);
        if (!room(p)) {
          if (p.pumpTimer === undefined) {
            p.pumpTimer = later(s, p.sent.length > 0 ? p.sent[0] + WINDOW_MS - deps.now() : RETRY_MS, () => {
              p.pumpTimer = undefined;
              void pump(s, p);
            });
          }
          return;
        }
        if (!write(s, p, "reliable", sealed, entry.counter).ok) {
          if (p.pumpTimer === undefined) {
            p.pumpTimer = later(s, RETRY_MS, () => {
              p.pumpTimer = undefined;
              void pump(s, p);
            });
          }
          return;
        }
        if (entry.transfer) s.transferSent.push({ at: deps.now(), bytes: sealed.length });
        // A fall back to the relay in that write already chose where sending starts again.
        if (p.sendFrom === from) p.sendFrom = entry.counter + 1;
        p.wake?.();
      }
    } finally {
      p.pumping = false;
    }
  }

  // Milliseconds until a part of this many sealed bytes fits the transfer's budget, summed over every visitor: 0 now,
  // undefined never.
  function transferWait(s: Live, bytes: number): number | undefined {
    const budget = transferBudget(s);
    if (bytes > budget) return undefined;
    const now = deps.now();
    while (s.transferSent.length > 0 && now - s.transferSent[0].at >= WINDOW_MS) s.transferSent.shift();
    let total = s.transferSent.reduce((n, x) => n + x.bytes, 0);
    if (total + bytes <= budget) return 0;
    for (const x of s.transferSent) {
      total -= x.bytes;
      if (total + bytes <= budget) return x.at + WINDOW_MS - now;
    }
    return undefined;
  }

  // An acknowledgement can be lost too, and then nothing would ever empty the store: when everything kept has been sent
  // and none of it is acknowledged for a while, it is sent again, and the other end answers what it already had.
  function resendLater(s: Live, p: Pair): void {
    if (p.kept.length === 0 || p.resendTimer !== undefined) return;
    p.resendTimer = later(s, RESEND_MS, () => {
      p.resendTimer = undefined;
      if (p.kept.length === 0) return;
      p.sendFrom = p.kept[0].counter;
      void pump(s, p);
    });
  }

  // A fast frame goes now or not at all. Its place in the window is held while it is sealed, and it is counted from when
  // it actually goes. Seals may finish in any order, but frames are written in counter order, since the receiver takes a
  // lower counter after a higher one as a repeat.
  function sendFast(s: Live, p: Pair, text: string): void {
    if (!p.sealers || !canSend(s, p) || !room(p)) return;
    p.sealing++;
    const plain = encoder.encode(text);
    const sealed = p.sealers.fast.then((x) => x.seal(plain));
    p.fastWrites = p.fastWrites.then(() => sealed).then((bytes) => {
      if (!s.over && !p.gone && canSend(s, p)) write(s, p, "fast", bytes);
    }, () => undefined).finally(() => {
      p.sealing--;
    });
  }

  // ---- acknowledgements

  function ackSoon(s: Live, p: Pair, gap: boolean): void {
    p.ackDue = true;
    if (gap) p.gap = true;
    if (p.ackTimer !== undefined) return;
    p.ackTimer = later(s, ACK_MS, () => {
      p.ackTimer = undefined;
      sendAck(s, p);
    });
  }

  function sendAck(s: Live, p: Pair): void {
    if (s.over || p.gone || !p.sealers || !p.ackDue || !canSend(s, p)) return;
    if (!room(p)) return ackSoon(s, p, false);
    cancel(s, p.ackTimer);
    p.ackTimer = undefined;
    const text = JSON.stringify({ t: "ack", n: p.accepted, gap: p.gap });
    p.ackDue = false;
    p.gap = false;
    p.unacked = 0;
    sendFast(s, p, text);
  }

  // The other end has everything up to n. With gap, it is missing what follows, so that is sent again.
  function acked(s: Live, p: Pair, m: Envelope): void {
    if (!shaped(m, ["t", "n", "gap"]) || !Number.isSafeInteger(m.n) || (m.n as number) < -1 || typeof m.gap !== "boolean") return broken(s, p);
    const n = m.n as number;
    if (p.kept.length > 0 && p.kept[0].counter <= n) {
      cancel(s, p.resendTimer);
      p.resendTimer = undefined;
    }
    while (p.kept.length > 0 && p.kept[0].counter <= n) p.keptBytes -= p.kept.shift()!.bytes;
    p.path.acked(n);
    p.wake?.();
    if (!p.pumping && p.kept.every((k) => k.counter < p.sendFrom)) resendLater(s, p);
    if (m.gap) {
      p.sendFrom = Math.min(p.sendFrom, n + 1);
      void pump(s, p);
    }
  }

  // ---- receiving

  function receive(s: Live, from: Participant, kind: Kind, sealed: Uint8Array): void {
    if (s.over) return;
    const p = s.pairs.get(from);
    if (!p) return;                                              // a guest already dropped, or one never heard of
    if (s.visit) {
      cancel(s, s.visit.timer);
      s.visit.timer = later(s, ANSWER_MS, () => close(s, NOT_FETCHED));
    }
    // The host counts and sizes a guest's frames before opening any, so host.js never sees traffic over the caps.
    if (s.role === "host") {
      const now = deps.now();
      trim(p.arrivals, now);
      p.arrivals.push(now);
      if (p.arrivals.length > MAX_MESSAGES_PER_SECOND || sealed.length > SEAL_OVERHEAD + ENVELOPE_BYTES + messageLimit(s)) return drop(s, p);
    }
    if (!p.sealers) {
      if (sealed.length !== FRESH_BYTES) return broken(s, p);
      const fresh = new Uint8Array(sealed);
      const stream = (k: Kind) => ({ session: s.id, kind: k, from: s.you, to: p.remote, fresh });
      p.sealers = { reliable: sealer(s.key, stream("reliable")), fast: sealer(s.key, stream("fast")) };
      p.sealers.reliable.catch(() => undefined);
      p.sealers.fast.catch(() => undefined);
      if (s.joining) keep(s, p, JSON.stringify({ t: "hello", name: s.joining.name, digest: s.digest }));
      else if (s.visit) keep(s, p, JSON.stringify({ t: "fetch" }));
      return;
    }
    if (sealed.length === FRESH_BYTES) return broken(s, p);
    const done = p.openers[kind].open(sealed).then((result) => opened(s, p, kind, result));
    if (s.joining) s.opening = Promise.all([s.opening, done]);
  }

  function opened(s: Live, p: Pair, kind: Kind, result: Awaited<ReturnType<Opener["open"]>>): void {
    if (s.over || p.gone) return;
    // A reliable message seen again means the acknowledgement was lost; one that does not open means a gap, or a forgery.
    if (result === "repeat" || result === undefined) {
      if (kind === "reliable") ackSoon(s, p, result === undefined);
      return;
    }
    const m = parse(result.plain);
    if (!m) return broken(s, p);
    if (kind === "fast") {
      if (m.t === "ack") return acked(s, p, m);
      if (m.t === "m" && shaped(m, ["t", "d"]) && p.stage === "accepted") return deliver(s, p, m.d as JsonValue);
      return broken(s, p);
    }
    p.accepted = result.counter;
    if (s.role === "host") hostReads(s, p, m);
    else guestReads(s, p, m);
    if (s.over || p.gone) return;
    if (++p.unacked >= ACK_EVERY) {
      p.ackDue = true;
      sendAck(s, p);
    } else {
      ackSoon(s, p, false);
    }
  }

  function deliver(s: Live, p: Pair, data: JsonValue): void {
    if (s.role === "host") toHost(s, { t: "message", from: p.remote, data });
    else toPage(s, { t: "message", from: 0, data });
  }

  function hostReads(s: Live, p: Pair, m: Envelope): void {
    if (p.stage === "accepted") {
      if (m.t === "m" && shaped(m, ["t", "d"])) return deliver(s, p, m.d as JsonValue);
      if (m.t === "try" || m.t === "sig") return directReads(s, p, m);
      return broken(s, p);
    }
    // A visitor asks once, and sends nothing after that but acknowledgements.
    if (p.stage === "visitor") return broken(s, p);
    if (m.t === "fetch" && shaped(m, ["t"])) return visit(s, p);
    if (m.t !== "hello" || !shaped(m, ["t", "name", "digest"]) || typeof m.name !== "string" || typeof m.digest !== "string") return broken(s, p);
    const name = cutName(m.name);
    const lower = name.toLowerCase();
    const why = m.digest !== s.digest ? "digest"
      : name === "" ? "empty"
        : s.people.some((x) => x.name.toLowerCase() === lower) ? "name" : undefined;
    if (why !== undefined) {
      // The refusal is the guest's first reliable message, sealed for it alone; then the guest is dropped.
      const plain = encoder.encode(JSON.stringify({ t: "refused", why }));
      const sealers = p.sealers!;
      forget(s, p);
      void sealers.reliable.then((x) => x.seal(plain)).then((sealed) => {
        if (s.over) return;
        s.link.send(p.remote, "reliable", sealed);
        s.link.drop(p.remote);
      }, () => undefined);
      return;
    }
    p.stage = "accepted";
    const person = { participant: p.remote, name };
    for (const other of [...s.pairs.values()]) {
      if (other !== p && other.stage === "accepted") tellGuest(s, other, { t: "joined", person });
    }
    s.people.push(person);
    // The newcomer hears everyone here, itself included, and then that it is welcome.
    for (const x of s.people) keep(s, p, JSON.stringify({ t: "joined", person: x }));
    keep(s, p, JSON.stringify({ t: "welcome" }));
    toBoth(s, { t: "joined", person: { ...person } });
    pathChanged(s);
    // Live on the relay now: the guest is asked to try a direct connection, unless this end stays on the relay.
    if (deps.transport && !deps.settings.relayOnly() && keep(s, p, JSON.stringify({ t: "try" }))) p.offered = true;
  }

  // ---- a visitor

  // The host sends the session's own microapp to a visitor, which can name no other. It is never accepted, never in
  // people, never told to host.js or a page, and still counts toward the session's size and its caps. The visitor is
  // dropped when the folder cannot be read; a session that ends, or a visitor that goes, stops the sending.
  function visit(s: Live, p: Pair): void {
    p.stage = "visitor";
    const dir = deps.registry.get(s.microapp)?.dir;
    const sending = dir === undefined ? Promise.reject(new Error(NOT_INSTALLED)) : sendFolder(dir, (chunk) => carry(s, p, chunk));
    sending.catch(() => {
      if (!s.over && !p.gone) drop(s, p);
    });
  }

  // One chunk as reliable parts, each kept only once everything before it has gone out and there is room in the
  // visitor's store, so what is kept for a visitor that never reads stays bounded. It waits while reconnecting.
  async function carry(s: Live, p: Pair, chunk: Uint8Array): Promise<void> {
    for (let at = 0; at < chunk.length;) {
      if (s.over || p.gone) throw new Error(ENDED);
      const part = chunk.subarray(at, at + partBytes(s));
      const text = `{"t":"part","d":"${Buffer.from(part).toString("base64")}"}`;
      if (s.state === "live" && p.kept.every((k) => k.counter < p.sendFrom) && keep(s, p, text, true)) at += part.length;
      else await new Promise<void>((resolve) => {
        p.wake = () => {
          p.wake = undefined;
          resolve();
        };
      });
    }
  }

  // A part of the folder, as a guest's fetch receives it. Strict base64: text that does not encode back to itself
  // breaks the fetch. What waits to be written is capped like what a sender keeps.
  function gotPart(s: Live, p: Pair, text: string): void {
    const visit = s.visit!;
    const bytes = Buffer.from(text, "base64");
    if (bytes.toString("base64") !== text) return broken(s, p);
    if (visit.pending + bytes.length > MAX_KEPT_BYTES) return close(s, NOT_FETCHED);
    visit.pending += bytes.length;
    visit.writes = visit.writes.then(async () => {
      if (s.over) return;
      const written = await visit.writer.write(bytes).catch(() => refuse(NOT_FETCHED));
      visit.pending -= bytes.length;
      if (s.over) return;
      if (!written.ok) visit.resolve(refuse(written.reason));
      else if (written.done) visit.resolve({ ok: true });
      else return;
      close(s, NOT_FETCHED);
    });
  }

  function personOf(v: unknown): Person | undefined {
    if (!isPlainObject(v) || !shaped(v, ["participant", "name"]) || !isParticipant(v.participant) || typeof v.name !== "string") return undefined;
    if ([...v.name].length > MAX_NAME) return undefined;
    return { participant: v.participant, name: v.name };
  }

  function guestReads(s: Live, p: Pair, m: Envelope): void {
    if (s.visit) {
      if (m.t === "part" && shaped(m, ["t", "d"]) && typeof m.d === "string") return gotPart(s, p, m.d);
      return broken(s, p);
    }
    if (m.t === "m" && shaped(m, ["t", "d"]) && p.stage === "accepted") return deliver(s, p, m.d as JsonValue);
    if ((m.t === "try" || m.t === "sig") && p.stage === "accepted") return directReads(s, p, m);
    if (m.t === "joined" && shaped(m, ["t", "person"])) {
      const person = personOf(m.person);
      if (!person) return broken(s, p);
      s.people = s.people.filter((x) => x.participant !== person.participant);
      if (s.people.length >= MAX_PEOPLE) return broken(s, p);
      s.people.push(person);
      if (p.stage === "accepted") toPage(s, { t: "joined", person: { ...person } });
      return;
    }
    if (m.t === "left" && shaped(m, ["t", "participant"]) && isParticipant(m.participant) && p.stage === "accepted") {
      const participant = m.participant;
      s.people = s.people.filter((x) => x.participant !== participant);
      toPage(s, { t: "left", participant });
      return;
    }
    if (m.t === "welcome" && shaped(m, ["t"]) && s.joining) {
      const joining = s.joining;
      s.joining = undefined;
      cancel(s, joining.timer);
      p.stage = "accepted";
      joining.resolve({ ok: true, session: s.id });
      toPage(s, { t: "people", people: copyPeople(s.people) });
      return;
    }
    if (m.t === "refused" && shaped(m, ["t", "why"]) && s.joining) {
      return close(s, (typeof m.why === "string" && Object.hasOwn(REFUSED_WORDS, m.why) ? REFUSED_WORDS[m.why] : undefined) ?? HOST_BROKE);
    }
    broken(s, p);
  }

  // ---- the direct path

  // The star: a guest tries only with the host, the host only with a guest it accepted and asked. Neither end with
  // relay-only on ever connects, and the service never reads the discovery address: the transport does, at connect.
  // try and sig are sealed reliable messages of the service's own, never told to host.js or a page.
  function directReads(s: Live, p: Pair, m: Envelope): void {
    const transport = deps.transport;
    if (m.t === "try") {
      if (!shaped(m, ["t"])) return broken(s, p);
      if (!transport || deps.settings.relayOnly() || (s.role === "host" && !p.offered) || !p.path.begin()) return;
      if (s.role === "host") return transport.connect(s.id, p.remote, "caller");
      transport.connect(s.id, 0, "callee");
      if (!keep(s, p, JSON.stringify({ t: "try" }))) fallBack(s, p);
      return;
    }
    if (!shaped(m, ["t", "s"])) return broken(s, p);
    if (!transport || p.path.state === "relay") return;
    if (!p.path.signal("in")) return fallBack(s, p);
    transport.signal(s.id, p.remote, m.s as Signal);
  }

  // A signal the transport gives for the other end goes to it sealed, on the relay. Past the cap, or one too large for
  // the link, ends the attempt; so does one the other end's store cannot take.
  function signalOut(s: Live, p: Pair, sig: Signal): void {
    if (p.path.state === "relay") return;
    const text = JSON.stringify({ t: "sig", s: sig });
    if (!p.path.signal("out") || Buffer.byteLength(text, "utf8") > messageLimit(s) + ENVELOPE_BYTES || !keep(s, p, text)) fallBack(s, p);
  }

  // Back on the relay: the frame being sent and every one after it go there. What went direct and was not acknowledged
  // is sent again, and the other end is told to do the same; the counters drop anything that arrives twice.
  function fallBack(s: Live, p: Pair): void {
    if (s.over || p.gone || !p.path.fall()) return;
    deps.transport?.close(s.id, p.remote);
    p.sendFrom = p.kept[0]?.counter ?? p.next;
    p.ackDue = true;
    p.gap = true;
    sendAck(s, p);
    void pump(s, p);
    pathChanged(s);
  }

  // A guest's path is its pair's with the host. A host's is direct once every guest it accepted is direct.
  function pathOf(s: Live): "direct" | "relay" {
    const pairs = s.role === "guest" ? [s.pairs.get(0)] : [...s.pairs.values()].filter((p) => p.stage === "accepted");
    return pairs.length > 0 && pairs.every((p) => p?.path.state === "direct") ? "direct" : "relay";
  }

  function pathChanged(s: Live): void {
    const path = pathOf(s);
    if (s.over || s.joining || s.path === path) return;
    s.path = path;
    toPage(s, { t: "path", path });
  }

  // What the transport reports, for a pair of a session here that is trying or direct: anything else is ignored. Data
  // takes the same way in as the relay's, with the host's caps and the counters. Fresh bytes never travel direct.
  deps.transport?.on({
    signal: (session, peer, sig) => {
      const s = byId.get(session);
      const p = s?.pairs.get(peer);
      if (s && p && p.stage === "accepted") signalOut(s, p, sig);
    },
    data: (session, peer, kind, sealed) => {
      const s = byId.get(session);
      const p = s?.pairs.get(peer);
      if (s && p && p.path.state !== "relay" && sealed.length !== FRESH_BYTES) receive(s, peer, kind, sealed);
    },
    state: (session, peer, state) => {
      const s = byId.get(session);
      const p = s?.pairs.get(peer);
      if (!s || !p) return;
      if (state !== "direct") return fallBack(s, p);
      if (p.path.reached()) pathChanged(s);
    },
  });

  // ---- messages from this Lobby's own surfaces

  // The message as the service carries it, after the checks every sender gets: JSON, kind and size.
  function checked(s: Live, data: JsonValue, kind: Kind): { ok: true; text: string; bytes: number; copy(): JsonValue } | { ok: false; reason: string } {
    if (kind !== "reliable" && kind !== "fast") return refuse(NOT_KIND);
    const json = jsonOf(data);
    if (json === undefined) return refuse(NOT_JSON);
    if (Buffer.byteLength(json, "utf8") > messageLimit(s)) return refuse(TOO_LARGE);
    const text = `{"t":"m","d":${json}}`;
    return { ok: true, text, bytes: Buffer.byteLength(text, "utf8") + SEAL_OVERHEAD, copy: () => JSON.parse(json) as JsonValue };
  }

  function overRate(times: number[]): boolean {
    trim(times, deps.now());
    if (times.length >= MAX_MESSAGES_PER_SECOND) return true;
    times.push(deps.now());
    return false;
  }

  function sendTo(s: Live, p: Pair, text: string, kind: Kind): void {
    if (kind === "reliable") keep(s, p, text);
    else sendFast(s, p, text);
  }

  // Delivered on this machine, after the call returns, in the order sent.
  function locally(s: Live, to: "page" | "host", data: JsonValue): void {
    queueMicrotask(() => {
      if (s.over) return;
      if (to === "page") toPage(s, { t: "message", from: 0, data });
      else toHost(s, { t: "message", from: 0, data });
    });
  }

  // ---- the service

  const sessions: Sessions = {
    async open(microapp) {
      const problem = problemWith(microapp);
      if (problem !== undefined) return refuse(problem);
      // Read together, so a save during the waits below cannot pair one relay with another relay's key.
      const relay = deps.settings.relay();
      const accessKey = deps.settings.accessKey();
      if (relay === undefined) return refuse(NO_RELAY);
      const relayProblem = relayAddressProblem(relay, { allowLoopback });
      if (relayProblem !== undefined) return refuse(relayProblem);
      // No host's address is shown before they were told (design 6.8, and the product owner's decision of 2026-12-09,
      // issue #305): only the yes kept in session settings counts, and nothing is contacted until then.
      if (!deps.settings.relayOnly() && !deps.settings.hostNoticeSeen()) return refuse(directWords());
      const name = deps.registry.get(microapp)!.name;
      const attempt = { cancelled: false };
      attempts.set(microapp, attempt);
      try {
        let digest: string;
        try {
          digest = await deps.digestOf(microapp);
        } catch {
          return refuse(NO_DIGEST);
        }
        if (attempt.cancelled) return refuse(ENDED);
        const id = randomBytes(16).toString("hex");
        const key = newSessionKey();
        const relayed = relayDeps();
        const placed = await deps.openOnRelay(relayed.deps, { relay, session: id, as: "host", ...(accessKey === undefined ? {} : { accessKey }) });
        if (!placed.ok) return refuse(placed.reason);
        relayed.placed(placed.link);
        if (attempt.cancelled) {
          placed.link.leave();
          return refuse(ENDED);
        }
        const s = begin({ id, microapp, name, role: "host", key, relay, digest, link: placed.link });
        s.people = [{ participant: 0, name: deps.settings.name() }];
        s.hostRunning = true;
        attempts.delete(microapp);
        let started: Result;
        try {
          started = await deps.host.start(microapp, id);
        } catch {
          started = refuse(NOT_STARTED);
        }
        if (s.over) return refuse(ENDED);
        if (!started.ok) {
          s.hostRunning = false;
          close(s, started.reason, true);
          return refuse(started.reason);
        }
        toBoth(s, { t: "people", people: copyPeople(s.people) });
        return { ok: true, session: id };
      } finally {
        if (attempts.get(microapp) === attempt) attempts.delete(microapp);
      }
    },

    async join(invitation, name, opts) {
      const microapp = invitation?.microapp?.id;
      const problem = problemWith(microapp);
      if (problem !== undefined) return refuse(problem);
      const trimmed = typeof name === "string" ? cutName(name) : "";
      if (trimmed === "") return refuse(NO_NAME);
      const relayProblem = relayAddressProblem(invitation.relay, { allowLoopback });
      if (relayProblem !== undefined) return refuse(relayProblem);
      // No one's address is shown before they were told (design 6.8): nothing is contacted until then.
      if (!deps.settings.relayOnly() && opts?.sawAddressNotice !== true) return refuse(directWords());
      const attempt = { cancelled: false };
      attempts.set(microapp, attempt);
      try {
        let digest: string;
        try {
          digest = await deps.digestOf(microapp);
        } catch {
          return refuse(NO_DIGEST);
        }
        if (attempt.cancelled) return refuse(ENDED);
        const key = { bytes: new Uint8Array(invitation.key.bytes) };
        const relayed = relayDeps();
        const placed = await deps.openOnRelay(relayed.deps, { relay: invitation.relay, session: invitation.session, as: "guest" });
        if (!placed.ok) return refuse(placed.reason);
        relayed.placed(placed.link);
        if (attempt.cancelled) {
          placed.link.leave();
          return refuse(ENDED);
        }
        attempts.delete(microapp);
        return await new Promise((resolve) => {
          const s = begin({ id: invitation.session, microapp, name: invitation.microapp.name, role: "guest", key, relay: invitation.relay,
            digest, link: placed.link });
          s.joining = { resolve, name: trimmed, timer: later(s, ANSWER_MS, () => close(s, NO_ANSWER)) };
          pairWith(s, 0);
        });
      } finally {
        if (attempts.get(microapp) === attempt) attempts.delete(microapp);
      }
    },

    of(microapp) {
      const s = byMicroapp.get(microapp);
      if (!s || s.joining) return undefined;
      return { session: s.id, role: s.role, you: s.you, state: s.state, people: copyPeople(s.people), path: pathOf(s) };
    },

    inSession(microapp) {
      const s = byMicroapp.get(microapp);
      return s !== undefined && !s.joining;
    },

    invitation(session) {
      const s = byId.get(session);
      if (!s || s.role !== "host") return undefined;
      return writeInvitation({ relay: s.relay, session: s.id, key: s.key, microapp: { id: s.microapp, name: s.name, digest: s.digest } });
    },

    fromPage(microapp, data, kind) {
      const s = byMicroapp.get(microapp);
      if (!s || s.joining) return refuse(NOT_IN_SESSION);
      const m = checked(s, data, kind);
      if (!m.ok) return m;
      if (s.role === "host") {
        if (overRate(s.rate.page)) return refuse(TOO_FAST);
        locally(s, "host", m.copy());
        return { ok: true };
      }
      const p = s.pairs.get(0)!;
      if (kind === "reliable" && !fits(p, m.bytes)) return refuse(WAITING);
      if (overRate(s.rate.page)) return refuse(TOO_FAST);
      sendTo(s, p, m.text, kind);
      return { ok: true };
    },

    fromHost(session, to, data, kind) {
      const s = byId.get(session);
      if (!s || s.role !== "host") return refuse(NO_SESSION);
      const m = checked(s, data, kind);
      if (!m.ok) return m;
      const guests = [...s.pairs.values()].filter((p) => p.stage === "accepted" && (to === "all" || p.remote === to));
      if (to !== "all" && to !== 0 && guests.length === 0) return refuse(NO_PARTICIPANT);
      if (kind === "reliable" && guests.some((p) => !fits(p, m.bytes))) return refuse(WAITING);
      if (overRate(s.rate.host)) return refuse(TOO_FAST);
      if (to === "all" || to === 0) locally(s, "page", m.copy());
      for (const p of guests) sendTo(s, p, m.text, kind);
      return { ok: true };
    },

    onPage(microapp, cb) {
      let listeners = pageListeners.get(microapp);
      if (!listeners) pageListeners.set(microapp, (listeners = new Set()));
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
        if (listeners.size === 0 && pageListeners.get(microapp) === listeners) pageListeners.delete(microapp);
      };
    },

    onHost(session, cb) {
      const s = byId.get(session);
      if (!s || s.role !== "host") return () => {};
      let listeners = hostListeners.get(session);
      if (!listeners) hostListeners.set(session, (listeners = new Set()));
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },

    remove(session, participant) {
      const s = byId.get(session);
      if (!s || s.role !== "host") return;
      const p = s.pairs.get(participant);
      if (p) drop(s, p);
    },

    async leave(microapp) {
      const attempt = attempts.get(microapp);
      if (attempt) attempt.cancelled = true;
      const s = byMicroapp.get(microapp);
      if (s) close(s, s.role === "host" ? YOU_ENDED : YOU_LEFT);
    },

    async closeAll() {
      for (const attempt of attempts.values()) attempt.cancelled = true;
      for (const attempt of fetches) attempt.cancelled = true;
      for (const s of [...byId.values()]) close(s, s.role === "host" ? YOU_ENDED : YOU_LEFT);
      for (const s of [...visits]) close(s, NOT_FETCHED);
    },

    // Needs neither the microapp nor its permission, and is never in a session: it only fetches the host's copy.
    async fetchFolder(invitation, intoDir) {
      const relayProblem = relayAddressProblem(invitation.relay, { allowLoopback });
      if (relayProblem !== undefined) return refuse(relayProblem);
      const attempt = { cancelled: false };
      fetches.add(attempt);
      try {
        const relayed = relayDeps();
        const placed = await deps.openOnRelay(relayed.deps, { relay: invitation.relay, session: invitation.session, as: "guest" });
        if (!placed.ok) return refuse(placed.reason);
        relayed.placed(placed.link);
        if (attempt.cancelled) {
          placed.link.leave();
          return refuse(NOT_FETCHED);
        }
        const key = { bytes: new Uint8Array(invitation.key.bytes) };
        return await new Promise<Result>((resolve) => {
          const s = begin({ id: invitation.session, microapp: invitation.microapp.id, name: invitation.microapp.name, role: "guest", key,
            relay: invitation.relay, digest: invitation.microapp.digest, link: placed.link }, false);
          s.visit = { resolve, writer: receiveFolder(intoDir, deps.importLimits), timer: later(s, ANSWER_MS, () => close(s, NOT_FETCHED)),
            writes: Promise.resolve(), pending: 0 };
          visits.add(s);
          pairWith(s, 0);
        });
      } finally {
        fetches.delete(attempt);
      }
    },
  };
  return sessions;
}
