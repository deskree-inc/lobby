import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Grants } from "../microapps/grants";
import type { Microapp } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import { folderDigest } from "./digest";
import { readInvitation, relayAddressProblem, type Invitation } from "./invitation";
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

function fakeSettings(values: { relay?: string; name?: string; accessKey?: string }): SessionSettings {
  return {
    relay: () => values.relay, accessKey: () => values.accessKey, relayOnly: () => false, discovery: () => undefined,
    name: () => values.name ?? "", set: async () => ({ ok: true }),
    openAllowed: () => false, allowOpen: async () => ({ ok: true }), forgetOpen: async () => undefined,
  };
}

function lobby(relay: FakeRelay, opts: { name?: string; digest?: string; microapps?: string[]; allowLoopback?: boolean; dirs?: Record<string, string>;
  importLimits?: { maxFiles: number; maxBytes: number } } = {}) {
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
  const values: { relay?: string; name?: string; accessKey?: string } = { relay: RELAY, name: opts.name ?? "Host" };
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
  const sessions = createSessions({
    registry, grants, settings: fakeSettings(values), host, openOnRelay: relay.openOnRelay, digestOf: async () => opts.digest ?? DIGEST,
    removing: (id) => removing.has(id), now: () => Date.now(), importLimits: opts.importLimits ?? IMPORT_LIMITS, ...(opts.allowLoopback === undefined ? {} : { allowLoopback: opts.allowLoopback }),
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
  return { sessions, host, hostEvents, hostGone, switchOff, page: pages.get(apps[0].id)!, pages, granted, removing, values };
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
  const result = b.sessions.join(invitation, name);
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
    expect(await a.sessions.open("probe")).toEqual({ ok: false, reason: "That microapp is not allowed to use shared sessions." });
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
    expect(await a.sessions.join(invite(a, session), "Ada")).toEqual({ ok: false, reason: "That microapp is already in a session." });
    expect(relay.openOnRelay).toHaveBeenCalledTimes(1);

    // join is refused the same way.
    const b = lobby(relay);
    b.granted.delete("probe");
    expect(await b.sessions.join(invite(a, session), "Ada")).toEqual({ ok: false, reason: "That microapp is not allowed to use shared sessions." });
    b.granted.add("probe");
    b.removing.add("probe");
    expect(await b.sessions.join(invite(a, session), "Ada")).toEqual({ ok: false, reason: "That microapp is being removed." });
    b.removing.delete("probe");
    expect(await b.sessions.join(invite(a, session), "   ")).toEqual({ ok: false, reason: "Choose a name to join with." });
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
    expect(a.sessions.of("probe")).toEqual({ session, role: "host", you: 0, state: "live", people: [{ participant: 0, name: "Host" }] });
    expect(a.sessions.inSession("probe")).toBe(true);

    const text = a.sessions.invitation(session)!;
    expect(text.startsWith("lobby:join#")).toBe(true);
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

  it("join sends its fresh bytes, then a sealed hello, and is live once the host accepts it", async () => {
    const relay = new FakeRelay();
    const a = lobby(relay);
    const session = await opened(a);
    const invitation = invite(a, session);
    const b = lobby(relay);
    // The hello is held back from the host.
    relay.hold = (f) => f.from === 1 && f.sealed.length > 16;
    let result: unknown;
    const joining = b.sessions.join(invitation, "  Ada  ").then((r) => (result = r));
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
    expect(b.sessions.of("probe")).toEqual({ session, role: "guest", you: 1, state: "live", people });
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
    const joining = b.sessions.join(invite(a, session), "Ada");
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
    await track(d.sessions.join({ ...invitation, relay: "ws://relay.example.com" }, "Dee"));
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
    const secrets = [Buffer.from(key).toString("hex"), Buffer.from(key).toString("base64url"), "lobby:join#"];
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
    expect(await b.sessions.join(loopback, "Ada")).toEqual({ ok: false, reason: relayAddressProblem("ws://127.0.0.1:4100") });
    expect(relay.openOnRelay).toHaveBeenCalledTimes(1);

    // With the test flag, the loopback relay passes, and the connection is made only through the bounded socket.
    const tester = lobby(relay, { allowLoopback: true });
    relay.openOnRelay.mockImplementationOnce(async (deps) => {
      deps.connect("ws://127.0.0.1:4100");
      return { ok: false, reason: "The relay could not be reached." };
    });
    expect(await tester.sessions.join(loopback, "Ada")).toEqual({ ok: false, reason: "The relay could not be reached." });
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
