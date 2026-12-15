import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Signal, Transport } from "../host/transport";
import type { Grants } from "../microapps/grants";
import type { Microapp } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import { directWords } from "../microapps/words";
import { folderDigest } from "./digest";
import { MAX_SIGNALS } from "./direct";
import { JOIN_PAGE, LOBBY_LINK, readInvitation, relayAddressProblem, type Invitation } from "./invitation";
import { LOBBY_MAX_MESSAGE_BYTES, MAX_TEXT_BYTES, type openOnRelay, type RelayLink } from "./relay-client";
import { opener, sealer, type Sealer } from "./seal";
import { createSessions, MAX_MESSAGE_BYTES, MAX_MESSAGES_PER_SECOND, type SessionEvent, type Sessions } from "./service";
import { loadSessionSettings, type SessionSettings } from "./settings";
import { boundedSocket } from "./socket";
import type { Kind, RelayLimits } from "./wire";

// No test makes a socket: the relay is scripted, and the real socket is replaced by a spy.
vi.mock("./socket", () => ({ boundedSocket: vi.fn(() => ({ send() {}, close() {}, on() {} })) }));

// The real sealing, with every seal and open counted while it runs on the engine's thread pool, so settle() can wait
// for exactly that work to finish rather than for some amount of time.
const work = vi.hoisted(() => ({
  pending: 0,
  track<T>(p: Promise<T>): Promise<T> {
    work.pending++;
    return p.finally(() => {
      work.pending--;
    });
  },
}));
vi.mock("./seal", async (importOriginal) => {
  const real = await importOriginal<typeof import("./seal")>();
  const track = work.track;
  return {
    ...real,
    sealer: (key: import("./seal").SessionKey, stream: import("./seal").Stream) =>
      track(real.sealer(key, stream).then((s) => ({ seal: (plain: Uint8Array) => track(s.seal(plain)) }))),
    opener: (key: import("./seal").SessionKey, stream: import("./seal").Stream) => {
      const o = real.opener(key, stream);
      return { open: (sealed: Uint8Array) => track(o.open(sealed)) };
    },
  };
});

// The real folder transfer, counted the same way: the host's reading of a folder while it runs, but not while it waits
// for its turn to send, and each write of what a visitor receives.
vi.mock("./transfer", async (importOriginal) => {
  const real = await importOriginal<typeof import("./transfer")>();
  return {
    ...real,
    sendFolder: (dir: string, send: (chunk: Uint8Array) => Promise<void>) => {
      work.pending++;
      return real.sendFolder(dir, async (chunk) => {
        work.pending--;
        try {
          await send(chunk);
        } finally {
          work.pending++;
        }
      }).finally(() => {
        work.pending--;
      });
    },
    receiveFolder: (intoDir: string, limits: { maxFiles: number; maxBytes: number }) => {
      const writer = real.receiveFolder(intoDir, limits);
      return { write: (chunk: Uint8Array) => work.track(writer.write(chunk)) };
    },
  };
});

const RELAY = "wss://relay.example.com/lobby";
const IMPORT_LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const DIGEST = "d".repeat(64);
const OTHER_DIGEST = "e".repeat(64);
const MAX_KEPT = 512;
const WAITING = "The session is waiting for the other side.";
const TOO_LARGE = "The message is larger than this session allows.";
const TOO_FAST = "Messages were sent faster than this session allows.";
const NAME_TAKEN = "Someone in this session already uses that name.";
const OTHER_COPY = "Your copy of this microapp is not the same as the host's.";
const NOT_FETCHED = "The microapp could not be fetched from the host.";
const SAW = { sawAddressNotice: true };                          // the person saw the address notice before joining

type Events = Parameters<RelayLink["on"]>[0];
interface Frame { link: FakeLink; from: number; to: number; target?: FakeLink; kind: Kind; sealed: Uint8Array; away: boolean; at: number }
interface Place { host: FakeLink; guests: Map<number, FakeLink>; next: number }

// A relay in memory: frames wait in a queue until the test delivers them, so a test can lose or hold any of them.
class FakeRelay {
  limits: RelayLimits = { maxMessageBytes: 65_536, bytesPerSecond: 1_048_576 };
  places = new Map<string, Place>();
  links: FakeLink[] = [];
  sent: Frame[] = [];                                            // every frame any link was asked to send
  queue: (Frame | { run(): void })[] = [];
  lose?: (f: Frame) => boolean;
  hold?: (f: Frame) => boolean;
  openOnRelay = vi.fn<typeof openOnRelay>(async (_deps, req) => {
    if (req.as === "host") {
      const host = new FakeLink(this, 0);
      this.places.set(req.session, { host, guests: new Map(), next: 1 });
      host.place = this.places.get(req.session)!;
      return { ok: true, link: host };
    }
    const place = this.places.get(req.session);
    if (!place || place.host.over) return { ok: false, reason: "This session is not open on the relay." };
    const guest = new FakeLink(this, place.next++);
    guest.place = place;
    place.guests.set(guest.you, guest);
    this.later(() => place.host.events.arrived(guest.you));
    return { ok: true, link: guest };
  });

  later(run: () => void) {
    this.queue.push({ run });
  }

  // Delivers everything queued, and what that delivery queues in turn, except what is held.
  flush(): number {
    let n = 0;
    const held: Frame[] = [];
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      if ("run" in item) {
        item.run();
        n++;
        continue;
      }
      if (this.hold?.(item)) {
        held.push(item);
        continue;
      }
      n++;
      const to = item.target;
      if (!to || to.over || to.away || item.away || this.lose?.(item)) continue;
      to.events.data(item.from, item.kind, item.sealed);
    }
    this.queue.push(...held);
    return n;
  }

  framesFrom(link: FakeLink) {
    return this.sent.filter((f) => f.link === link);
  }
}

class FakeLink implements RelayLink {
  events: Events = { data() {}, arrived() {}, left() {}, state() {}, ended() {} };
  place!: Place;
  over = false;
  away = false;
  drops: number[] = [];
  leaves = 0;
  constructor(readonly relay: FakeRelay, readonly you: number) {
    relay.links.push(this);
  }
  get limits() {
    return { ...this.relay.limits };
  }
  send(to: number, kind: Kind, sealed: Uint8Array) {
    if (this.over) return { ok: false as const, reason: "The session has ended." };
    // The relay forwards in order, so the receiver is the one in the session when the frame was sent.
    const target = this.you === 0 ? this.place.guests.get(to) : this.place.host;
    const frame = { link: this, from: this.you, to: this.you === 0 ? to : 0, target, kind, sealed: new Uint8Array(sealed), away: this.away, at: Date.now() };
    this.relay.sent.push(frame);
    this.relay.queue.push(frame);
    return { ok: true as const };
  }
  drop(participant: number) {
    this.drops.push(participant);
    const guest = this.place.guests.get(participant);
    if (!guest) return;
    this.place.guests.delete(participant);
    this.relay.later(() => guest.end("The host removed you from the session."));
    this.relay.later(() => this.events.left(participant));
  }
  leave() {
    if (this.over) return;
    this.leaves++;
    this.over = true;
    if (this.you === 0) {
      for (const guest of this.place.guests.values()) this.relay.later(() => guest.end("The host ended the session."));
      this.place.guests.clear();
    } else if (this.place.guests.get(this.you) === this) {
      this.place.guests.delete(this.you);
      this.relay.later(() => {
        if (!this.place.host.over) this.place.host.events.left(this.you);
      });
    }
  }
  on(e: Events) {
    this.events = e;
  }
  // The relay link ends by itself, with the link's words.
  end(reason: string) {
    if (this.over) return;
    this.over = true;
    this.events.ended(reason);
  }
  goAway() {
    this.away = true;
    this.events.state("reconnecting");
  }
  comeBack() {
    this.away = false;
    this.events.state("connected");
  }
}

type TransportEvents = Parameters<Transport["on"]>[0];
type TransportCall = ["connect", string, number, "caller" | "callee"] | ["signal", string, number, Signal]
  | ["send", string, number, Kind, Uint8Array] | ["close", string, number | undefined] | ["on"];
const peerKey = (session: string, peer: number) => `${session}/${peer}`;

// A transport in memory, one for each Lobby, standing in for Task 96's page. It records every call, reports a state only
// when the test says so, and carries what is sent direct to the transport it is wired to, through the relay's queue so
// settle() delivers it. Closing a peer tells the other end "closed", as the page does when its channel goes.
class FakeTransport implements Transport {
  calls: TransportCall[] = [];
  events: TransportEvents | undefined;
  peers = new Set<string>();                                     // connected and not yet closed or reported gone
  direct = new Set<string>();                                    // reported direct
  far = new Map<number, { transport: FakeTransport; as: number }>();
  lying = false;                                                 // says direct, takes every send, and delivers and reports nothing
  lose?: (kind: Kind, sealed: Uint8Array) => boolean;
  constructor(readonly relay: FakeRelay) {}
  connect(session: string, peer: number, as: "caller" | "callee") {
    this.calls.push(["connect", session, peer, as]);
    this.peers.add(peerKey(session, peer));
  }
  signal(session: string, peer: number, s: Signal) {
    this.calls.push(["signal", session, peer, s]);
  }
  send(session: string, peer: number, kind: Kind, sealed: Uint8Array) {
    this.calls.push(["send", session, peer, kind, new Uint8Array(sealed)]);
    if (!this.direct.has(peerKey(session, peer))) return false;
    const far = this.far.get(peer);
    const copy = new Uint8Array(sealed);
    if (!this.lying && far && !this.lose?.(kind, copy)) {
      this.relay.later(() => {
        if (!far.transport.lying && far.transport.peers.has(peerKey(session, far.as))) far.transport.events?.data(session, far.as, kind, copy);
      });
    }
    return true;
  }
  close(session: string, peer?: number) {
    this.calls.push(["close", session, peer]);
    for (const [p, far] of this.far) {
      if ((peer !== undefined && p !== peer) || !this.forget(session, p) || this.lying) continue;
      this.relay.later(() => {
        if (far.transport.forget(session, far.as)) far.transport.events?.state(session, far.as, "closed");
      });
    }
    for (const k of [...this.peers]) if (k === peerKey(session, peer ?? -1) || (peer === undefined && k.startsWith(`${session}/`))) this.peers.delete(k);
  }
  on(e: TransportEvents) {
    this.calls.push(["on"]);
    this.events = e;
  }
  forget(session: string, peer: number): boolean {
    this.direct.delete(peerKey(session, peer));
    return this.peers.delete(peerKey(session, peer));
  }
  // The page reporting a state for one peer; a peer that failed or closed is forgotten, as Task 96's transport does.
  report(session: string, peer: number, s: "direct" | "failed" | "closed") {
    if (s === "direct") this.direct.add(peerKey(session, peer));
    else this.forget(session, peer);
    this.events?.state(session, peer, s);
  }
  of(name: TransportCall[0]) {
    return this.calls.filter((c) => c[0] === name);
  }
}

// The host's transport and a guest's, each the other's peer.
function wire(host: FakeTransport, guest: FakeTransport, guestNumber: number) {
  host.far.set(guestNumber, { transport: guest, as: 0 });
  guest.far.set(0, { transport: host, as: guestNumber });
}

// Delivers frames until no frame waits and no seal or open is running, on two turns of the event loop in a row (each turn
// drains every callback those left behind). It never reads the clock, so a loaded machine only makes it take longer;
// only setTimeout and Date are fake, and those move only when a test moves them.
async function settle(relay: FakeRelay): Promise<void> {
  let idle = 0;
  for (let turn = 0; idle < 2; turn++) {
    if (turn > 1_000_000) throw new Error("the scripted relay never settled");
    await new Promise((resolve) => setImmediate(resolve));
    if (relay.flush() > 0 || work.pending > 0) idle = 0;
    else idle++;
  }
}

// The host's address notice counts as seen unless a test says otherwise.
function fakeSettings(values: { relay?: string; name?: string; accessKey?: string; relayOnly?: boolean; hostNoticeSeen?: boolean },
  discovery: () => string | undefined = () => undefined): SessionSettings {
  return {
    relay: () => values.relay, accessKey: () => values.accessKey, relayOnly: () => values.relayOnly === true, discovery, ownRelay: () => true,
    name: () => values.name ?? "", set: async () => ({ ok: true }),
    openAllowed: () => false, allowOpen: async () => ({ ok: true }), forgetOpen: async () => undefined,
    hostNoticeSeen: () => values.hostNoticeSeen !== false,
    sawHostNotice: async () => {
      values.hostNoticeSeen = true;
      return { ok: true };
    },
  };
}

function lobby(relay: FakeRelay, opts: { name?: string; digest?: string; microapps?: string[]; allowLoopback?: boolean; dirs?: Record<string, string>;
  importLimits?: { maxFiles: number; maxBytes: number }; transport?: FakeTransport; relayOnly?: boolean; digestOf?: (microapp: string) => Promise<string> } = {}) {
  const apps = (opts.microapps ?? ["probe"]).map((id) =>
    ({ id, name: `The ${id} microapp`, version: "1.0.0", description: "", permissions: [], dir: opts.dirs?.[id] ?? `apps/${id}` }) as Microapp);
  const registry: MicroappRegistry = { list: () => [...apps], get: (id) => apps.find((m) => m.id === id) };
  const granted = new Set(apps.map((m) => m.id));
  const removing = new Set<string>();
  // switchOff is the person switching shared-sessions off in settings: has answers no, then every listener hears it.
  const grantListeners = new Set<(id: string, p: string, on: boolean) => void>();
  const grants = {
    has: (id: string, p: string) => granted.has(id) && p === "shared-sessions",
    onChange: (cb: (id: string, p: string, on: boolean) => void) => {
      grantListeners.add(cb);
      return () => grantListeners.delete(cb);
    },
  } as unknown as Grants;
  const switchOff = (id: string) => {
    granted.delete(id);
    for (const cb of [...grantListeners]) cb(id, "shared-sessions", false);
  };
  const values: { relay?: string; name?: string; accessKey?: string; relayOnly?: boolean; hostNoticeSeen?: boolean } = { relay: RELAY,
    name: opts.name ?? "Host", relayOnly: opts.relayOnly === true };
  const discovery = vi.fn(() => "stun:stun.example.com:3478");
  const hostEvents: SessionEvent[] = [];
  const gone = new Set<(session: string, reason: string) => void>();
  const host = {
    start: vi.fn(async (_microapp: string, session: string): Promise<{ ok: true } | { ok: false; reason: string }> => {
      sessions.onHost(session, (e) => hostEvents.push(e));
      return { ok: true };
    }),
    stop: vi.fn(),
    onGone: (cb: (session: string, reason: string) => void) => {
      gone.add(cb);
      return () => gone.delete(cb);
    },
  };
  const digestOf = vi.fn(opts.digestOf ?? (async () => opts.digest ?? DIGEST));
  const sessions = createSessions({
    registry, grants, settings: fakeSettings(values, discovery), host, openOnRelay: relay.openOnRelay, digestOf,
    removing: (id) => removing.has(id), now: () => Date.now(), importLimits: opts.importLimits ?? IMPORT_LIMITS, ...(opts.allowLoopback === undefined ? {} : { allowLoopback: opts.allowLoopback }),
    ...(opts.transport === undefined ? {} : { transport: opts.transport }),
  });
  const pages = new Map<string, SessionEvent[]>();
  for (const m of apps) {
    const events: SessionEvent[] = [];
    pages.set(m.id, events);
    sessions.onPage(m.id, (e) => events.push(e));
  }
  // The runner reporting that host.js went by itself.
  const hostGone = (session: string, reason: string) => {
    for (const cb of [...gone]) cb(session, reason);
  };
  return { sessions, host, hostEvents, hostGone, switchOff, page: pages.get(apps[0].id)!, pages, granted, removing, values, discovery, digestOf };
}
type Lobby = ReturnType<typeof lobby>;

async function opened(a: Lobby, microapp = "probe"): Promise<string> {
  const result = await a.sessions.open(microapp);
  if (!result.ok) throw new Error(result.reason);
  return result.session;
}

function invite(a: Lobby, session: string): Invitation {
  const read = readInvitation(a.sessions.invitation(session)!);
  if (!read.ok) throw new Error(read.reason);
  return read.invitation;
}

async function joined(relay: FakeRelay, b: Lobby, invitation: Invitation, name: string) {
  const result = b.sessions.join(invitation, name, SAW);
  await settle(relay);
  return result;
}

// A host with one guest, Ada, both live.
async function pairUp(relay = new FakeRelay()) {
  const a = lobby(relay);
  const session = await opened(a);
  const invitation = invite(a, session);
  const b = lobby(relay);
  expect(await joined(relay, b, invitation, "Ada")).toEqual({ ok: true, session });
  const hostLink = relay.links[0];
  const guestLink = relay.links[1];
  return { relay, a, b, session, invitation, hostLink, guestLink };
}

const messages = (events: SessionEvent[]) => events.flatMap((e) => (e.t === "message" ? [e.data] : []));
const ofType = (events: SessionEvent[], t: SessionEvent["t"]) => events.filter((e) => e.t === t);
// The sealed length of a message carrying this value.
const sealedLength = (data: unknown) => Buffer.byteLength(`{"t":"m","d":${JSON.stringify(data)}}`) + 40;

function contains(hay: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

// A guest written by hand, for what an honest Lobby never sends: it seals with the invitation's key itself.
async function handMadeGuest(relay: FakeRelay, invitation: Invitation) {
  const placed = await relay.openOnRelay(undefined as never, { relay: invitation.relay, session: invitation.session, as: "guest" });
  if (!placed.ok) throw new Error(placed.reason);
  const link = placed.link as FakeLink;
  const mine = crypto.getRandomValues(new Uint8Array(16));
  const stream = (kind: Kind, from: number, to: number, fresh: Uint8Array) => ({ session: invitation.session, kind, from, to, fresh });
  const openers = { reliable: opener(invitation.key, stream("reliable", 0, link.you, mine)), fast: opener(invitation.key, stream("fast", 0, link.you, mine)) };
  let sealers: Record<Kind, Promise<Sealer>> | undefined;
  const got: Record<string, unknown>[] = [];
  link.on({
    data: (_from, kind, sealed) => {
      if (!sealers) {
        sealers = { reliable: sealer(invitation.key, stream("reliable", link.you, 0, sealed)), fast: sealer(invitation.key, stream("fast", link.you, 0, sealed)) };
        return;
      }
      void openers[kind].open(sealed).then((r) => {
        if (r && r !== "repeat") got.push(JSON.parse(new TextDecoder().decode(r.plain)));
      });
    },
    arrived() {}, left() {}, state() {}, ended() {},
  });
  link.send(0, "reliable", mine);
  await settle(relay);
  return {
    link, got,
    async send(kind: Kind, m: unknown) {
      link.send(0, kind, await (await sealers![kind]).seal(new TextEncoder().encode(JSON.stringify(m))));
    },
  };
}

// Folders made for a test, removed after it.
const temps: string[] = [];

async function emptyDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "lobby-transfer-"));
  temps.push(dir);
  return dir;
}

// A microapp's folder of made-up files, at any depth.
async function folder(files: Record<string, string | Uint8Array>): Promise<string> {
  const dir = await emptyDir();
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

// A fetch run to its end. Time moves only once every frame, seal and file write has settled, and then only to the next
// timer, so a loaded machine makes it slower and never changes what it sees.
async function fetched(relay: FakeRelay, b: Lobby, invitation: Invitation, intoDir: string) {
  let result: Awaited<ReturnType<Sessions["fetchFolder"]>> | undefined;
  void b.sessions.fetchFolder(invitation, intoDir).then((r) => {
    result = r;
  });
  for (let turn = 0; ; turn++) {
    if (turn > 100_000) throw new Error("the fetch never finished");
    await settle(relay);
    if (result !== undefined) return result;
    vi.advanceTimersToNextTimer();
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.mocked(boundedSocket).mockClear();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// A time budget only: no result here depends on how fast the machine is.
describe("the session service", { timeout: 60_000 }, () => {
  it("open is refused without the permission, without a relay, while removing, and when already in a session", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    a.granted.delete("probe");
    expect(await a.sessions.open("probe")).toEqual({ ok: false, reason: "The Shared sessions switch is off for this microapp. Turn it on in Settings › Microapps." });
    a.granted.add("probe");
    a.values.relay = undefined;
    expect(await a.sessions.open("probe")).toEqual({ ok: false, reason: "Set a relay in settings first." });
    a.values.relay = RELAY;
    a.removing.add("probe");
    expect(await a.sessions.open("probe")).toEqual({ ok: false, reason: "That microapp is being removed." });
    a.removing.delete("probe");
    expect(await a.sessions.open("missing")).toEqual({ ok: false, reason: "That microapp is not installed." });
    expect(relay.openOnRelay).not.toHaveBeenCalled();

    const session = await opened(a);
    expect(await a.sessions.open("probe")).toEqual({ ok: false, reason: "That microapp is already in a session." });
    expect(await a.sessions.join(invite(a, session), "Ada", SAW)).toEqual({ ok: false, reason: "That microapp is already in a session." });
    expect(relay.openOnRelay).toHaveBeenCalledTimes(1);

    // join is refused the same way.
    const b = lobby(relay);
    b.granted.delete("probe");
    expect(await b.sessions.join(invite(a, session), "Ada", SAW)).toEqual({ ok: false, reason: "The Shared sessions switch is off for this microapp. Turn it on in Settings › Microapps." });
    b.granted.add("probe");
    b.removing.add("probe");
    expect(await b.sessions.join(invite(a, session), "Ada", SAW)).toEqual({ ok: false, reason: "That microapp is being removed." });
    b.removing.delete("probe");
    expect(await b.sessions.join(invite(a, session), "   ", SAW)).toEqual({ ok: false, reason: "Choose a name to join with." });
    expect(relay.openOnRelay).toHaveBeenCalledTimes(1);
  });

  it("open starts host.js and gives an invitation that reads back to this session", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    a.values.accessKey = "access-1";
    const session = await opened(a);
    expect(session).toMatch(/^[0-9a-f]{32}$/);
    expect(relay.openOnRelay.mock.calls[0][1]).toEqual({ relay: RELAY, session, as: "host", accessKey: "access-1" });
    expect(a.host.start).toHaveBeenCalledWith("probe", session);
    expect(a.sessions.of("probe")).toEqual({ session, role: "host", you: 0, state: "live", people: [{ participant: 0, name: "Host" }], path: "relay" });
    expect(a.sessions.inSession("probe")).toBe(true);

    const text = a.sessions.invitation(session)!;
    expect(text.startsWith(JOIN_PAGE)).toBe(true);
    const read = readInvitation(text);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.invitation.relay).toBe(RELAY);
    expect(read.invitation.session).toBe(session);
    expect(read.invitation.key.bytes).toHaveLength(32);
    expect(read.invitation.microapp).toEqual({ id: "probe", name: "The probe microapp", digest: DIGEST });
    expect(a.sessions.invitation("0".repeat(32))).toBeUndefined();

    // A guest's Lobby never hands out the invitation.
    const b = lobby(relay);
    expect(await joined(relay, b, read.invitation, "Ada")).toEqual({ ok: true, session });
    expect(b.sessions.invitation(session)).toBeUndefined();

    // A start that is refused leaves the link and returns the start's own reason.
    const c = lobby(relay, { microapps: ["other"] });
    c.host.start.mockResolvedValueOnce({ ok: false, reason: "host.js has an error." });
    expect(await c.sessions.open("other")).toEqual({ ok: false, reason: "host.js has an error." });
    expect(relay.links.at(-1)!.leaves).toBe(1);
    expect(c.sessions.inSession("other")).toBe(false);
    expect(c.host.stop).not.toHaveBeenCalled();
  });

  it("open sends the relay and access key in effect when it was called, whatever is saved while it waits", async () => {
    const OWN = "wss://own.example.com/lobby";
    const LATER = "wss://later.example.com/lobby";
    // The first digest is held until the test lets it go; later ones answer at once.
    const held = () => {
      let release!: (digest: string) => void;
      const first = new Promise<string>((resolve) => (release = resolve));
      let waited = false;
      return { release, digestOf: () => (waited ? Promise.resolve(DIGEST) : ((waited = true), first)) };
    };
    const relay = new FakeRelay();

    // The main relay is in effect with no key, and the person saves their own relay and key while the digest is read.
    const one = held();
    const a = lobby(relay, { digestOf: one.digestOf });
    const opening = a.sessions.open("probe");
    a.values.relay = OWN;
    a.values.accessKey = "access-saved-later";
    one.release(DIGEST);
    const first = await opening;
    if (!first.ok) throw new Error(first.reason);
    expect(relay.openOnRelay.mock.calls[0][1]).toEqual({ relay: RELAY, session: first.session, as: "host" });
    expect(relay.openOnRelay.mock.calls[0][1]).not.toHaveProperty("accessKey");
    expect(invite(a, first.session).relay).toBe(RELAY);

    // A key in effect at the call goes with its own relay, whatever replaces both during the wait.
    const two = held();
    const b = lobby(relay, { digestOf: two.digestOf });
    b.values.relay = OWN;
    b.values.accessKey = "access-1";
    const bOpening = b.sessions.open("probe");
    b.values.relay = LATER;
    b.values.accessKey = "access-2";
    two.release(DIGEST);
    const second = await bOpening;
    if (!second.ok) throw new Error(second.reason);
    expect(relay.openOnRelay.mock.calls[1][1]).toEqual({ relay: OWN, session: second.session, as: "host", accessKey: "access-1" });
    expect(invite(b, second.session).relay).toBe(OWN);

    // Once the first session ends, the next open uses what was saved during its wait.
    await a.sessions.leave("probe");
    const again = await opened(a);
    expect(relay.openOnRelay.mock.calls.at(-1)![1]).toEqual({ relay: OWN, session: again, as: "host", accessKey: "access-saved-later" });
    expect(invite(a, again).relay).toBe(OWN);
  });

  it("join sends its fresh bytes, then a sealed hello, and is live once the host accepts it", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    const session = await opened(a);
    const invitation = invite(a, session);
    const b = lobby(relay);
    // The hello is held back from the host.
    relay.hold = (f) => f.from === 1 && f.sealed.length > 16;
    let result: unknown;
    const joining = b.sessions.join(invitation, "  Ada  ", SAW).then((r) => (result = r));
    await settle(relay);
    const guestLink = relay.links[1];
    const hostLink = relay.links[0];
    const fromGuest = relay.framesFrom(guestLink);
    expect(fromGuest[0].sealed).toHaveLength(16);
    expect(fromGuest[0].kind).toBe("reliable");
    expect(fromGuest).toHaveLength(2);
    const hostFresh = relay.framesFrom(hostLink).filter((f) => f.to === 1)[0].sealed;
    expect(hostFresh).toHaveLength(16);
    const hello = await opener(invitation.key, { session, kind: "reliable", from: 1, to: 0, fresh: hostFresh }).open(fromGuest[1].sealed);
    if (hello === undefined || hello === "repeat") throw new Error("the hello did not open");
    expect(JSON.parse(new TextDecoder().decode(hello.plain))).toEqual({ t: "hello", name: "Ada", digest: DIGEST });

    expect(result).toBeUndefined();
    expect(b.sessions.of("probe")).toBeUndefined();
    expect(b.sessions.inSession("probe")).toBe(false);
    expect(ofType(a.hostEvents, "joined")).toHaveLength(0);

    relay.hold = undefined;
    await settle(relay);
    await joining;
    expect(result).toEqual({ ok: true, session });
    const people = [{ participant: 0, name: "Host" }, { participant: 1, name: "Ada" }];
    expect(b.sessions.of("probe")).toEqual({ session, role: "guest", you: 1, state: "live", people, path: "relay" });
    expect(a.sessions.of("probe")!.people).toEqual(people);
    expect(ofType(a.hostEvents, "joined")).toEqual([{ t: "joined", person: { participant: 1, name: "Ada" } }]);
    expect(ofType(a.page, "joined")).toEqual([{ t: "joined", person: { participant: 1, name: "Ada" } }]);
    expect(ofType(b.page, "people")).toEqual([{ t: "people", people }]);
  });

  it("a guest who left and whose number is handed out again cannot have its old messages replayed to the host", async () => {
    const { relay, a, b, guestLink, hostLink } = await pairUp();
    expect(b.sessions.fromPage("probe", { secret: 1 }, "reliable")).toEqual({ ok: true });
    expect(b.sessions.fromPage("probe", { secret: 2 }, "fast")).toEqual({ ok: true });
    await settle(relay);
    expect(messages(a.hostEvents)).toEqual([{ secret: 1 }, { secret: 2 }]);
    const old = relay.framesFrom(guestLink).map((f) => ({ kind: f.kind, sealed: f.sealed }));
    await b.sessions.leave("probe");
    await settle(relay);
    expect(ofType(a.hostEvents, "left")).toEqual([{ t: "left", participant: 1 }]);

    // A relay that hands number 1 out again, then plays the old guest's frames to the host.
    const before = a.hostEvents.length;
    hostLink.events.arrived(1);
    for (const f of old) hostLink.events.data(1, f.kind, f.sealed);
    await settle(relay);
    vi.advanceTimersByTime(1_000);
    await settle(relay);
    expect(a.hostEvents.slice(before).filter((e) => e.t === "joined" || e.t === "message")).toEqual([]);
    expect(a.sessions.of("probe")!.people).toEqual([{ participant: 0, name: "Host" }]);
  });

  it("a guest whose digest differs is refused and dropped, and host.js never hears of it", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    const session = await opened(a);
    const b = lobby(relay, { digest: OTHER_DIGEST });
    expect(await joined(relay, b, invite(a, session), "Ada")).toEqual({ ok: false, reason: OTHER_COPY });
    expect(relay.links[0].drops).toEqual([1]);
    expect(ofType(a.hostEvents, "joined")).toEqual([]);
    expect(ofType(a.hostEvents, "left")).toEqual([]);
    expect(a.sessions.of("probe")!.people).toEqual([{ participant: 0, name: "Host" }]);
    expect(b.sessions.inSession("probe")).toBe(false);
    expect(b.page).toEqual([]);
  });

  it("a guest whose name is taken, whatever its case, is refused with words that say so and can join under another", async () => {
    const { relay, a, b, invitation } = await pairUp();
    const c = lobby(relay);
    expect(await joined(relay, c, invitation, "aDA")).toEqual({ ok: false, reason: NAME_TAKEN });
    expect(await joined(relay, c, invitation, "HOST")).toEqual({ ok: false, reason: NAME_TAKEN });
    expect(relay.links[0].drops).toEqual([2, 3]);
    expect(ofType(a.hostEvents, "joined")).toHaveLength(1);
    expect(c.sessions.inSession("probe")).toBe(false);

    expect(await joined(relay, c, invitation, "Grace")).toEqual({ ok: true, session: invitation.session });
    const people = [{ participant: 0, name: "Host" }, { participant: 1, name: "Ada" }, { participant: 4, name: "Grace" }];
    expect(a.sessions.of("probe")!.people).toEqual(people);
    expect(b.sessions.of("probe")!.people).toEqual(people);
    expect(c.sessions.of("probe")!.people).toEqual(people);
    expect(ofType(b.page, "joined")).toEqual([{ t: "joined", person: { participant: 4, name: "Grace" } }]);
    expect(ofType(a.hostEvents, "joined").at(-1)).toEqual({ t: "joined", person: { participant: 4, name: "Grace" } });
  });

  it("a message from the host's own page reaches host.js without touching the relay", async () => {
    const { relay, a, b, session } = await pairUp();
    const sent = relay.sent.length;
    expect(a.sessions.fromPage("probe", { move: "e4" }, "reliable")).toEqual({ ok: true });
    expect(a.sessions.fromPage("probe", { move: "e5" }, "fast")).toEqual({ ok: true });
    await settle(relay);
    expect(ofType(a.hostEvents, "message")).toEqual([
      { t: "message", from: 0, data: { move: "e4" } }, { t: "message", from: 0, data: { move: "e5" } },
    ]);
    expect(relay.sent.length).toBe(sent);
    expect(messages(b.page)).toEqual([]);

    // host.js answers the host's own page the same way.
    expect(a.sessions.fromHost(session, 0, { ok: true }, "reliable")).toEqual({ ok: true });
    await settle(relay);
    expect(ofType(a.page, "message")).toEqual([{ t: "message", from: 0, data: { ok: true } }]);
    expect(relay.sent.length).toBe(sent);
  });

  it("a message over the size is refused at the sender", async () => {
    const { relay, a, b, session } = await pairUp();
    const sent = relay.sent.length;
    const over = "x".repeat(MAX_MESSAGE_BYTES - 1);            // its JSON, with the quotes, is one byte over
    expect(a.sessions.fromPage("probe", over, "reliable")).toEqual({ ok: false, reason: TOO_LARGE });
    expect(a.sessions.fromHost(session, "all", over, "reliable")).toEqual({ ok: false, reason: TOO_LARGE });
    expect(a.sessions.fromHost(session, 1, over, "fast")).toEqual({ ok: false, reason: TOO_LARGE });
    expect(b.sessions.fromPage("probe", over, "reliable")).toEqual({ ok: false, reason: TOO_LARGE });
    expect(b.sessions.fromPage("probe", "é".repeat(30_000), "fast")).toEqual({ ok: false, reason: TOO_LARGE });
    await settle(relay);
    expect(relay.sent.length).toBe(sent);

    const fits = "x".repeat(MAX_MESSAGE_BYTES - 2);
    expect(b.sessions.fromPage("probe", fits, "reliable")).toEqual({ ok: true });
    await settle(relay);
    expect(messages(a.hostEvents)).toEqual([fits]);
  });

  it("with a relay that allows 16 KB, a 20 KB message is refused at the sender", async () => {
    const relay = new FakeRelay();
    relay.limits = { maxMessageBytes: 16_384, bytesPerSecond: 1_048_576 };
    const { a, b, session } = await pairUp(relay);
    const sent = relay.sent.length;
    expect(b.sessions.fromPage("probe", "x".repeat(20_000), "reliable")).toEqual({ ok: false, reason: TOO_LARGE });
    expect(a.sessions.fromHost(session, 1, "x".repeat(20_000), "reliable")).toEqual({ ok: false, reason: TOO_LARGE });
    await settle(relay);
    expect(relay.sent.length).toBe(sent);

    // The largest message whose frame fits: 16,384 less the header, the seal and the envelope.
    const largest = 16_384 - 5 - 40 - 14;
    expect(b.sessions.fromPage("probe", "x".repeat(largest - 2), "reliable")).toEqual({ ok: true });
    expect(b.sessions.fromPage("probe", "x".repeat(largest - 1), "reliable")).toEqual({ ok: false, reason: TOO_LARGE });
    await settle(relay);
    expect(messages(a.hostEvents)).toEqual(["x".repeat(largest - 2)]);
    expect(Math.max(...relay.framesFrom(relay.links[1]).map((f) => f.sealed.length + 5))).toBe(16_384);
  });

  it("a message to all is sealed once for each guest", async () => {
    const { relay, a, b, session, invitation, hostLink } = await pairUp();
    const c = lobby(relay);
    expect(await joined(relay, c, invitation, "Grace")).toEqual({ ok: true, session });
    const data = { everyone: "hello to all of you" };
    expect(a.sessions.fromHost(session, "all", data, "reliable")).toEqual({ ok: true });
    await settle(relay);
    const copies = relay.framesFrom(hostLink).filter((f) => f.sealed.length === sealedLength(data));
    expect(copies.map((f) => f.to).sort()).toEqual([1, 2]);
    expect(Buffer.from(copies[0].sealed).equals(Buffer.from(copies[1].sealed))).toBe(false);
    expect(messages(b.page)).toEqual([data]);
    expect(messages(c.page)).toEqual([data]);
    expect(messages(a.page)).toEqual([data]);

    expect(a.sessions.fromHost(session, "all", { quick: 1 }, "fast")).toEqual({ ok: true });
    await settle(relay);
    expect(relay.framesFrom(hostLink).filter((f) => f.sealed.length === sealedLength({ quick: 1 })).map((f) => f.to).sort()).toEqual([1, 2]);
    expect(messages(b.page)).toEqual([data, { quick: 1 }]);
    expect(messages(c.page)).toEqual([data, { quick: 1 }]);
    expect(a.sessions.fromHost(session, 9, data, "reliable")).toEqual({ ok: false, reason: "There is no such participant in this session." });
  });

  it("reliable messages sent just before the connection drops arrive once, in order, after it resumes", async () => {
    const { relay, a, b, session, guestLink, hostLink } = await pairUp();
    // The guest's connection drops after the first two of five reach it.
    let n = 0;
    relay.lose = (f) => f.from === 0 && f.sealed.length === sealedLength({ n: 0 }) && ++n > 2;
    for (let i = 0; i < 5; i++) expect(a.sessions.fromHost(session, 1, { n: i }, "reliable")).toEqual({ ok: true });
    await settle(relay);
    expect(messages(b.page)).toEqual([{ n: 0 }, { n: 1 }]);
    relay.lose = undefined;
    guestLink.goAway();
    expect(ofType(b.page, "state")).toEqual([{ t: "state", state: "reconnecting" }]);
    expect(b.sessions.of("probe")!.state).toBe("reconnecting");
    guestLink.comeBack();
    await settle(relay);
    expect(messages(b.page)).toEqual([0, 1, 2, 3, 4].map((i) => ({ n: i })));

    // The host's own connection drops: what the guest sent meanwhile, and what the host sent, both arrive after it resumes.
    hostLink.goAway();
    expect(ofType(a.hostEvents, "state")).toEqual([{ t: "state", state: "reconnecting" }]);
    for (let i = 0; i < 4; i++) expect(b.sessions.fromPage("probe", { g: i }, "reliable")).toEqual({ ok: true });
    for (let i = 0; i < 3; i++) expect(a.sessions.fromHost(session, 1, { h: i }, "reliable")).toEqual({ ok: true });
    await settle(relay);
    expect(messages(a.hostEvents)).toEqual([]);
    hostLink.comeBack();
    await settle(relay);
    vi.advanceTimersByTime(1_000);
    await settle(relay);
    expect(messages(a.hostEvents)).toEqual([0, 1, 2, 3].map((i) => ({ g: i })));
    expect(messages(b.page)).toEqual([...[0, 1, 2, 3, 4].map((i) => ({ n: i })), ...[0, 1, 2].map((i) => ({ h: i }))]);
    expect(a.sessions.of("probe")!.state).toBe("live");
  });

  it("a reliable message whose earlier one was lost is held until that one arrives", async () => {
    const { relay, a, b, session } = await pairUp();
    let n = 0;
    relay.lose = (f) => f.from === 0 && f.sealed.length === sealedLength({ n: 0 }) && ++n === 2;
    for (let i = 0; i < 3; i++) a.sessions.fromHost(session, 1, { n: i }, "reliable");
    await settle(relay);
    expect(messages(b.page)).toEqual([{ n: 0 }]);
    // The guest reports the gap within 200 ms, and the host sends what followed the last one it had again.
    vi.advanceTimersByTime(200);
    await settle(relay);
    expect(messages(b.page)).toEqual([{ n: 0 }, { n: 1 }, { n: 2 }]);
    vi.advanceTimersByTime(1_000);
    await settle(relay);
    expect(messages(b.page)).toEqual([{ n: 0 }, { n: 1 }, { n: 2 }]);
  });

  it("the store of unacknowledged messages is bounded and says so when full", async () => {
    // By count: the guest's acknowledgements never arrive.
    const { relay, a, session } = await pairUp();
    relay.lose = (f) => f.from !== 0;
    let oks = 0;
    for (;;) {
      const r = a.sessions.fromHost(session, 1, { i: oks }, "reliable");
      if (r.ok) {
        oks++;
        continue;
      }
      if (r.reason === TOO_FAST) {
        vi.advanceTimersByTime(1_000);
        await settle(relay);
        continue;
      }
      expect(r.reason).toBe(WAITING);
      break;
    }
    // The three messages that welcomed the guest are kept too, since their acknowledgements were lost as well.
    expect(oks).toBe(MAX_KEPT - 3);
    expect(a.sessions.fromHost(session, "all", { more: true }, "reliable")).toEqual({ ok: false, reason: WAITING });
    expect(a.sessions.fromHost(session, 1, { fast: true }, "fast")).toEqual({ ok: true });
    // Once acknowledgements arrive again there is room: what is kept is sent again, and the guest answers it.
    relay.lose = undefined;
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(1_000);
      await settle(relay);
    }
    expect(a.sessions.fromHost(session, 1, { after: true }, "reliable")).toEqual({ ok: true });

    // By bytes: 4 MB of large messages fills it first.
    const big = await pairUp();
    big.relay.lose = (f) => f.from !== 0;
    const large = "x".repeat(MAX_MESSAGE_BYTES - 2);
    let bigOks = 0;
    while (big.a.sessions.fromHost(big.session, 1, large, "reliable").ok) bigOks++;
    expect(big.a.sessions.fromHost(big.session, 1, large, "reliable")).toEqual({ ok: false, reason: WAITING });
    // 4 MB, less the three small messages that welcomed the guest, holds 69 sealed messages of 60,054 bytes.
    expect(bigOks).toBe(69);
    expect(big.a.sessions.fromHost(big.session, 1, "small", "reliable")).toEqual({ ok: true });
  });

  it("a peer that never reads fills only what this side keeps for it, in both directions", async () => {
    // A guest whose host never acknowledges.
    const { relay, b, guestLink } = await pairUp();
    relay.lose = (f) => f.from === 0;
    let oks = 0;
    for (;;) {
      const r = b.sessions.fromPage("probe", { i: oks }, "reliable");
      if (r.ok) {
        oks++;
        continue;
      }
      if (r.reason === TOO_FAST) {
        vi.advanceTimersByTime(1_000);
        await settle(relay);
        continue;
      }
      expect(r.reason).toBe(WAITING);
      break;
    }
    // Only the hello was acknowledged before the host stopped reading.
    expect(oks).toBeGreaterThanOrEqual(MAX_KEPT - 1);
    expect(oks).toBeLessThanOrEqual(MAX_KEPT);
    // What it sends, resends included, is paced: never more frames in a second than the rate.
    const times = relay.framesFrom(guestLink).map((f) => f.at);
    for (const t of times) expect(times.filter((u) => u >= t && u < t + 1_000).length).toBeLessThanOrEqual(MAX_MESSAGES_PER_SECOND);
    expect(relay.links[0].drops).toEqual([]);

    // A relay that announces guest after guest: the host keeps at most 255 of them and drops the rest.
    const host = await pairUp();
    for (let p = 2; p < 400; p++) host.hostLink.events.arrived(p);
    expect(host.hostLink.drops).toEqual(Array.from({ length: 400 - 256 }, (_, i) => 256 + i));
  });

  it("fast messages are never sent again", async () => {
    const { relay, a, b, session, guestLink, hostLink } = await pairUp();
    relay.lose = (f) => f.from === 0 && f.sealed.length === sealedLength({ quick: 1 });
    expect(a.sessions.fromHost(session, 1, { quick: 1 }, "fast")).toEqual({ ok: true });
    await settle(relay);
    relay.lose = undefined;
    guestLink.goAway();
    guestLink.comeBack();
    await settle(relay);
    vi.advanceTimersByTime(2_000);
    await settle(relay);
    expect(relay.framesFrom(hostLink).filter((f) => f.sealed.length === sealedLength({ quick: 1 }))).toHaveLength(1);
    expect(messages(b.page)).toEqual([]);

    // While the host is away a fast message is not sent at all, then or later.
    hostLink.goAway();
    expect(a.sessions.fromHost(session, 1, { quick: 22 }, "fast")).toEqual({ ok: true });
    hostLink.comeBack();
    await settle(relay);
    vi.advanceTimersByTime(2_000);
    await settle(relay);
    expect(relay.framesFrom(hostLink).filter((f) => f.sealed.length === sealedLength({ quick: 22 }))).toHaveLength(0);
    expect(messages(b.page)).toEqual([]);
  });

  it("fast messages go out in the order they were sent, however their sealing finishes", async () => {
    const { relay, a, b, session } = await pairUp();
    for (let i = 0; i < 100; i++) expect(a.sessions.fromHost(session, 1, { f: i }, "fast")).toEqual({ ok: true });
    for (let i = 0; i < 100; i++) expect(b.sessions.fromPage("probe", { g: i }, "fast")).toEqual({ ok: true });
    await settle(relay);
    expect(messages(b.page)).toEqual(Array.from({ length: 100 }, (_, i) => ({ f: i })));
    expect(messages(a.hostEvents)).toEqual(Array.from({ length: 100 }, (_, i) => ({ g: i })));
  });

  it("a participant over the rate is dropped by the host's Lobby", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    const session = await opened(a);
    const invitation = invite(a, session);
    const guest = await handMadeGuest(relay, invitation);
    await guest.send("reliable", { t: "hello", name: "Flood", digest: DIGEST });
    await settle(relay);
    expect(guest.got.at(-1)).toEqual({ t: "welcome" });
    expect(ofType(a.hostEvents, "joined")).toEqual([{ t: "joined", person: { participant: 1, name: "Flood" } }]);

    // At the rate, everything arrives.
    vi.advanceTimersByTime(2_000);
    for (let i = 0; i < MAX_MESSAGES_PER_SECOND; i++) await guest.send("reliable", { t: "m", d: { i } });
    await settle(relay);
    expect(messages(a.hostEvents)).toHaveLength(MAX_MESSAGES_PER_SECOND);
    expect(relay.links[0].drops).toEqual([]);

    // One over it within a second, and the guest is dropped before host.js sees any of that traffic beyond the limit.
    vi.advanceTimersByTime(2_000);
    const before = messages(a.hostEvents).length;
    for (let i = 0; i < MAX_MESSAGES_PER_SECOND + 1; i++) await guest.send("reliable", { t: "m", d: { flood: i } });
    await settle(relay);
    expect(relay.links[0].drops).toEqual([guest.link.you]);
    expect(messages(a.hostEvents).length - before).toBeLessThanOrEqual(MAX_MESSAGES_PER_SECOND);
    expect(messages(a.hostEvents).slice(before)).not.toContainEqual({ flood: MAX_MESSAGES_PER_SECOND });
    expect(ofType(a.hostEvents, "left")).toEqual([{ t: "left", participant: 1 }]);
    expect(a.sessions.of("probe")!.people).toEqual([{ participant: 0, name: "Host" }]);
  });

  it("a message over the rate is refused at the sender", async () => {
    const { relay, a, b, session } = await pairUp();
    for (let i = 0; i < MAX_MESSAGES_PER_SECOND; i++) expect(b.sessions.fromPage("probe", i, "fast").ok).toBe(true);
    expect(b.sessions.fromPage("probe", "one more", "reliable")).toEqual({ ok: false, reason: TOO_FAST });
    for (let i = 0; i < MAX_MESSAGES_PER_SECOND; i++) expect(a.sessions.fromHost(session, "all", i, "fast").ok).toBe(true);
    expect(a.sessions.fromHost(session, "all", "one more", "fast")).toEqual({ ok: false, reason: TOO_FAST });
    await settle(relay);
    vi.advanceTimersByTime(1_000);
    expect(b.sessions.fromPage("probe", "later", "reliable")).toEqual({ ok: true });
    await settle(relay);
    expect(relay.links[0].drops).toEqual([]);
  });

  it("a guest whose message is over the size is dropped by the host's Lobby before host.js sees it", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    const session = await opened(a);
    const guest = await handMadeGuest(relay, invite(a, session));
    await guest.send("reliable", { t: "hello", name: "Big", digest: DIGEST });
    await settle(relay);
    await guest.send("reliable", { t: "m", d: "x".repeat(MAX_MESSAGE_BYTES - 1) });
    await settle(relay);
    expect(relay.links[0].drops).toEqual([1]);
    expect(messages(a.hostEvents)).toEqual([]);
    expect(ofType(a.hostEvents, "left")).toEqual([{ t: "left", participant: 1 }]);
  });

  it("a second bare frame, or a first frame of another length, ends that pairing", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    const session = await opened(a);
    const invitation = invite(a, session);
    const guest = await handMadeGuest(relay, invitation);
    guest.link.send(0, "reliable", new Uint8Array(16));
    await settle(relay);
    expect(relay.links[0].drops).toEqual([1]);

    const placed = await relay.openOnRelay(undefined as never, { relay: RELAY, session, as: "guest" });
    if (!placed.ok) throw new Error(placed.reason);
    await settle(relay);
    placed.link.send(0, "reliable", new Uint8Array(17));
    await settle(relay);
    expect(relay.links[0].drops).toEqual([1, 2]);
    expect(ofType(a.hostEvents, "joined")).toEqual([]);

    // On a guest, a second bare frame from the host ends the session.
    const b = lobby(relay);
    expect(await joined(relay, b, invitation, "Ada")).toEqual({ ok: true, session });
    relay.links[0].send(3, "reliable", new Uint8Array(16));
    await settle(relay);
    expect(b.sessions.inSession("probe")).toBe(false);
    expect(ofType(b.page, "ended")).toEqual([{ t: "ended", reason: "The host sent something Lobby does not accept." }]);
  });

  it("a join the host never answers ends after 30 seconds", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    const session = await opened(a);
    relay.lose = (f) => f.from === 0;
    const b = lobby(relay);
    const joining = b.sessions.join(invite(a, session), "Ada", SAW);
    await settle(relay);
    vi.advanceTimersByTime(30_000);
    expect(await joining).toEqual({ ok: false, reason: "The host did not answer." });
    expect(relay.links[1].leaves).toBe(1);
    expect(b.sessions.inSession("probe")).toBe(false);
  });

  it("no frame sent to the relay holds the key or any plain text", async () => {
    const { relay, a, b, session, invitation } = await pairUp(new FakeRelay());
    const secret = "a distinctive message: the quick brown fox";
    const c = lobby(relay, { digest: OTHER_DIGEST });
    expect(await joined(relay, c, invitation, "Refused Guestname")).toEqual({ ok: false, reason: OTHER_COPY });
    const d = lobby(relay);
    expect(await joined(relay, d, invitation, "Distinctive Guestname")).toEqual({ ok: true, session });
    b.sessions.fromPage("probe", { secret }, "reliable");
    b.sessions.fromPage("probe", { secret }, "fast");
    a.sessions.fromHost(session, "all", { secret }, "reliable");
    a.sessions.fromHost(session, 1, { secret }, "fast");
    await settle(relay);
    vi.advanceTimersByTime(1_000);
    await settle(relay);
    expect(messages(a.hostEvents)).toEqual([{ secret }, { secret }]);
    expect(messages(d.page)).toEqual([{ secret }]);

    const key = invitation.key.bytes;
    const needles = [key, ...[Buffer.from(key).toString("hex"), Buffer.from(key).toString("base64url"), secret, "Distinctive Guestname",
      "Refused Guestname", "Ada", DIGEST].map((t) => new TextEncoder().encode(t))];
    expect(relay.sent.length).toBeGreaterThan(10);
    for (const frame of relay.sent) {
      for (const needle of needles) expect(contains(frame.sealed, needle)).toBe(false);
    }
  });

  it("no error or log line holds the key", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const said: unknown[] = [];
    const track = async <T>(p: Promise<T>) => {
      try {
        const r = await p;
        said.push(r);
        return r;
      } catch (e) {
        said.push(String(e), (e as Error)?.stack);
        throw e;
      }
    };
    const { relay, a, b, session, invitation, hostLink } = await pairUp();
    await track(a.sessions.open("probe"));
    const c = lobby(relay, { digest: OTHER_DIGEST });
    await track(joined(relay, c, invitation, "Carol"));
    const d = lobby(relay);
    await track(joined(relay, d, invitation, "ada"));
    await track(joined(relay, d, invitation, ""));
    await track(d.sessions.join({ ...invitation, relay: "ws://relay.example.com" }, "Dee", SAW));
    said.push(b.sessions.fromPage("probe", "x".repeat(MAX_MESSAGE_BYTES), "reliable"));
    said.push(a.sessions.fromHost(session, 7, 1, "reliable"));
    said.push(a.sessions.fromHost("0".repeat(32), 1, 1, "reliable"));
    said.push(b.sessions.fromPage("probe", 1, "sideways" as Kind));
    const e = lobby(relay);
    expect(await joined(relay, e, invitation, "Eve")).toEqual({ ok: true, session });
    a.sessions.remove(session, 4);
    await settle(relay);
    hostLink.end("The relay could not be reached.");
    await settle(relay);
    await track(a.sessions.closeAll());
    await track(b.sessions.closeAll());
    for (const l of [a, b, c, d, e]) said.push(l.page, l.hostEvents);

    const key = invitation.key.bytes;
    const secrets = [Buffer.from(key).toString("hex"), Buffer.from(key).toString("base64url"), JOIN_PAGE, LOBBY_LINK];
    const text = JSON.stringify(said) + JSON.stringify(spies.map((s) => s.mock.calls));
    expect(said.filter((x) => typeof x === "object" && x !== null && "reason" in x).length).toBeGreaterThan(5);
    expect(text).toContain("The relay could not be reached.");
    for (const s of secrets) expect(text).not.toContain(s);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("the relay ending ends the session, stops host.js and tells every surface", async () => {
    const { relay, a, b, session, hostLink, guestLink } = await pairUp();
    hostLink.goAway();
    expect(ofType(a.page, "state")).toEqual([{ t: "state", state: "reconnecting" }]);
    expect(ofType(a.hostEvents, "state")).toEqual([{ t: "state", state: "reconnecting" }]);
    hostLink.end("The relay could not be reached.");
    expect(a.host.stop).toHaveBeenCalledWith(session);
    expect(ofType(a.page, "ended")).toEqual([{ t: "ended", reason: "The relay could not be reached." }]);
    expect(ofType(a.hostEvents, "ended")).toEqual([{ t: "ended", reason: "The relay could not be reached." }]);
    expect(a.sessions.of("probe")).toBeUndefined();
    expect(a.sessions.inSession("probe")).toBe(false);
    expect(a.sessions.fromPage("probe", 1, "reliable")).toEqual({ ok: false, reason: "That microapp is not in a session." });

    guestLink.end("The relay could not be reached.");
    expect(ofType(b.page, "ended")).toEqual([{ t: "ended", reason: "The relay could not be reached." }]);
    expect(b.sessions.of("probe")).toBeUndefined();
    expect(b.host.stop).not.toHaveBeenCalled();
    await settle(relay);
    expect(vi.getTimerCount()).toBe(0);
    // The microapp can open a new session afterwards.
    expect((await a.sessions.open("probe")).ok).toBe(true);
  });

  it("host.js going away ends the session with the runner's words", async () => {
    const { relay, a, b, session, hostLink } = await pairUp();
    const CRASHED = "This microapp's host.js stopped unexpectedly, so the session ended.";
    a.hostGone(session, CRASHED);
    expect(hostLink.leaves).toBe(1);
    // It went by itself, so it is not stopped again.
    expect(a.host.stop).not.toHaveBeenCalled();
    expect(ofType(a.page, "ended")).toEqual([{ t: "ended", reason: CRASHED }]);
    expect(ofType(a.hostEvents, "ended")).toEqual([{ t: "ended", reason: CRASHED }]);
    expect(a.sessions.of("probe")).toBeUndefined();
    await settle(relay);
    expect(ofType(b.page, "ended")).toEqual([{ t: "ended", reason: "The host ended the session." }]);

    // A report for a session that is over, an unknown one, or one this Lobby only joined does nothing.
    a.hostGone(session, CRASHED);
    a.hostGone("0".repeat(32), CRASHED);
    b.hostGone(session, CRASHED);
    expect(ofType(a.page, "ended")).toHaveLength(1);
    expect(ofType(b.page, "ended")).toHaveLength(1);
    expect(hostLink.leaves).toBe(1);
    await settle(relay);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a host leaving ends it for the guests", async () => {
    const { relay, a, b, session, invitation, hostLink } = await pairUp();
    const c = lobby(relay);
    expect(await joined(relay, c, invitation, "Grace")).toEqual({ ok: true, session });
    await a.sessions.leave("probe");
    expect(hostLink.leaves).toBe(1);
    expect(a.host.stop).toHaveBeenCalledWith(session);
    expect(ofType(a.page, "ended")).toEqual([{ t: "ended", reason: "You ended the session." }]);
    await settle(relay);
    for (const guest of [b, c]) {
      expect(ofType(guest.page, "ended")).toEqual([{ t: "ended", reason: "The host ended the session." }]);
      expect(guest.sessions.of("probe")).toBeUndefined();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("switching shared-sessions off ends the microapp's session", async () => {
    // The host's switch: its session ends as if it had left, host.js stops, and the guests are told the host ended it.
    const { relay, a, b, session, hostLink } = await pairUp();
    a.switchOff("probe");
    expect(hostLink.leaves).toBe(1);
    expect(a.host.stop).toHaveBeenCalledWith(session);
    expect(ofType(a.page, "ended")).toEqual([{ t: "ended", reason: "You ended the session." }]);
    expect(a.sessions.of("probe")).toBeUndefined();
    await settle(relay);
    expect(ofType(b.page, "ended")).toEqual([{ t: "ended", reason: "The host ended the session." }]);
    expect(b.sessions.of("probe")).toBeUndefined();

    // A guest's switch: that guest leaves, and the host's session goes on without it.
    const c = lobby(relay);
    const next = await opened(c);
    const d = lobby(relay);
    expect(await joined(relay, d, invite(c, next), "Ada")).toEqual({ ok: true, session: next });
    d.switchOff("probe");
    expect(ofType(d.page, "ended")).toEqual([{ t: "ended", reason: "You left the session." }]);
    expect(d.sessions.of("probe")).toBeUndefined();
    await settle(relay);
    expect(c.sessions.of("probe")!.people).toEqual([{ participant: 0, name: "Host" }]);

    // Another microapp's switch ends nothing.
    const e = lobby(relay, { microapps: ["probe", "other"] });
    await opened(e);
    e.switchOff("other");
    expect(e.sessions.of("probe")?.role).toBe("host");

    // A session that went direct: the host's switch also closes its transport's peers, so the guest's side goes too.
    const direct = await directPair();
    expect(direct.a.sessions.of("probe")!.path).toBe("direct");
    direct.a.switchOff("probe");
    expect(direct.ta.of("close")).toContainEqual(["close", direct.session, undefined]);
    expect(direct.a.sessions.of("probe")).toBeUndefined();
    await settle(direct.relay);
    expect(ofType(direct.b.page, "ended")).toEqual([{ t: "ended", reason: "The host ended the session." }]);
    expect(direct.b.sessions.of("probe")).toBeUndefined();
  });

  it("remove drops that participant and tells host.js", async () => {
    const { relay, a, b, session, invitation, hostLink } = await pairUp();
    const c = lobby(relay);
    expect(await joined(relay, c, invitation, "Grace")).toEqual({ ok: true, session });
    a.sessions.remove(session, 1);
    expect(hostLink.drops).toEqual([1]);
    expect(ofType(a.hostEvents, "left")).toEqual([{ t: "left", participant: 1 }]);
    await settle(relay);
    expect(ofType(a.hostEvents, "left")).toEqual([{ t: "left", participant: 1 }]);
    expect(ofType(a.page, "left")).toEqual([{ t: "left", participant: 1 }]);
    const people = [{ participant: 0, name: "Host" }, { participant: 2, name: "Grace" }];
    expect(a.sessions.of("probe")!.people).toEqual(people);
    expect(c.sessions.of("probe")!.people).toEqual(people);
    expect(ofType(c.page, "left")).toEqual([{ t: "left", participant: 1 }]);
    expect(ofType(b.page, "ended")).toEqual([{ t: "ended", reason: "The host removed you from the session." }]);
    expect(a.sessions.fromHost(session, 1, "hi", "reliable")).toEqual({ ok: false, reason: "There is no such participant in this session." });

    // Removing is not a ban: the same invitation joins again.
    expect(await joined(relay, b, invitation, "Ada")).toEqual({ ok: true, session });
  });

  it("closeAll leaves no link open", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay, { microapps: ["probe", "other"] });
    const b = lobby(relay, { microapps: ["probe", "other"] });
    const mine = await opened(a, "probe");
    const theirs = await opened(b, "other");
    expect(await joined(relay, a, invite(b, theirs), "Ada")).toEqual({ ok: true, session: theirs });
    expect(await joined(relay, b, invite(a, mine), "Bea")).toEqual({ ok: true, session: mine });
    const aLinks = [relay.links[0], relay.links[2]];
    await a.sessions.closeAll();
    for (const link of aLinks) expect(link.over).toBe(true);
    expect(a.host.stop).toHaveBeenCalledWith(mine);
    expect(a.sessions.inSession("probe")).toBe(false);
    expect(a.sessions.inSession("other")).toBe(false);
    await settle(relay);
    await b.sessions.closeAll();
    expect(relay.links.every((l) => l.over)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starting Lobby and opening a microapp opens no socket", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lobby-sessions-"));
    try {
      const saved = await loadSessionSettings(dir, { allowLoopback: false });
      expect(await saved.set({ relay: RELAY, discovery: "" })).toEqual({ ok: true });
      const settings = await loadSessionSettings(dir, { allowLoopback: false });
      expect(settings.relay()).toBe(RELAY);
      const app = { id: "probe", name: "Probe", version: "1.0.0", description: "", permissions: [], dir: "apps/probe" } as Microapp;
      const openOn = vi.fn<typeof openOnRelay>();
      const sessions = createSessions({
        registry: { list: () => [app], get: (id) => (id === "probe" ? app : undefined) },
        grants: { has: () => true, onChange: () => () => {} } as unknown as Grants,
        settings, host: { start: vi.fn(), stop: vi.fn() }, openOnRelay: openOn, digestOf: vi.fn(async () => DIGEST),
        removing: () => false, now: () => Date.now(), importLimits: IMPORT_LIMITS,
      });
      expect(sessions.of("probe")).toBeUndefined();
      expect(sessions.inSession("probe")).toBe(false);
      sessions.onPage("probe", () => {});
      expect(sessions.invitation("0".repeat(32))).toBeUndefined();
      expect(openOn).not.toHaveBeenCalled();
      expect(boundedSocket).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a relay address relayAddressProblem refuses is refused before openOnRelay is called", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    a.values.relay = "ws://relay.example.com";
    expect(await a.sessions.open("probe")).toEqual({ ok: false, reason: relayAddressProblem("ws://relay.example.com") });
    a.values.relay = "ws://127.0.0.1:4100";
    expect(await a.sessions.open("probe")).toEqual({ ok: false, reason: relayAddressProblem("ws://127.0.0.1:4100") });
    a.values.relay = RELAY;
    const session = await opened(a);
    const b = lobby(relay);
    const loopback = { ...invite(a, session), relay: "ws://127.0.0.1:4100" };
    expect(await b.sessions.join(loopback, "Ada", SAW)).toEqual({ ok: false, reason: relayAddressProblem("ws://127.0.0.1:4100") });
    expect(relay.openOnRelay).toHaveBeenCalledTimes(1);

    // With the test flag, the loopback relay passes, and the connection is made only through the bounded socket.
    const tester = lobby(relay, { allowLoopback: true });
    relay.openOnRelay.mockImplementationOnce(async (deps) => {
      deps.connect("ws://127.0.0.1:4100");
      return { ok: false, reason: "The relay could not be reached." };
    });
    expect(await tester.sessions.join(loopback, "Ada", SAW)).toEqual({ ok: false, reason: "The relay could not be reached." });
    expect(boundedSocket).toHaveBeenCalledTimes(1);
    const [url, opts] = vi.mocked(boundedSocket).mock.calls[0];
    expect(url).toBe("ws://127.0.0.1:4100");
    expect(opts.maxText).toBe(MAX_TEXT_BYTES);
    expect(opts.allowLoopback).toBe(true);
    expect(opts.maxBinary()).toBe(LOBBY_MAX_MESSAGE_BYTES);
  });

  it("the guest's Lobby fetches the folder as a visitor and leaves", async () => {
    const relay = new FakeRelay();
    const probe = await folder({ "lobby.json": '{"id":"probe"}', "page.html": "<p>probe</p>", "art/deep/big.bin": randomBytes(100_000) });
    const a = lobby(relay, { dirs: { probe } });
    const session = await opened(a);
    // The guest holds neither the microapp nor any permission.
    const b = lobby(relay, { microapps: ["other"] });
    b.granted.clear();
    const seen: SessionEvent[] = [];
    b.sessions.onPage("probe", (e) => seen.push(e));
    const into = await emptyDir();
    expect(await fetched(relay, b, invite(a, session), into)).toEqual({ ok: true });
    expect(await folderDigest(into)).toBe(await folderDigest(probe));
    const visitor = relay.links[1];
    expect(visitor.leaves).toBe(1);
    expect(b.sessions.of("probe")).toBeUndefined();
    expect(b.sessions.inSession("probe")).toBe(false);
    expect(seen).toEqual([]);
    expect(b.page).toEqual([]);

    // It never blocks a join: the same Lobby joins the session afterwards as anyone does.
    const c = lobby(relay);
    expect(await joined(relay, c, invite(a, session), "Ada")).toEqual({ ok: true, session });
    // A relay address relayAddressProblem refuses is refused before openOnRelay is called.
    const calls = relay.openOnRelay.mock.calls.length;
    const refusedRelay = { ...invite(a, session), relay: "ws://relay.example.com" };
    expect(await b.sessions.fetchFolder(refusedRelay, into)).toEqual({ ok: false, reason: relayAddressProblem("ws://relay.example.com") });
    expect(relay.openOnRelay.mock.calls.length).toBe(calls);
  });

  it("a fetch the host never answers ends after 30 seconds, and one past the import limits ends at once", async () => {
    const relay = new FakeRelay();
    const probe = await folder({ "a.txt": "a", "b.txt": "b", "c.txt": "c" });
    const a = lobby(relay, { dirs: { probe } });
    const invitation = invite(a, await opened(a));
    relay.lose = (f) => f.from === 0;
    const b = lobby(relay, { microapps: ["other"] });
    const fetching = b.sessions.fetchFolder(invitation, await emptyDir());
    await settle(relay);
    vi.advanceTimersByTime(30_000);
    expect(await fetching).toEqual({ ok: false, reason: NOT_FETCHED });
    expect(relay.links[1].leaves).toBe(1);
    relay.lose = undefined;

    const small = lobby(relay, { microapps: ["other"], importLimits: { maxFiles: 2, maxBytes: 1_000 } });
    const into = await emptyDir();
    expect(await fetched(relay, small, invitation, into)).toEqual({ ok: false, reason: "The folder holds more files than the limit allows." });
    expect(relay.links[2].leaves).toBe(1);
    expect((await readdir(into)).sort()).toEqual(["a.txt", "b.txt"]);
  });

  it("the host sends only its session's own microapp, once to each visitor", async () => {
    const relay = new FakeRelay();
    const probe = await folder({ "lobby.json": '{"id":"probe"}', "page.html": "the probe's page" });
    const other = await folder({ "lobby.json": '{"id":"other"}', "secret.txt": "the other microapp's own file" });
    const a = lobby(relay, { microapps: ["probe", "other"], dirs: { probe, other } });
    const session = await opened(a, "probe");
    const invitation = invite(a, session);
    // Each visitor gets the session's own microapp, whichever microapp its invitation names.
    for (const named of [invitation, { ...invitation, microapp: { ...invitation.microapp, id: "other" } }]) {
      const into = await emptyDir();
      expect(await fetched(relay, lobby(relay, { microapps: ["unrelated"] }), named, into)).toEqual({ ok: true });
      expect((await readdir(into)).sort()).toEqual(["lobby.json", "page.html"]);
      expect(await folderDigest(into)).toBe(await folderDigest(probe));
    }

    // A second fetch from the same participant drops it, and so does a fetch that tries to name a microapp.
    const twice = await handMadeGuest(relay, invitation);
    await twice.send("reliable", { t: "fetch" });
    await settle(relay);
    expect(twice.got.some((m) => m.t === "part")).toBe(true);
    expect(relay.links[0].drops).toEqual([]);
    await twice.send("reliable", { t: "fetch" });
    await settle(relay);
    expect(relay.links[0].drops).toEqual([twice.link.you]);
    const naming = await handMadeGuest(relay, invitation);
    await naming.send("reliable", { t: "fetch", id: "other" });
    await settle(relay);
    expect(relay.links[0].drops).toEqual([twice.link.you, naming.link.you]);
    expect(naming.got.filter((m) => m.t === "part")).toEqual([]);
    expect(ofType(a.hostEvents, "joined")).toEqual([]);

    // A folder that cannot be read drops the visitor.
    const unread = new FakeRelay();
    const c = lobby(unread);
    const lost = await handMadeGuest(unread, invite(c, await opened(c)));
    await lost.send("reliable", { t: "fetch" });
    await settle(unread);
    expect(unread.links[0].drops).toEqual([lost.link.you]);
  });

  it("a visitor is never announced to host.js", async () => {
    const relay = new FakeRelay();
    const probe = await folder({ "lobby.json": '{"id":"probe"}', "page.html": "the probe's page" });
    const a = lobby(relay, { dirs: { probe } });
    const session = await opened(a);
    const invitation = invite(a, session);
    const b = lobby(relay);
    expect(await joined(relay, b, invitation, "Ada")).toEqual({ ok: true, session });
    const before = { host: a.hostEvents.length, page: a.page.length, guest: b.page.length };

    // One visitor that stays, and one that fetches and leaves.
    const staying = await handMadeGuest(relay, invitation);
    await staying.send("reliable", { t: "fetch" });
    await settle(relay);
    expect(await fetched(relay, lobby(relay, { microapps: ["other"] }), invitation, await emptyDir())).toEqual({ ok: true });
    expect(a.sessions.fromHost(session, "all", { to: "everyone" }, "reliable")).toEqual({ ok: true });
    await settle(relay);
    staying.link.leave();
    await settle(relay);
    vi.advanceTimersByTime(1_000);
    await settle(relay);

    const people = [{ participant: 0, name: "Host" }, { participant: 1, name: "Ada" }];
    expect(a.sessions.of("probe")!.people).toEqual(people);
    expect(b.sessions.of("probe")!.people).toEqual(people);
    for (const events of [a.hostEvents.slice(before.host), a.page.slice(before.page), b.page.slice(before.guest)]) {
      expect(events.filter((e) => e.t === "joined" || e.t === "people" || e.t === "left")).toEqual([]);
    }
    expect(messages(b.page)).toEqual([{ to: "everyone" }]);
    expect(staying.got.filter((m) => m.t !== "part" && m.t !== "ack")).toEqual([]);
  });

  it("the host sends a folder at no more than half the relay's rate", async () => {
    const relay = new FakeRelay();
    relay.limits = { maxMessageBytes: 65_536, bytesPerSecond: 8_192 };
    const probe = await folder({ "lobby.json": '{"id":"probe"}', "data.bin": randomBytes(40_000) });
    const a = lobby(relay, { dirs: { probe } });
    const session = await opened(a);
    const into = await emptyDir();
    const start = Date.now();
    expect(await fetched(relay, lobby(relay, { microapps: ["other"] }), invite(a, session), into)).toEqual({ ok: true });
    expect(await folderDigest(into)).toBe(await folderDigest(probe));

    // Every reliable frame to the visitor after its 16 fresh bytes is a part of the folder.
    const parts = relay.framesFrom(relay.links[0]).filter((f) => f.to === 1 && f.kind === "reliable" && f.sealed.length > 16);
    const total = parts.reduce((n, f) => n + f.sealed.length, 0);
    expect(total).toBeGreaterThan(40_000);
    for (const f of parts) {
      const inWindow = parts.filter((g) => g.at >= f.at && g.at < f.at + 1_000).reduce((n, g) => n + g.sealed.length, 0);
      expect(inWindow).toBeLessThanOrEqual(4_096);
    }
    expect(Date.now() - start).toBeGreaterThanOrEqual((Math.ceil(total / 4_096) - 1) * 1_000);
  });
});

// A host and a guest, Ada, each with a scripted transport wired to the other's, live on the relay and settled: the host
// has asked, the guest has answered, and both have called connect.
async function tryingPair(opts: { hostRelayOnly?: boolean; guestRelayOnly?: boolean } = {}) {
  const relay = new FakeRelay();
  const ta = new FakeTransport(relay);
  const tb = new FakeTransport(relay);
  wire(ta, tb, 1);
  const a = lobby(relay, { transport: ta, relayOnly: opts.hostRelayOnly });
  const session = await opened(a);
  const invitation = invite(a, session);
  const b = lobby(relay, { transport: tb, relayOnly: opts.guestRelayOnly });
  expect(await joined(relay, b, invitation, "Ada")).toEqual({ ok: true, session });
  return { relay, a, b, ta, tb, session, invitation, hostLink: relay.links[0], guestLink: relay.links[1] };
}

// The same, once both transports report direct.
async function directPair() {
  const t = await tryingPair();
  t.ta.report(t.session, 1, "direct");
  t.tb.report(t.session, 0, "direct");
  await settle(t.relay);
  return t;
}

// Moves time past the acknowledgements and the resends, then lets everything settle.
async function afterAcks(relay: FakeRelay) {
  await settle(relay);
  vi.advanceTimersByTime(200);
  await settle(relay);
  vi.advanceTimersByTime(1_000);
  await settle(relay);
}

const encode = (text: string) => new TextEncoder().encode(text);
const sendsOf = (t: FakeTransport) => t.of("send") as ["send", string, number, Kind, Uint8Array][];

describe("direct connections", { timeout: 60_000 }, () => {
  it("a session is live on the relay before any direct attempt", async () => {
    const relay = new FakeRelay();
    const ta = new FakeTransport(relay);
    const tb = new FakeTransport(relay);
    wire(ta, tb, 1);
    const a = lobby(relay, { transport: ta });
    const session = await opened(a);
    const b = lobby(relay, { transport: tb });
    const order: string[] = [];
    a.sessions.onHost(session, (e) => {
      if (e.t === "joined") order.push("the host welcomed the guest");
    });
    for (const [t, who] of [[ta, "host"], [tb, "guest"]] as const) {
      const connect = t.connect.bind(t);
      t.connect = (s, peer, as) => {
        order.push(`the ${who} connects`);
        connect(s, peer, as);
      };
    }
    const result = b.sessions.join(invite(a, session), "Ada", SAW).then((r) => {
      order.push("join resolved");
      return r;
    });
    await settle(relay);
    expect(await result).toEqual({ ok: true, session });
    expect(order).toEqual(["the host welcomed the guest", "join resolved", "the guest connects", "the host connects"]);
    expect(ta.of("connect")).toEqual([["connect", session, 1, "caller"]]);
    expect(tb.of("connect")).toEqual([["connect", session, 0, "callee"]]);
  });

  it("when both channels open, messages go direct and none goes to the relay", async () => {
    const { relay, a, b, ta, tb, session } = await directPair();
    const before = relay.sent.length;
    for (let i = 0; i < 3; i++) {
      expect(b.sessions.fromPage("probe", { g: i }, "reliable")).toEqual({ ok: true });
      expect(a.sessions.fromHost(session, 1, { h: i }, "reliable")).toEqual({ ok: true });
    }
    await afterAcks(relay);
    expect(b.sessions.fromPage("probe", { f: 1 }, "fast")).toEqual({ ok: true });
    expect(a.sessions.fromHost(session, 1, { f: 2 }, "fast")).toEqual({ ok: true });
    await settle(relay);
    expect(messages(a.hostEvents)).toEqual([{ g: 0 }, { g: 1 }, { g: 2 }, { f: 1 }]);
    expect(messages(b.page)).toEqual([{ h: 0 }, { h: 1 }, { h: 2 }, { f: 2 }]);
    // Not one frame of either end went to the relay: no reliable message, no fast one, no acknowledgement.
    expect(relay.sent.slice(before)).toEqual([]);
    // The transports carried all of it, the acknowledgements being the fast frames of another length.
    for (const [t, reliable, fast] of [[tb, { g: 0 }, { f: 1 }], [ta, { h: 0 }, { f: 2 }]] as const) {
      const sends = sendsOf(t);
      expect(sends.filter((c) => c[3] === "reliable" && c[4].length === sealedLength(reliable))).toHaveLength(3);
      expect(sends.filter((c) => c[3] === "fast" && c[4].length === sealedLength(fast))).toHaveLength(1);
      expect(sends.filter((c) => c[3] === "fast" && c[4].length !== sealedLength(fast)).length).toBeGreaterThan(0);
    }
    expect(ta.calls.filter((c) => c[0] === "on")).toHaveLength(1);
  });

  it("with relay-only on, no peer connection is ever made", async () => {
    for (const opts of [{ guestRelayOnly: true }, { hostRelayOnly: true }]) {
      const { relay, a, b, ta, tb } = await tryingPair(opts);
      vi.advanceTimersByTime(10_000);
      await settle(relay);
      expect(ta.of("connect")).toEqual([]);
      expect(tb.of("connect")).toEqual([]);
      expect(b.sessions.fromPage("probe", { on: "the relay" }, "reliable")).toEqual({ ok: true });
      await settle(relay);
      expect(messages(a.hostEvents)).toEqual([{ on: "the relay" }]);
      expect(sendsOf(tb)).toEqual([]);
      expect(a.sessions.of("probe")!.path).toBe("relay");
      expect(b.sessions.of("probe")!.path).toBe("relay");
    }
  });

  it("with relay-only on, the discovery service is never contacted", async () => {
    for (const opts of [{ guestRelayOnly: true }, { hostRelayOnly: true }]) {
      const { relay, a, b, ta, tb } = await tryingPair(opts);
      vi.advanceTimersByTime(10_000);
      await settle(relay);
      expect(a.discovery).not.toHaveBeenCalled();
      expect(b.discovery).not.toHaveBeenCalled();
      expect(ta.of("connect")).toHaveLength(0);
      expect(tb.of("connect")).toHaveLength(0);
    }
  });

  it("a direct connection that fails leaves the pair on the relay", async () => {
    // While trying.
    const { relay, a, b, ta, tb, session } = await tryingPair();
    tb.report(session, 0, "failed");
    ta.report(session, 1, "failed");
    await settle(relay);
    expect(b.sessions.fromPage("probe", { after: 1 }, "reliable")).toEqual({ ok: true });
    expect(a.sessions.fromHost(session, 1, { back: 1 }, "reliable")).toEqual({ ok: true });
    await afterAcks(relay);
    expect(messages(a.hostEvents)).toEqual([{ after: 1 }]);
    expect(messages(b.page)).toEqual([{ back: 1 }]);
    expect(sendsOf(ta)).toEqual([]);
    expect(sendsOf(tb)).toEqual([]);
    expect(b.sessions.of("probe")!.path).toBe("relay");
    // No second attempt.
    vi.advanceTimersByTime(60_000);
    await settle(relay);
    expect(ta.of("connect")).toHaveLength(1);
    expect(tb.of("connect")).toHaveLength(1);

    // Once direct: the next message goes to the relay.
    const d = await directPair();
    d.tb.report(d.session, 0, "failed");
    await settle(d.relay);
    const before = d.relay.framesFrom(d.guestLink).length;
    expect(d.b.sessions.fromPage("probe", { after: 2 }, "reliable")).toEqual({ ok: true });
    await afterAcks(d.relay);
    expect(messages(d.a.hostEvents)).toEqual([{ after: 2 }]);
    expect(d.relay.framesFrom(d.guestLink).length).toBeGreaterThan(before);
    expect(d.b.sessions.of("probe")!.path).toBe("relay");
  });

  it("a direct connection that closes mid-session falls back and no reliable message is lost or repeated", async () => {
    const { relay, a, b, ta, tb, session } = await directPair();
    // The direct path carries the first few each way and loses the rest, then closes.
    let toGuest = 0;
    let toHost = 0;
    ta.lose = (kind) => kind === "reliable" && ++toGuest > 3;
    tb.lose = (kind) => kind === "reliable" && ++toHost > 5;
    for (let i = 0; i < 10; i++) {
      expect(a.sessions.fromHost(session, 1, { n: i }, "reliable")).toEqual({ ok: true });
      expect(b.sessions.fromPage("probe", { g: i }, "reliable")).toEqual({ ok: true });
    }
    await settle(relay);
    expect(messages(b.page)).toEqual([0, 1, 2].map((i) => ({ n: i })));
    expect(messages(a.hostEvents)).toEqual([0, 1, 2, 3, 4].map((i) => ({ g: i })));
    ta.report(session, 1, "closed");
    tb.report(session, 0, "closed");
    for (let i = 10; i < 20; i++) {
      expect(a.sessions.fromHost(session, 1, { n: i }, "reliable")).toEqual({ ok: true });
      expect(b.sessions.fromPage("probe", { g: i }, "reliable")).toEqual({ ok: true });
    }
    await afterAcks(relay);
    await afterAcks(relay);
    const all = Array.from({ length: 20 }, (_, i) => i);
    expect(messages(b.page)).toEqual(all.map((i) => ({ n: i })));
    expect(messages(a.hostEvents)).toEqual(all.map((i) => ({ g: i })));
    expect(a.sessions.of("probe")!.path).toBe("relay");
  });

  it("signals travel sealed and never reach host.js or a page", async () => {
    const { relay, a, b, ta, tb, session } = await tryingPair();
    const offer: Signal = { t: "offer", sdp: "v=0 a distinctive offer sdp" };
    const candidate: Signal = { t: "candidate", candidate: "candidate:1 1 udp 2122260223 192.0.2.7 50000 typ host", mid: "0", index: 0 };
    const before = relay.sent.length;
    ta.events!.signal(session, 1, offer);
    tb.events!.signal(session, 0, candidate);
    // A signal for a session or a peer that is not here goes nowhere.
    ta.events!.signal("f".repeat(32), 1, offer);
    ta.events!.signal(session, 9, offer);
    await settle(relay);
    expect(tb.of("signal")).toEqual([["signal", session, 0, offer]]);
    expect(ta.of("signal")).toEqual([["signal", session, 1, candidate]]);
    const frames = relay.sent.slice(before);
    expect(frames.map((f) => f.kind)).toEqual(["reliable", "reliable"]);
    for (const frame of frames) {
      for (const needle of ["distinctive offer", "192.0.2.7", '"sig"', "candidate"]) expect(contains(frame.sealed, encode(needle))).toBe(false);
    }
    await afterAcks(relay);
    const seen = JSON.stringify([a.hostEvents, a.page, b.page]);
    for (const word of ['"sig"', '"try"', "distinctive", "192.0.2.7", "candidate"]) expect(seen).not.toContain(word);
    expect(messages(a.hostEvents)).toEqual([]);
    expect(messages(b.page)).toEqual([]);
  });

  it("a guest connects to the host only", async () => {
    const relay = new FakeRelay();
    const probe = await folder({ "lobby.json": '{"id":"probe"}' });
    const ta = new FakeTransport(relay);
    const a = lobby(relay, { dirs: { probe }, transport: ta });
    const session = await opened(a);
    const invitation = invite(a, session);
    // A visitor fetching the folder is never asked to try.
    const tv = new FakeTransport(relay);
    const v = lobby(relay, { microapps: ["other"], transport: tv });
    expect(await fetched(relay, v, invitation, await emptyDir())).toEqual({ ok: true });
    const guests = [new FakeTransport(relay), new FakeTransport(relay)];
    const b = lobby(relay, { transport: guests[0] });
    expect(await joined(relay, b, invitation, "Ada")).toEqual({ ok: true, session });
    const c = lobby(relay, { transport: guests[1] });
    expect(await joined(relay, c, invitation, "Grace")).toEqual({ ok: true, session });
    await settle(relay);
    expect(tv.calls).toEqual([["on"]]);
    for (const t of guests) expect(t.of("connect")).toEqual([["connect", session, 0, "callee"]]);
    const numbers = [b, c].map((x) => x.sessions.of("probe")!.you);
    expect(ta.of("connect")).toEqual(numbers.map((n) => ["connect", session, n, "caller"]));
  });

  it("join without the address notice is refused, and with relay-only it is not needed", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    const session = await opened(a);
    const invitation = invite(a, session);
    const b = lobby(relay);
    const calls = relay.openOnRelay.mock.calls.length;
    expect(await b.sessions.join(invitation, "Ada", { sawAddressNotice: false })).toEqual({ ok: false, reason: directWords() });
    expect(await b.sessions.join(invitation, "Ada", undefined as never)).toEqual({ ok: false, reason: directWords() });
    // The refusals before it keep their place.
    expect(await b.sessions.join(invitation, "  ", { sawAddressNotice: false })).toEqual({ ok: false, reason: "Choose a name to join with." });
    expect(relay.openOnRelay.mock.calls.length).toBe(calls);
    expect(b.sessions.inSession("probe")).toBe(false);

    b.values.relayOnly = true;
    const result = b.sessions.join(invitation, "Ada", { sawAddressNotice: false });
    await settle(relay);
    expect(await result).toEqual({ ok: true, session });
  });

  it("open without the host's address notice is refused before anything is contacted, and with relay-only it is not needed", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    a.values.hostNoticeSeen = false;
    expect(await a.sessions.open("probe")).toEqual({ ok: false, reason: directWords() });
    // The refusals before it keep their place.
    a.values.relay = undefined;
    expect(await a.sessions.open("probe")).toEqual({ ok: false, reason: "Set a relay in settings first." });
    a.values.relay = RELAY;
    expect(a.digestOf).not.toHaveBeenCalled();
    expect(relay.openOnRelay).not.toHaveBeenCalled();
    expect(a.sessions.inSession("probe")).toBe(false);
    expect(a.host.start).not.toHaveBeenCalled();

    // Seen once, it opens.
    a.values.hostNoticeSeen = true;
    expect((await a.sessions.open("probe")).ok).toBe(true);
    expect(relay.openOnRelay).toHaveBeenCalledTimes(1);
    await a.sessions.leave("probe");

    // With relay-only on, it is not needed.
    const b = lobby(relay, { relayOnly: true });
    b.values.hostNoticeSeen = false;
    expect((await b.sessions.open("probe")).ok).toBe(true);
    expect(b.digestOf).toHaveBeenCalledTimes(1);
    expect(relay.openOnRelay).toHaveBeenCalledTimes(2);
  });

  it("a transport page that wrongly reports direct costs only a fallback, and every reliable message still arrives once and in order", async () => {
    const { relay, a, b, tb, session, guestLink } = await directPair();
    // The guest's page says direct and takes every send, and nothing it is given arrives.
    tb.lying = true;
    for (let i = 0; i < 10; i++) expect(b.sessions.fromPage("probe", { g: i }, "reliable")).toEqual({ ok: true });
    await settle(relay);
    expect(messages(a.hostEvents)).toEqual([]);
    vi.advanceTimersByTime(2_999);
    await settle(relay);
    expect(tb.of("close")).toEqual([]);
    expect(b.sessions.of("probe")!.path).toBe("direct");
    vi.advanceTimersByTime(1);
    await settle(relay);
    expect(tb.of("close")).toEqual([["close", session, 0]]);
    expect(b.sessions.of("probe")!.path).toBe("relay");
    await afterAcks(relay);
    const ten = Array.from({ length: 10 }, (_, i) => ({ g: i }));
    expect(messages(a.hostEvents)).toEqual(ten);
    // Traffic goes on, over the relay, and nothing more is handed to that page.
    const sends = sendsOf(tb).length;
    expect(b.sessions.fromPage("probe", { g: 10 }, "reliable")).toEqual({ ok: true });
    expect(a.sessions.fromHost(session, 1, { h: 0 }, "reliable")).toEqual({ ok: true });
    await afterAcks(relay);
    expect(messages(a.hostEvents)).toEqual([...ten, { g: 10 }]);
    expect(messages(b.page)).toEqual([{ h: 0 }]);
    expect(sendsOf(tb)).toHaveLength(sends);
    expect(relay.framesFrom(guestLink).some((f) => f.sealed.length === sealedLength({ g: 10 }))).toBe(true);

    // The host's page lies instead, and host.js sends nothing, so only the guest's frames show it: they still arrive,
    // and the host's acknowledgements reach the guest once the guest's frames keep coming by the relay.
    const h = await directPair();
    h.ta.lying = true;
    for (let i = 0; i < 10; i++) expect(h.b.sessions.fromPage("probe", { g: i }, "reliable")).toEqual({ ok: true });
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(1_000);
      await settle(h.relay);
    }
    expect(messages(h.a.hostEvents)).toEqual(ten);
    expect(h.a.sessions.of("probe")!.path).toBe("relay");
    expect(h.b.sessions.of("probe")!.path).toBe("relay");
    // Everything is acknowledged: the guest sends nothing more.
    const frames = h.relay.framesFrom(h.guestLink).length;
    vi.advanceTimersByTime(5_000);
    await settle(h.relay);
    expect(h.relay.framesFrom(h.guestLink)).toHaveLength(frames);
  });

  it("the transport is handed only signals and sealed bytes", async () => {
    const { relay, a, b, ta, tb, session, invitation } = await tryingPair();
    const secret = "a distinctive message: the quick brown fox";
    ta.events!.signal(session, 1, { t: "offer", sdp: "v=0 offer" });
    tb.events!.signal(session, 0, { t: "answer", sdp: "v=0 answer" });
    await settle(relay);
    ta.report(session, 1, "direct");
    tb.report(session, 0, "direct");
    await settle(relay);
    for (const kind of ["reliable", "fast"] as const) {
      b.sessions.fromPage("probe", { secret }, kind);
      a.sessions.fromHost(session, 1, { secret }, kind);
    }
    await afterAcks(relay);
    tb.report(session, 0, "closed");
    await afterAcks(relay);
    await a.sessions.closeAll();
    await b.sessions.closeAll();
    expect(messages(a.hostEvents)).toEqual([{ secret }, { secret }]);
    expect(messages(b.page)).toEqual([{ secret }, { secret }]);

    const key = invitation.key.bytes;
    const texts = [secret, Buffer.from(key).toString("hex"), Buffer.from(key).toString("base64url"), "Ada", "Host", DIGEST, RELAY];
    const allowed = new Set(["connect", "signal", "send", "close", "on"]);
    for (const t of [ta, tb]) {
      expect(sendsOf(t).length).toBeGreaterThan(2);
      for (const call of t.calls) {
        expect(allowed.has(call[0])).toBe(true);
        for (const arg of call.slice(1)) {
          if (arg instanceof Uint8Array) {
            expect(contains(arg, key)).toBe(false);
            for (const text of texts) expect(contains(arg, encode(text))).toBe(false);
          } else {
            const json = JSON.stringify(arg) ?? "";
            for (const text of texts) expect(json).not.toContain(text);
          }
        }
      }
      // Each signal handed over is one the other end's page gave, as it gave it.
      for (const call of t.of("signal")) expect(["v=0 offer", "v=0 answer"]).toContain((call[3] as { sdp: string }).sdp);
    }
  });

  it("a direct attempt that is not direct within ten seconds is closed and the pair stays on the relay", async () => {
    const { relay, a, b, ta, tb, session } = await tryingPair();
    vi.advanceTimersByTime(9_999);
    await settle(relay);
    expect(ta.of("close")).toEqual([]);
    expect(tb.of("close")).toEqual([]);
    vi.advanceTimersByTime(1);
    await settle(relay);
    expect(ta.of("close")).toEqual([["close", session, 1]]);
    expect(tb.of("close")).toEqual([["close", session, 0]]);
    // A report of direct that comes too late changes nothing, and no second attempt is made.
    ta.report(session, 1, "direct");
    tb.report(session, 0, "direct");
    await settle(relay);
    expect(b.sessions.fromPage("probe", { late: 1 }, "reliable")).toEqual({ ok: true });
    await afterAcks(relay);
    expect(messages(a.hostEvents)).toEqual([{ late: 1 }]);
    expect(sendsOf(ta)).toEqual([]);
    expect(sendsOf(tb)).toEqual([]);
    expect(a.sessions.of("probe")!.path).toBe("relay");
    expect(b.sessions.of("probe")!.path).toBe("relay");
    vi.advanceTimersByTime(60_000);
    await settle(relay);
    expect(ta.of("connect")).toHaveLength(1);
    expect(tb.of("connect")).toHaveLength(1);
  });

  it("of gives the path, and a change of path tells the page", async () => {
    const { relay, a, b, ta, tb, session, invitation } = await tryingPair();
    expect(a.sessions.of("probe")!.path).toBe("relay");
    expect(b.sessions.of("probe")!.path).toBe("relay");
    expect(ofType(a.page, "path")).toEqual([]);
    ta.report(session, 1, "direct");
    tb.report(session, 0, "direct");
    await settle(relay);
    expect(a.sessions.of("probe")!.path).toBe("direct");
    expect(b.sessions.of("probe")!.path).toBe("direct");
    expect(ofType(a.page, "path")).toEqual([{ t: "path", path: "direct" }]);
    expect(ofType(b.page, "path")).toEqual([{ t: "path", path: "direct" }]);

    // A second guest, still on the relay, puts the host on the relay until it leaves.
    const tc = new FakeTransport(relay);
    wire(ta, tc, 2);
    const c = lobby(relay, { transport: tc });
    expect(await joined(relay, c, invitation, "Grace")).toEqual({ ok: true, session });
    expect(a.sessions.of("probe")!.path).toBe("relay");
    await c.sessions.leave("probe");
    await settle(relay);
    expect(a.sessions.of("probe")!.path).toBe("direct");
    expect(ofType(a.page, "path")).toEqual([{ t: "path", path: "direct" }, { t: "path", path: "relay" }, { t: "path", path: "direct" }]);

    // The connection fails, and both pages say so.
    tb.report(session, 0, "failed");
    ta.report(session, 1, "failed");
    await settle(relay);
    expect(b.sessions.of("probe")!.path).toBe("relay");
    expect(ofType(b.page, "path")).toEqual([{ t: "path", path: "direct" }, { t: "path", path: "relay" }]);
    expect(ofType(a.page, "path").at(-1)).toEqual({ t: "path", path: "relay" });
    // host.js is never told of a path.
    expect(ofType(a.hostEvents, "path")).toEqual([]);
  });

  it("a direct attempt's signals are capped each way, and one too large for the relay ends the attempt and not the session", async () => {
    const { relay, a, b, ta, tb, session, invitation, hostLink } = await tryingPair();
    await afterAcks(relay);
    const before = relay.sent.length;
    for (let i = 0; i < 1_000; i++) ta.events!.signal(session, 1, { t: "candidate", candidate: `candidate:${i}`, mid: "0", index: 0 });
    await settle(relay);
    // No more than the cap is kept to send, and the attempt ends: the guest, told it closed, hands its page none.
    const kept = new Set(relay.sent.slice(before).filter((f) => f.link === hostLink && f.kind === "reliable").map((f) => Buffer.from(f.sealed).toString("hex")));
    expect(kept.size).toBe(MAX_SIGNALS);
    expect(ta.of("close")).toEqual([["close", session, 1]]);
    expect(tb.of("signal").length).toBeLessThanOrEqual(MAX_SIGNALS);
    expect(a.sessions.of("probe")!.path).toBe("relay");
    expect(b.sessions.fromPage("probe", { still: "here" }, "reliable")).toEqual({ ok: true });
    await afterAcks(relay);
    expect(messages(a.hostEvents)).toEqual([{ still: "here" }]);

    // Signals coming in: a guest written by hand sends more than the cap, and the host hands its transport no more.
    const eve = await handMadeGuest(relay, invitation);
    await eve.send("reliable", { t: "hello", name: "Eve", digest: DIGEST });
    await settle(relay);
    await eve.send("reliable", { t: "try" });
    await settle(relay);
    expect(ta.of("connect").at(-1)).toEqual(["connect", session, eve.link.you, "caller"]);
    for (let i = 0; i < 100; i++) await eve.send("reliable", { t: "sig", s: { t: "candidate", candidate: `candidate:${i}`, mid: "0", index: 0 } });
    await settle(relay);
    expect(ta.of("signal").filter((c) => c[2] === eve.link.you)).toHaveLength(MAX_SIGNALS);
    expect(ta.of("close").at(-1)).toEqual(["close", session, eve.link.you]);

    // One signal larger than the relay carries ends that attempt only.
    const t = await tryingPair();
    t.tb.events!.signal(t.session, 0, { t: "offer", sdp: "x".repeat(70_000) });
    await settle(t.relay);
    expect(t.tb.of("close")).toEqual([["close", t.session, 0]]);
    expect(t.ta.of("signal")).toEqual([]);
    expect(t.b.sessions.inSession("probe")).toBe(true);
    expect(t.b.sessions.fromPage("probe", { still: "here" }, "reliable")).toEqual({ ok: true });
    await afterAcks(t.relay);
    expect(messages(t.a.hostEvents)).toEqual([{ still: "here" }]);
  });

  it("a peer that never reads while direct fills only what this side keeps for it", async () => {
    const { relay, a, ta, session } = await directPair();
    // The guest takes nothing, on either path.
    ta.lose = () => true;
    relay.lose = (f) => f.from === 0;
    let oks = 0;
    for (;;) {
      const r = a.sessions.fromHost(session, 1, { i: oks }, "reliable");
      if (r.ok) {
        oks++;
        continue;
      }
      if (r.reason === TOO_FAST) {
        vi.advanceTimersByTime(1_000);
        await settle(relay);
        continue;
      }
      expect(r.reason).toBe(WAITING);
      break;
    }
    expect(oks).toBeLessThanOrEqual(MAX_KEPT);
    // It falls back three seconds after the first send that was not answered, and nothing more goes direct.
    expect(ta.of("close")).toEqual([]);
    vi.advanceTimersByTime(3_000);
    await settle(relay);
    expect(ta.of("close")).toEqual([["close", session, 1]]);
    const sends = sendsOf(ta).length;
    expect(sends).toBeLessThanOrEqual(MAX_KEPT + MAX_MESSAGES_PER_SECOND * 3);
    vi.advanceTimersByTime(10_000);
    await settle(relay);
    expect(sendsOf(ta)).toHaveLength(sends);
    expect(a.sessions.fromHost(session, 1, { more: true }, "reliable")).toEqual({ ok: false, reason: WAITING });
  });

  it("a direct pair keeps carrying messages while the relay link reconnects", async () => {
    const { relay, a, b, ta, tb, session, hostLink, guestLink } = await directPair();
    hostLink.goAway();
    guestLink.goAway();
    expect(a.sessions.of("probe")!.state).toBe("reconnecting");
    expect(b.sessions.of("probe")!.state).toBe("reconnecting");
    const before = relay.sent.length;
    for (let i = 0; i < 5; i++) {
      expect(b.sessions.fromPage("probe", { g: i }, "reliable")).toEqual({ ok: true });
      expect(a.sessions.fromHost(session, 1, { h: i }, "reliable")).toEqual({ ok: true });
    }
    await afterAcks(relay);
    expect(b.sessions.fromPage("probe", { f: 1 }, "fast")).toEqual({ ok: true });
    expect(a.sessions.fromHost(session, 1, { f: 2 }, "fast")).toEqual({ ok: true });
    await settle(relay);
    const five = (k: string) => Array.from({ length: 5 }, (_, i) => ({ [k]: i }));
    expect(messages(a.hostEvents)).toEqual([...five("g"), { f: 1 }]);
    expect(messages(b.page)).toEqual([...five("h"), { f: 2 }]);
    // The acknowledgements went direct too: past the three seconds, neither end fell back, and nothing went to the relay.
    vi.advanceTimersByTime(5_000);
    await settle(relay);
    expect(ta.of("close")).toEqual([]);
    expect(tb.of("close")).toEqual([]);
    expect(a.sessions.of("probe")!.path).toBe("direct");
    expect(b.sessions.of("probe")!.path).toBe("direct");
    expect(relay.sent.slice(before)).toEqual([]);

    // Back on the relay, each side sends what it keeps again and the counters drop what arrives twice.
    hostLink.comeBack();
    guestLink.comeBack();
    expect(b.sessions.fromPage("probe", { g: 5 }, "reliable")).toEqual({ ok: true });
    await afterAcks(relay);
    expect(messages(a.hostEvents)).toEqual([...five("g"), { f: 1 }, { g: 5 }]);
    expect(messages(b.page)).toEqual([...five("h"), { f: 2 }]);

    // A pair on the relay still waits for live: nothing it sends while reconnecting arrives until the link is back.
    const r = await tryingPair({ guestRelayOnly: true });
    r.hostLink.goAway();
    r.guestLink.goAway();
    const relayBefore = r.relay.sent.length;
    expect(r.b.sessions.fromPage("probe", { wait: 1 }, "reliable")).toEqual({ ok: true });
    await afterAcks(r.relay);
    expect(messages(r.a.hostEvents)).toEqual([]);
    expect(r.relay.sent.slice(relayBefore)).toEqual([]);
    r.hostLink.comeBack();
    r.guestLink.comeBack();
    await afterAcks(r.relay);
    expect(messages(r.a.hostEvents)).toEqual([{ wait: 1 }]);

    // The relay link ending still ends the session, direct or not.
    const d = await directPair();
    d.hostLink.goAway();
    d.guestLink.goAway();
    d.guestLink.end("The relay could not be reached.");
    await settle(d.relay);
    expect(d.b.sessions.inSession("probe")).toBe(false);
    expect(ofType(d.b.page, "ended")).toEqual([{ t: "ended", reason: "The relay could not be reached." }]);
    expect(d.tb.of("close").at(-1)).toEqual(["close", d.session, undefined]);
  });

  it("a peer that never reads while direct and the relay link reconnects fills only what this side keeps for it", async () => {
    const { relay, a, ta, session, hostLink, guestLink } = await directPair();
    hostLink.goAway();
    guestLink.goAway();
    // The guest takes nothing direct, and the relay is away.
    ta.lose = () => true;
    let oks = 0;
    for (;;) {
      const r = a.sessions.fromHost(session, 1, { i: oks }, "reliable");
      if (r.ok) {
        oks++;
        continue;
      }
      if (r.reason === TOO_FAST) {
        vi.advanceTimersByTime(1_000);
        await settle(relay);
        continue;
      }
      expect(r.reason).toBe(WAITING);
      break;
    }
    expect(oks).toBeLessThanOrEqual(MAX_KEPT);
    // It falls back three seconds after the first send that was not answered; on the relay, which is away, it waits.
    vi.advanceTimersByTime(3_000);
    await settle(relay);
    expect(ta.of("close")).toEqual([["close", session, 1]]);
    expect(a.sessions.of("probe")!.path).toBe("relay");
    const sends = sendsOf(ta).length;
    const frames = relay.framesFrom(hostLink).length;
    vi.advanceTimersByTime(10_000);
    await settle(relay);
    expect(sendsOf(ta)).toHaveLength(sends);
    expect(relay.framesFrom(hostLink)).toHaveLength(frames);
    expect(a.sessions.fromHost(session, 1, { more: true }, "reliable")).toEqual({ ok: false, reason: WAITING });
  });

  it("no transport peer outlives its pair or its session", async () => {
    const { relay, a, b, ta, tb, session, invitation } = await directPair();
    const tc = new FakeTransport(relay);
    wire(ta, tc, 2);
    const c = lobby(relay, { transport: tc });
    expect(await joined(relay, c, invitation, "Grace")).toEqual({ ok: true, session });
    expect(ta.of("connect").map((x) => x[2])).toEqual([1, 2]);
    // A guest removed: its peer is closed at the host.
    a.sessions.remove(session, 2);
    await settle(relay);
    expect(ta.of("close")).toEqual([["close", session, 2]]);
    // The session ending closes every peer it had, at both ends.
    await a.sessions.closeAll();
    await settle(relay);
    expect(ta.of("close").at(-1)).toEqual(["close", session, undefined]);
    expect(tb.of("close").at(-1)).toEqual(["close", session, undefined]);
    expect(b.sessions.inSession("probe")).toBe(false);
    expect(ta.peers.size + tb.peers.size).toBe(0);
  });
});
