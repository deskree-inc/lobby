import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { openOnRelay, refusalWords, type RelayLink, type Socket } from "./relay-client";
import { decodeControl, decodeData, encodeControl, encodeData, type Kind, type Refusal } from "./wire";

// The real decoders behind call-counting spies, so a test can prove a frame was never parsed.
vi.mock("./wire", async (importOriginal) => {
  const real = await importOriginal<typeof import("./wire")>();
  return { ...real, decodeControl: vi.fn(real.decodeControl), decodeData: vi.fn(real.decodeData) };
});

const SESSION = "5e55101d000000000000000000000a01";
const TOKEN = "70ce0000000000000000000000000001";
const RELAY = "wss://relay.test:8443/lobby";
const ACCESS_KEY = "ac0e5500000000000000000000000001";
const UNREACHABLE = "The relay could not be reached.";
const NOT_ACCEPTED = "The relay sent something Lobby does not accept.";
const TOO_SMALL = "This relay's limits are too small to use.";
const SESSION_ENDED = "The session has ended.";
const REFUSALS: Refusal[] = ["no-session", "session-full", "address-limit", "access-key", "too-large", "too-fast", "version", "not-host"];

const placeText = (t: "opened" | "joined" | "resumed", you: number, maxMessageBytes = 65536, bytesPerSecond = 1048576) =>
  JSON.stringify({ t, you, limits: { maxMessageBytes, bytesPerSecond } });
const OPEN_TEXT = encodeControl({ t: "open", v: 1, session: SESSION, token: TOKEN });
const JOIN_TEXT = encodeControl({ t: "join", v: 1, session: SESSION, token: TOKEN });
const RESUME_TEXT = encodeControl({ t: "resume", v: 1, session: SESSION, token: TOKEN });
const PING_TEXT = '{"t":"ping"}';
const LEAVE_TEXT = '{"t":"leave"}';

// A clock whose timers run only when the test moves time on.
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers: { at: number; seq: number; cb: () => void; live: boolean }[] = [];
  return {
    now: () => now,
    setTimer(ms: number, cb: () => void) {
      const timer = { at: now + ms, seq: seq++, cb, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        for (let i = timers.length - 1; i >= 0; i--) if (!timers[i].live) timers.splice(i, 1);
        const next = timers.filter((t) => t.live && t.at <= until).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
        if (!next) break;
        next.live = false;
        now = next.at;
        next.cb();
      }
      now = until;
    },
    pending: () => timers.filter((t) => t.live).length,
  };
}

class Scripted implements Socket {
  sent: { at: number; data: string | Uint8Array }[] = [];
  closed = false;
  private events?: Parameters<Socket["on"]>[0];
  constructor(private readonly now: () => number) {}
  send(data: string | Uint8Array) {
    this.sent.push({ at: this.now(), data });
  }
  close() {
    this.closed = true;
  }
  on(e: Parameters<Socket["on"]>[0]) {
    this.events = e;
  }
  open() {
    this.events?.open();
  }
  receive(data: string | Uint8Array) {
    this.events?.message(data);
  }
  lose(reason?: "not-accepted") {
    this.events?.close(reason);
  }
  texts() {
    return this.sent.map((s) => s.data).filter((d): d is string => typeof d === "string");
  }
  frames() {
    return this.sent.map((s) => s.data).filter((d): d is Uint8Array => typeof d !== "string");
  }
}

function setup(as: "host" | "guest" = "host", accessKey?: string) {
  const clock = fakeClock();
  const sockets: Scripted[] = [];
  const connects: number[] = [];
  const hex: number[] = [];
  const deps = {
    connect: vi.fn((url: string) => {
      expect(url).toBe(RELAY);
      connects.push(clock.now());
      const s = new Scripted(clock.now);
      sockets.push(s);
      return s;
    }),
    now: clock.now,
    setTimer: (ms: number, cb: () => void) => clock.setTimer(ms, cb),
    randomHex: (n: number) => {
      hex.push(n);
      return TOKEN;
    },
  };
  const req = { relay: RELAY, session: SESSION, as, ...(accessKey === undefined ? {} : { accessKey }) };
  const seen = {
    data: [] as { from: number; kind: Kind; sealed: Uint8Array }[],
    arrived: [] as number[],
    left: [] as number[],
    states: [] as string[],
    ended: [] as string[],
  };
  const listen = (link: RelayLink) =>
    link.on({
      data: (from, kind, sealed) => seen.data.push({ from, kind, sealed }),
      arrived: (p) => seen.arrived.push(p),
      left: (p) => seen.left.push(p),
      state: (s) => seen.states.push(s),
      ended: (r) => seen.ended.push(r),
    });
  const last = () => sockets[sockets.length - 1];
  // Opens or joins and answers with the given text, then listens on the link.
  const place = async (answer = as === "host" ? placeText("opened", 0) : placeText("joined", 1)) => {
    const pending = openOnRelay(deps, req);
    last().open();
    last().receive(answer);
    const result = await pending;
    if (!result.ok) throw new Error(result.reason);
    listen(result.link);
    return result.link;
  };
  // After a loss: lets the next attempt start, opens it and answers its resume.
  const resume = (answer = placeText("resumed", as === "host" ? 0 : 1)) => {
    const before = sockets.length;
    clock.advance(500);
    expect(sockets.length).toBe(before + 1);
    last().open();
    last().receive(answer);
  };
  return { clock, sockets, connects, hex, deps, req, seen, listen, place, resume, last };
}

const sealed = (n: number, tag = 0) => {
  const bytes = new Uint8Array(n);
  if (n > 0) bytes[0] = tag & 0xff;
  if (n > 1) bytes[1] = tag >> 8;
  return bytes;
};
const tagOf = (frame: Uint8Array) => frame[5] | (frame[6] << 8);
const sizeOf = (d: string | Uint8Array) => (typeof d === "string" ? new TextEncoder().encode(d).length : d.length);

describe("relay client", () => {
  it("nothing connects before openOnRelay is called", async () => {
    const h = setup();
    expect(h.deps.connect).not.toHaveBeenCalled();
    expect(h.hex).toEqual([]);
    expect(h.clock.pending()).toBe(0);
    const pending = openOnRelay(h.deps, h.req);
    expect(h.deps.connect).toHaveBeenCalledTimes(1);
    expect(h.deps.connect).toHaveBeenCalledWith(RELAY);
    expect(h.last().sent).toEqual([]);
    h.last().open();
    h.last().receive(placeText("opened", 0));
    expect((await pending).ok).toBe(true);
    expect(h.deps.connect).toHaveBeenCalledTimes(1);
  });

  it("open sends the open message and resolves on opened", async () => {
    const h = setup();
    const link = await h.place();
    expect(h.hex).toEqual([16]);
    expect(h.sockets[0].texts()).toEqual([OPEN_TEXT]);
    expect(OPEN_TEXT).toBe('{"t":"open","v":1,"session":"5e55101d000000000000000000000a01","token":"70ce0000000000000000000000000001"}');
    expect(link.you).toBe(0);
    expect(link.limits).toEqual({ maxMessageBytes: 65536, bytesPerSecond: 1048576 });

    const withKey = setup("host", ACCESS_KEY);
    await withKey.place();
    expect(withKey.sockets[0].texts()).toEqual([encodeControl({ t: "open", v: 1, session: SESSION, token: TOKEN, accessKey: ACCESS_KEY })]);

    const guest = setup("guest");
    const joined = await guest.place();
    expect(guest.sockets[0].texts()).toEqual([JOIN_TEXT]);
    expect(joined.you).toBe(1);

    // A guest is not placed by opened, nor a host by joined.
    const wrong = setup("guest");
    const pending = openOnRelay(wrong.deps, wrong.req);
    wrong.last().open();
    wrong.last().receive(placeText("opened", 0));
    expect(await pending).toEqual({ ok: false, reason: NOT_ACCEPTED });
  });

  it("frames read with the answer that placed the link wait for its listener, and leave forgets them", async () => {
    // The socket hands over every frame of one read in a row, before the promise's taker can call on().
    const guest = setup("guest");
    const pending = openOnRelay(guest.deps, guest.req);
    guest.last().open();
    guest.last().receive(placeText("joined", 2));
    guest.last().receive(encodeData(0, "reliable", sealed(16, 1)));
    guest.last().receive(JSON.stringify({ t: "ended", reason: "host-left" }));
    const joined = await pending;
    if (!joined.ok) throw new Error(joined.reason);
    expect(guest.seen.data).toEqual([]);
    guest.listen(joined.link);
    // Not yet: the listener's caller sets up what the frames need in the same turn.
    expect(guest.seen.data).toEqual([]);
    await Promise.resolve();
    expect(guest.seen.data).toEqual([{ from: 0, kind: "reliable", sealed: sealed(16, 1) }]);
    expect(guest.seen.ended).toEqual(["The host ended the session."]);

    const host = setup("host");
    const opening = openOnRelay(host.deps, host.req);
    host.last().open();
    host.last().receive(placeText("opened", 0));
    host.last().receive(JSON.stringify({ t: "arrived", participant: 1 }));
    const opened = await opening;
    if (!opened.ok) throw new Error(opened.reason);
    opened.link.leave();
    host.listen(opened.link);
    await Promise.resolve();
    expect(host.seen.arrived).toEqual([]);
  });

  it("a refusal resolves with its words and closes the socket", async () => {
    for (const code of REFUSALS) {
      const h = setup();
      const pending = openOnRelay(h.deps, h.req);
      h.last().open();
      h.last().receive(JSON.stringify({ t: "refused", code }));
      expect(await pending).toEqual({ ok: false, reason: refusalWords(code) });
      expect(h.last().closed).toBe(true);
      h.clock.advance(60_000);
      expect(h.sockets.length).toBe(1);
      expect(h.clock.pending()).toBe(0);
    }

    // A close before any answer, and no answer within 30 seconds, mean the relay could not be reached.
    const closedEarly = setup();
    const early = openOnRelay(closedEarly.deps, closedEarly.req);
    closedEarly.last().lose();
    expect(await early).toEqual({ ok: false, reason: UNREACHABLE });

    const silent = setup();
    const quiet = openOnRelay(silent.deps, silent.req);
    silent.last().open();
    silent.clock.advance(29_999);
    silent.last().receive('{"t":"pong"}');
    silent.clock.advance(1);
    expect(await quiet).toEqual({ ok: false, reason: UNREACHABLE });
    expect(silent.last().closed).toBe(true);
    expect(silent.sockets.length).toBe(1);

    const throws = setup();
    throws.deps.connect.mockImplementation(() => {
      throw new Error(`cannot reach ${RELAY}`);
    });
    expect(await openOnRelay(throws.deps, throws.req)).toEqual({ ok: false, reason: UNREACHABLE });
  });

  it("a closed socket reconnects and resumes with its token", async () => {
    const h = setup();
    const link = await h.place();
    h.clock.advance(20_000);
    expect(h.sockets[0].texts()).toEqual([OPEN_TEXT, PING_TEXT]);
    h.sockets[0].lose();
    expect(h.seen.states).toEqual(["reconnecting"]);

    // Each delay counts from the failure of the attempt before it: the second attempt fails 200 ms after it starts.
    const lostAt = h.clock.now();
    const failAfter = [0, 200, 0, 0, 0, 0];
    for (const [i, delay] of [500, 1_000, 2_000, 4_000, 8_000, 8_000].entries()) {
      const count = h.sockets.length;
      h.clock.advance(delay - 1);
      expect(h.sockets.length).toBe(count);
      h.clock.advance(1);
      expect(h.sockets.length).toBe(count + 1);
      h.last().open();
      expect(h.last().texts()).toEqual([RESUME_TEXT]);
      expect(h.last().texts()[0]).toContain(`"token":"${TOKEN}"`);
      if (i === 5) break;
      h.clock.advance(failAfter[i]);
      h.last().lose();
    }
    expect(h.connects.map((t) => t - lostAt)).toEqual([-20_000, 500, 1_500, 3_700, 7_700, 15_700, 23_700]);
    expect(h.seen.states).toEqual(["reconnecting"]);

    h.last().receive(placeText("resumed", 0));
    expect(h.seen.states).toEqual(["reconnecting", "connected"]);
    expect(h.seen.ended).toEqual([]);
    expect(h.hex).toEqual([16]);
    h.clock.advance(20_000);
    expect(h.last().texts()).toEqual([RESUME_TEXT, PING_TEXT]);

    // The 30-second limit was cancelled, and the backoff starts again from 500 ms.
    h.clock.advance(30_000);
    expect(h.seen.ended).toEqual([]);
    h.last().lose();
    h.resume();
    expect(h.last().texts()).toEqual([RESUME_TEXT]);
    expect(h.seen.states).toEqual(["reconnecting", "connected", "reconnecting", "connected"]);
    expect(link.send(1, "reliable", sealed(3)).ok).toBe(true);
    expect(h.last().frames().length).toBe(1);
  });

  it("a relay that forgot the session ends it with words that say so", async () => {
    const h = setup("guest");
    await h.place();
    h.last().lose();
    h.resume(JSON.stringify({ t: "refused", code: "no-session" }));
    expect(h.seen.ended).toEqual([UNREACHABLE]);
    expect(h.last().closed).toBe(true);
    const count = h.sockets.length;
    h.clock.advance(60_000);
    expect(h.sockets.length).toBe(count);
    expect(h.seen.ended).toEqual([UNREACHABLE]);
    expect(h.clock.pending()).toBe(0);
  });

  it("the link never sends more in a second than the relay allows, and reliable frames wait while fast ones are dropped", async () => {
    const h = setup();
    const link = await h.place(placeText("opened", 0, 1024, 2048));
    expect(link.limits).toEqual({ maxMessageBytes: 1024, bytesPerSecond: 2048 });

    // A fast frame with room and nothing waiting goes at once.
    expect(link.send(1, "fast", sealed(300, 60_000))).toEqual({ ok: true });
    // The relay answers each ping, so the link never goes silent.
    let answered = 0;
    const answer = () => {
      const pings = h.sockets[0].texts().filter((t) => t === PING_TEXT).length;
      for (; answered < pings; answered++) h.sockets[0].receive('{"t":"pong"}');
    };
    // Then 3,050 bytes a second of reliable frames for 45 seconds, with a fast frame after each. A reliable frame that
    // did not go at once is waiting, so the fast frame after it must not arrive.
    let next = 0;
    const droppedFast = new Set<number>();
    for (let tick = 0; tick < 450; tick++) {
      const before = h.sockets[0].frames().length;
      expect(link.send(1, "reliable", sealed(300, next++))).toEqual({ ok: true });
      const tag = 50_000 + tick;
      if (h.sockets[0].frames().length === before) droppedFast.add(tag & 0xffff);
      expect(link.send(1, "fast", sealed(300, tag))).toEqual({ ok: true });
      h.clock.advance(100);
      answer();
    }
    expect(droppedFast.size).toBeGreaterThan(300);
    for (let second = 0; second < 120; second++) {
      h.clock.advance(1_000);
      answer();
    }
    expect(h.sockets.length).toBe(1);
    // Nothing waits any more, so a fast frame goes again.
    expect(link.send(1, "fast", sealed(300, 60_001))).toEqual({ ok: true });

    const sent = h.sockets[0].sent;
    for (const s of sent) {
      const inWindow = sent.filter((o) => o.at <= s.at && s.at - o.at < 1000).reduce((n, o) => n + sizeOf(o.data), 0);
      expect(inWindow, `at ${s.at}`).toBeLessThanOrEqual(2048);
    }
    const frames = h.sockets[0].frames();
    const reliable = frames.filter((f) => f[0] === 1).map(tagOf);
    expect(reliable).toEqual(Array.from({ length: 450 }, (_, i) => i));
    const fast = frames.filter((f) => f[0] === 2).map(tagOf);
    expect(fast.filter((t) => droppedFast.has(t))).toEqual([]);
    expect(fast).toContain(60_000 & 0xffff);
    expect(fast).toContain(60_001 & 0xffff);
    expect(h.sockets[0].texts().filter((t) => t === PING_TEXT).length).toBeGreaterThanOrEqual(8);
  });

  it("a frame over the relay's size is refused at the sender", async () => {
    const h = setup();
    const link = await h.place(placeText("opened", 0, 2048, 1048576));
    expect(link.send(1, "reliable", sealed(2043))).toEqual({ ok: true });
    expect(link.send(1, "reliable", sealed(2044))).toEqual({ ok: false, reason: refusalWords("too-large") });
    expect(link.send(1, "fast", sealed(2044))).toEqual({ ok: false, reason: refusalWords("too-large") });
    expect(h.sockets[0].frames().map((f) => f.length)).toEqual([2048]);

    // Over Lobby's cap, the cap is the size.
    const big = setup();
    const capped = await big.place(placeText("opened", 0, 10_000_000, 10_000_000));
    expect(capped.send(1, "reliable", sealed(65531))).toEqual({ ok: true });
    expect(capped.send(1, "reliable", sealed(65532))).toEqual({ ok: false, reason: refusalWords("too-large") });

    // A host addresses only a guest; a guest's frames always go to the host.
    expect(link.send(0, "reliable", sealed(1))).toEqual({ ok: false, reason: "There is no such participant." });
    expect(link.send(1.5, "reliable", sealed(1))).toEqual({ ok: false, reason: "There is no such participant." });
    expect(link.send(2 ** 32, "reliable", sealed(1))).toEqual({ ok: false, reason: "There is no such participant." });
    const guest = setup("guest");
    const g = await guest.place();
    expect(g.send(7, "reliable", sealed(1))).toEqual({ ok: true });
    expect(decodeData(guest.sockets[0].frames()[0])?.from).toBe(0);
  });

  it("reliable messages sent while reconnecting arrive once, in order, after it", async () => {
    const h = setup();
    const link = await h.place();
    h.sockets[0].lose();
    for (let i = 0; i < 5; i++) expect(link.send(1, "reliable", sealed(10, i))).toEqual({ ok: true });
    expect(h.sockets[0].frames()).toEqual([]);
    h.clock.advance(500);
    h.last().open();
    expect(h.last().sent.map((s) => s.data)).toEqual([RESUME_TEXT]);
    h.last().receive(placeText("resumed", 0));
    expect(h.last().frames().map(tagOf)).toEqual([0, 1, 2, 3, 4]);
    h.clock.advance(60_000);
    expect(h.last().frames().map(tagOf)).toEqual([0, 1, 2, 3, 4]);
    expect(h.sockets.flatMap((s) => s.frames()).length).toBe(5);
  });

  it("fast messages sent while reconnecting are dropped", async () => {
    const h = setup();
    const link = await h.place();
    h.sockets[0].lose();
    expect(link.send(1, "fast", sealed(10, 1))).toEqual({ ok: true });
    h.resume();
    h.clock.advance(5_000);
    expect(h.sockets.flatMap((s) => s.frames())).toEqual([]);
    expect(link.send(1, "fast", sealed(10, 2))).toEqual({ ok: true });
    expect(h.last().frames().map(tagOf)).toEqual([2]);
  });

  it("the 257th waiting message is refused", async () => {
    const h = setup();
    const link = await h.place();
    h.sockets[0].lose();
    for (let i = 0; i < 256; i++) expect(link.send(1, "reliable", sealed(10, i))).toEqual({ ok: true });
    expect(link.send(1, "reliable", sealed(10, 256))).toEqual({ ok: false, reason: "The session is reconnecting." });
    h.resume();
    expect(h.last().frames().map(tagOf)).toEqual(Array.from({ length: 256 }, (_, i) => i));

    // While connected, the line waits for the rate and holds 256 too.
    const slow = setup();
    const s = await slow.place(placeText("opened", 0, 1024, 1024));
    for (let i = 0; i < 256; i++) expect(s.send(1, "reliable", sealed(1000, i))).toEqual({ ok: true });
    expect(slow.sockets[0].frames()).toEqual([]);
    expect(s.send(1, "reliable", sealed(1000, 256))).toEqual({ ok: false, reason: refusalWords("too-fast") });
    slow.clock.advance(1000);
    expect(slow.sockets[0].frames().map(tagOf)).toEqual([0]);
    expect(s.send(1, "reliable", sealed(1000, 256))).toEqual({ ok: true });
  });

  it("thirty seconds without the relay ends the session with words that say so", async () => {
    const h = setup();
    await h.place();
    h.sockets[0].lose();
    // Every attempt fails at once, except the sixth, which opens and is never answered.
    for (let i = 0; i < 6; i++) {
      h.clock.advance(i === 0 ? 500 : [1_000, 2_000, 4_000, 8_000, 8_000][i - 1]);
      if (i < 5) h.last().lose();
      else h.last().open();
    }
    expect(h.connects).toEqual([0, 500, 1_500, 3_500, 7_500, 15_500, 23_500]);
    expect(h.seen.ended).toEqual([]);
    h.clock.advance(30_000 - 23_500 - 1);
    expect(h.seen.ended).toEqual([]);
    h.clock.advance(1);
    expect(h.seen.ended).toEqual([UNREACHABLE]);
    expect(h.last().closed).toBe(true);
    h.last().lose();
    h.clock.advance(120_000);
    expect(h.connects.length).toBe(7);
    expect(h.seen.ended).toEqual([UNREACHABLE]);
    expect(h.clock.pending()).toBe(0);
  });

  it("a socket that closes as not accepted ends the link without reconnecting", async () => {
    const placing = setup();
    const pending = openOnRelay(placing.deps, placing.req);
    placing.last().open();
    placing.last().lose("not-accepted");
    expect(await pending).toEqual({ ok: false, reason: NOT_ACCEPTED });
    placing.clock.advance(60_000);
    expect(placing.sockets.length).toBe(1);
    expect(placing.clock.pending()).toBe(0);

    const connected = setup();
    await connected.place();
    connected.last().lose("not-accepted");
    expect(connected.seen.ended).toEqual([NOT_ACCEPTED]);
    connected.clock.advance(60_000);
    expect(connected.sockets.length).toBe(1);
    expect(connected.seen.states).toEqual([]);
    expect(connected.clock.pending()).toBe(0);

    const resuming = setup();
    await resuming.place();
    resuming.last().lose();
    resuming.clock.advance(500);
    resuming.last().open();
    resuming.last().lose("not-accepted");
    expect(resuming.seen.ended).toEqual([NOT_ACCEPTED]);
    resuming.clock.advance(60_000);
    expect(resuming.sockets.length).toBe(2);
    expect(resuming.seen.states).toEqual(["reconnecting"]);
    expect(resuming.clock.pending()).toBe(0);
  });

  it("a frame that is not in the specification closes the link", async () => {
    const hostFrames = [
      placeText("joined", 1),
      placeText("opened", 0),
      placeText("resumed", 0),
      '{"t":"ended","reason":"host-left"}',
      '{"t":"ended","reason":"dropped"}',
      '{"t":"hello"}',
      "not json",
      encodeData(0, "reliable", sealed(4)),
      Uint8Array.from([3, 0, 0, 0, 1, 9]),
      Uint8Array.from([1, 0, 0]),
    ];
    const guestFrames = [
      '{"t":"arrived","participant":2}',
      '{"t":"left","participant":2}',
      placeText("joined", 1),
      placeText("resumed", 1),
      Uint8Array.from([7, 0, 0, 0, 0, 1]),
    ];
    for (const [as, frames] of [["host", hostFrames], ["guest", guestFrames]] as const) {
      for (const frame of frames) {
        const h = setup(as);
        await h.place();
        h.last().receive(frame);
        expect(h.seen.ended, String(frame)).toEqual([NOT_ACCEPTED]);
        expect(h.sockets[0].closed).toBe(true);
        h.sockets[0].lose();
        h.clock.advance(60_000);
        expect(h.sockets.length).toBe(1);
        expect(h.seen.states).toEqual([]);
        expect(h.clock.pending()).toBe(0);
      }
    }

    // What the host and the guest do accept.
    const host = setup();
    await host.place();
    host.last().receive('{"t":"arrived","participant":1}');
    host.last().receive('{"t":"left","participant":1}');
    host.last().receive('{"t":"pong"}');
    host.last().receive(encodeData(1, "fast", sealed(2, 9)));
    expect(host.seen.arrived).toEqual([1]);
    expect(host.seen.left).toEqual([1]);
    expect(host.seen.data).toEqual([{ from: 1, kind: "fast", sealed: sealed(2, 9) }]);
    host.last().receive('{"t":"ended","reason":"idle"}');
    expect(host.seen.ended).toEqual(["The relay closed the session after a long silence."]);
    for (const [reason, words] of [
      ["host-left", "The host ended the session."],
      ["dropped", "The host removed you from the session."],
      ["idle", "The relay closed the session after a long silence."],
    ]) {
      const guest = setup("guest");
      await guest.place();
      guest.last().receive(JSON.stringify({ t: "ended", reason }));
      guest.last().receive(JSON.stringify({ t: "ended", reason }));
      expect(guest.seen.ended).toEqual([words]);
      guest.clock.advance(60_000);
      expect(guest.sockets.length).toBe(1);
    }

    // A refusal on a live link ends it with its words, with no reconnect.
    const refused = setup("guest");
    const link = await refused.place();
    link.drop(1);
    expect(refused.last().texts().at(-1)).toBe('{"t":"drop","participant":1}');
    refused.last().receive('{"t":"refused","code":"not-host"}');
    expect(refused.seen.ended).toEqual([refusalWords("not-host")]);
    refused.last().lose();
    refused.clock.advance(60_000);
    expect(refused.sockets.length).toBe(1);

    // During openOnRelay, a frame outside the first answers resolves with the same words.
    for (const frame of ['{"t":"arrived","participant":1}', placeText("resumed", 0), encodeData(1, "reliable", sealed(2))]) {
      const h = setup();
      const pending = openOnRelay(h.deps, h.req);
      h.last().open();
      h.last().receive(frame);
      expect(await pending).toEqual({ ok: false, reason: NOT_ACCEPTED });
      expect(h.last().closed).toBe(true);
    }
  });

  it("leave closes the socket and nothing reconnects", async () => {
    const h = setup();
    const link = await h.place(placeText("opened", 0, 1024, 1024));
    for (let i = 0; i < 3; i++) link.send(1, "reliable", sealed(1000, i));
    link.leave();
    expect(h.sockets[0].sent.map((s) => s.data)).toEqual([OPEN_TEXT, LEAVE_TEXT]);
    expect(h.sockets[0].closed).toBe(true);
    h.sockets[0].lose();
    h.clock.advance(60_000);
    expect(h.sockets.length).toBe(1);
    expect(h.sockets[0].sent.length).toBe(2);
    expect(h.seen.ended).toEqual([]);
    expect(h.seen.states).toEqual([]);
    expect(h.clock.pending()).toBe(0);
    expect(link.send(1, "reliable", sealed(1))).toEqual({ ok: false, reason: SESSION_ENDED });
    link.leave();
    expect(h.sockets[0].sent.length).toBe(2);

    // While reconnecting, leave only closes the attempt in flight.
    const r = setup("guest");
    const g = await r.place();
    r.last().lose();
    r.clock.advance(500);
    r.last().open();
    g.leave();
    expect(r.last().closed).toBe(true);
    expect(r.last().texts()).toEqual([RESUME_TEXT]);
    r.clock.advance(60_000);
    expect(r.sockets.length).toBe(2);
    expect(r.seen.ended).toEqual([]);
    expect(r.clock.pending()).toBe(0);
    expect(g.send(0, "fast", sealed(1))).toEqual({ ok: false, reason: SESSION_ENDED });

    // After the end, send says so too.
    const e = setup("guest");
    const ended = await e.place();
    e.last().receive('{"t":"ended","reason":"host-left"}');
    expect(ended.send(0, "reliable", sealed(1))).toEqual({ ok: false, reason: SESSION_ENDED });
  });

  it("a control frame that is not in canonical form ends the link", async () => {
    for (const text of ['{"t": "pong"}', '{"t":"pong","t":"pong"}', '{"participant":1,"t":"arrived"}', '{"t":"arrived","participant":1.0}', '{"t":"p\\u006fng"}']) {
      const h = setup();
      await h.place();
      h.last().receive(text);
      expect(h.seen.ended, text).toEqual([NOT_ACCEPTED]);
      expect(h.last().closed).toBe(true);
      h.clock.advance(60_000);
      expect(h.sockets.length).toBe(1);
    }
    const h = setup();
    const pending = openOnRelay(h.deps, h.req);
    h.last().open();
    h.last().receive('{"t":"opened","you":0,"limits":{"bytesPerSecond":1048576,"maxMessageBytes":65536}}');
    expect(await pending).toEqual({ ok: false, reason: NOT_ACCEPTED });
    expect(h.last().closed).toBe(true);
  });

  it("a data frame that reaches a guest from anyone but the host ends the link", async () => {
    for (const from of [1, 2, 0xffffffff]) {
      const h = setup("guest");
      await h.place();
      h.last().receive(encodeData(0, "reliable", sealed(3, 1)));
      expect(h.seen.data).toEqual([{ from: 0, kind: "reliable", sealed: sealed(3, 1) }]);
      h.last().receive(encodeData(from, "reliable", sealed(3, 2)));
      expect(h.seen.data.length).toBe(1);
      expect(h.seen.ended).toEqual([NOT_ACCEPTED]);
      expect(h.last().closed).toBe(true);
      h.clock.advance(60_000);
      expect(h.sockets.length).toBe(1);
    }
  });

  it("a resumed that names another participant ends the link", async () => {
    for (const [as, other] of [["guest", 2], ["guest", 0], ["host", 1]] as const) {
      const h = setup(as);
      await h.place();
      h.last().lose();
      h.resume(placeText("resumed", other));
      expect(h.seen.ended).toEqual([NOT_ACCEPTED]);
      expect(h.seen.states).toEqual(["reconnecting"]);
      expect(h.last().closed).toBe(true);
      h.clock.advance(60_000);
      expect(h.sockets.length).toBe(2);
      expect(h.clock.pending()).toBe(0);
    }
  });

  it("limits below 1,024 end the link with words that say so, and limits above Lobby's caps are lowered to them", async () => {
    for (const [as, t] of [["host", "opened"], ["guest", "joined"]] as const) {
      for (const [max, rate] of [[1023, 1048576], [65536, 1023], [1, 1]]) {
        const h = setup(as);
        const pending = openOnRelay(h.deps, h.req);
        h.last().open();
        h.last().receive(placeText(t, as === "host" ? 0 : 1, max, rate));
        expect(await pending).toEqual({ ok: false, reason: TOO_SMALL });
        expect(h.last().closed).toBe(true);
      }
    }
    const edge = setup();
    expect((await edge.place(placeText("opened", 0, 1024, 1024))).limits).toEqual({ maxMessageBytes: 1024, bytesPerSecond: 1024 });

    const h = setup("guest");
    const link = await h.place(placeText("joined", 1, 10_000_000, 99_000_000));
    expect(link.limits).toEqual({ maxMessageBytes: 65536, bytesPerSecond: 1048576 });
    // Read again on every resumed.
    h.last().lose();
    h.resume(placeText("resumed", 1, 2048, 4096));
    expect(link.limits).toEqual({ maxMessageBytes: 2048, bytesPerSecond: 4096 });
    expect(link.send(0, "reliable", sealed(2044))).toEqual({ ok: false, reason: refusalWords("too-large") });
    h.last().lose();
    h.resume(placeText("resumed", 1, 70_000, 2_000_000));
    expect(link.limits).toEqual({ maxMessageBytes: 65536, bytesPerSecond: 1048576 });
    h.last().lose();
    h.resume(placeText("resumed", 1, 1023, 4096));
    expect(h.seen.ended).toEqual([TOO_SMALL]);
    expect(h.last().closed).toBe(true);
    h.clock.advance(60_000);
    expect(h.clock.pending()).toBe(0);
  });

  it("a text frame over 4 KB or a binary frame over the relay's size ends the link before it is parsed", async () => {
    const control = vi.mocked(decodeControl);
    const data = vi.mocked(decodeData);
    const pad = (bytes: number) => `{"t":"pong","x":"${"a".repeat(bytes - 19)}"}`;
    expect(new TextEncoder().encode(pad(4097)).length).toBe(4097);
    // 2,049 two-byte letters: under 4,096 characters, over 4,096 bytes.
    for (const text of [pad(4097), `{"t":"pong","x":"${"é".repeat(2049)}"}`, "x".repeat(1_000_000)]) {
      const h = setup();
      await h.place();
      control.mockClear();
      h.last().receive(text);
      expect(control).not.toHaveBeenCalled();
      expect(h.seen.ended).toEqual([NOT_ACCEPTED]);
      expect(h.last().closed).toBe(true);
    }
    // 4,096 bytes are parsed, and refused only for what they say.
    const atCap = setup();
    await atCap.place();
    control.mockClear();
    atCap.last().receive(pad(4096));
    expect(control).toHaveBeenCalledTimes(1);

    const h = setup();
    await h.place(placeText("opened", 0, 2048, 1048576));
    data.mockClear();
    h.last().receive(encodeData(1, "reliable", sealed(2043, 1)));
    expect(data).toHaveBeenCalledTimes(1);
    expect(h.seen.data.length).toBe(1);
    data.mockClear();
    h.last().receive(encodeData(1, "reliable", sealed(2044, 2)));
    expect(data).not.toHaveBeenCalled();
    expect(h.seen.ended).toEqual([NOT_ACCEPTED]);

    // A binary frame before a place is given is not decoded, whether opening or resuming.
    const opening = setup();
    const pending = openOnRelay(opening.deps, opening.req);
    opening.last().open();
    data.mockClear();
    opening.last().receive(encodeData(1, "reliable", sealed(2)));
    expect(data).not.toHaveBeenCalled();
    expect(await pending).toEqual({ ok: false, reason: NOT_ACCEPTED });

    const resuming = setup();
    await resuming.place();
    resuming.last().lose();
    resuming.clock.advance(500);
    resuming.last().open();
    data.mockClear();
    resuming.last().receive(encodeData(1, "reliable", sealed(2)));
    expect(data).not.toHaveBeenCalled();
    expect(resuming.seen.ended).toEqual([NOT_ACCEPTED]);
  });

  it("refusalWords gives the sentence for each refusal and none names an address or a session id", () => {
    expect(Object.fromEntries(REFUSALS.map((code) => [code, refusalWords(code)]))).toEqual({
      "no-session": "This session is not open on the relay.",
      "session-full": "The session is full.",
      "address-limit": "The relay has too many sessions or connections from this network.",
      "access-key": "The relay's access key is missing or wrong.",
      "too-large": "The message is too large for the relay.",
      "too-fast": "Messages were sent faster than the relay allows.",
      version: "The relay speaks another version of Lobby's protocol.",
      "not-host": "Only the host can remove someone from the session.",
    });
    for (const code of REFUSALS) {
      const words = refusalWords(code);
      expect(words).not.toMatch(/[0-9a-f]{8,}|:\/\/|\d+\.\d+\.\d+\.\d+|localhost|\.test|\.com/i);
      expect(words).not.toContain(SESSION);
      expect(words).not.toContain(RELAY);
    }
  });

  it("no reason or ended sentence holds the resume token, the session id or the relay address", async () => {
    const reasons: string[] = [];
    const collect = (r: { ok: boolean; reason?: string }) => {
      if (!r.ok && r.reason !== undefined) reasons.push(r.reason);
    };
    // Every way openOnRelay can fail.
    for (const answer of [...REFUSALS.map((code) => JSON.stringify({ t: "refused", code })), "garbage", placeText("opened", 0, 1, 1)]) {
      const h = setup("host", ACCESS_KEY);
      const pending = openOnRelay(h.deps, h.req);
      h.last().open();
      h.last().receive(answer);
      collect(await pending);
    }
    const silent = setup();
    const quiet = openOnRelay(silent.deps, silent.req);
    silent.clock.advance(30_000);
    collect(await quiet);

    // Every way a live link can end or refuse a send.
    const ends: ((h: ReturnType<typeof setup>, link: RelayLink) => void)[] = [
      (h) => h.last().receive("garbage"),
      (h) => h.last().receive('{"t":"ended","reason":"host-left"}'),
      (h) => h.last().receive('{"t":"refused","code":"too-fast"}'),
      (h) => {
        h.last().lose();
        h.clock.advance(30_000);
      },
      (h) => {
        h.last().lose();
        h.resume('{"t":"refused","code":"no-session"}');
      },
      (h) => {
        h.last().lose();
        h.resume(placeText("resumed", 1, 1, 1));
      },
      (h, link) => {
        h.last().lose();
        for (let i = 0; i < 257; i++) collect(link.send(0, "reliable", sealed(1)));
      },
      (h, link) => {
        collect(link.send(0, "reliable", sealed(70_000)));
        link.leave();
        collect(link.send(0, "reliable", sealed(1)));
      },
    ];
    for (const act of ends) {
      const h = setup("guest");
      const link = await h.place();
      act(h, link);
      reasons.push(...h.seen.ended);
    }
    const host = setup("host", ACCESS_KEY);
    const link = await host.place();
    collect(link.send(0, "reliable", sealed(1)));

    expect(reasons.length).toBeGreaterThan(20);
    for (const reason of reasons) {
      for (const secret of [TOKEN, SESSION, RELAY, "relay.test", ACCESS_KEY]) expect(reason).not.toContain(secret);
    }
  });

  it("a frame larger than a second's bytes is refused at the sender, so nothing waits that can never go", async () => {
    const h = setup();
    const link = await h.place(placeText("opened", 0, 65536, 1024));
    expect(link.limits).toEqual({ maxMessageBytes: 65536, bytesPerSecond: 1024 });
    expect(link.send(1, "reliable", sealed(1020))).toEqual({ ok: false, reason: refusalWords("too-large") });
    expect(link.send(1, "fast", sealed(1020))).toEqual({ ok: false, reason: refusalWords("too-large") });
    expect(link.send(1, "reliable", sealed(1019, 1))).toEqual({ ok: true });
    expect(link.send(1, "reliable", sealed(1019, 2))).toEqual({ ok: true });
    h.clock.advance(2_000);
    expect(h.sockets[0].frames().map(tagOf)).toEqual([1, 2]);

    // Whatever the limits and sizes, every reliable frame the link accepted arrives, in order: the line never stalls.
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1024, max: 70_000 }),
        fc.integer({ min: 1024, max: 1_100_000 }),
        fc.array(fc.integer({ min: 2, max: 70_000 }), { maxLength: 40 }),
        async (max, rate, sizes) => {
          const p = setup();
          const l = await p.place(placeText("opened", 0, max, rate));
          const accepted: number[] = [];
          sizes.forEach((size, i) => {
            if (l.send(1, "reliable", sealed(size, i)).ok) accepted.push(i);
          });
          let answered = 0;
          for (let step = 0; step < 300; step++) {
            p.clock.advance(10_000);
            const pings = p.sockets[0].texts().filter((t) => t === PING_TEXT).length;
            for (; answered < pings; answered++) p.sockets[0].receive('{"t":"pong"}');
          }
          expect(p.sockets.length).toBe(1);
          expect(p.seen.ended).toEqual([]);
          expect(p.sockets[0].frames().map(tagOf)).toEqual(accepted);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("a resumed with a smaller message size ends the link when a waiting frame no longer fits", async () => {
    const h = setup("guest");
    const link = await h.place();
    h.last().lose();
    expect(link.send(0, "reliable", sealed(1500, 1))).toEqual({ ok: true });
    expect(link.send(0, "reliable", sealed(3000, 2))).toEqual({ ok: true });
    h.resume(placeText("resumed", 1, 2048, 1048576));
    expect(h.seen.ended).toEqual([TOO_SMALL]);
    expect(h.seen.states).toEqual(["reconnecting"]);
    expect(h.last().sent.map((x) => x.data)).toEqual([RESUME_TEXT]);
    expect(h.last().closed).toBe(true);
    h.clock.advance(60_000);
    expect(h.sockets.length).toBe(2);
    expect(h.clock.pending()).toBe(0);

    // Waiting frames that still fit are sent.
    const fits = setup("guest");
    const g = await fits.place();
    fits.last().lose();
    expect(g.send(0, "reliable", sealed(2043, 1))).toEqual({ ok: true });
    fits.resume(placeText("resumed", 1, 2048, 1048576));
    expect(fits.seen.ended).toEqual([]);
    expect(fits.last().frames().map(tagOf)).toEqual([1]);
  });

  it("a resumed with a smaller rate ends the link when a waiting frame no longer fits", async () => {
    const h = setup();
    const link = await h.place();
    h.last().lose();
    expect(link.send(1, "reliable", sealed(3000, 1))).toEqual({ ok: true });
    h.resume(placeText("resumed", 0, 65536, 2048));
    expect(h.seen.ended).toEqual([TOO_SMALL]);
    expect(h.last().frames()).toEqual([]);
    expect(h.last().closed).toBe(true);
    h.clock.advance(60_000);
    expect(h.sockets.length).toBe(2);
    expect(h.clock.pending()).toBe(0);
  });

  it("sixty seconds with nothing from the relay closes the socket and reconnects", async () => {
    const h = setup();
    await h.place();
    h.clock.advance(50_000);
    h.last().receive('{"t":"pong"}');
    h.clock.advance(59_999);
    expect(h.sockets[0].closed).toBe(false);
    expect(h.seen.states).toEqual([]);
    h.clock.advance(1);
    expect(h.sockets[0].closed).toBe(true);
    expect(h.seen.states).toEqual(["reconnecting"]);
    h.resume();
    expect(h.last().texts()).toEqual([RESUME_TEXT]);
    expect(h.seen.states).toEqual(["reconnecting", "connected"]);
    expect(h.seen.ended).toEqual([]);
    // A data frame counts as hearing from the relay too.
    h.clock.advance(59_000);
    h.last().receive(encodeData(1, "fast", sealed(1)));
    h.clock.advance(59_000);
    expect(h.sockets.length).toBe(2);
    expect(h.seen.states).toEqual(["reconnecting", "connected"]);
  });

  it("ten resumes within sixty seconds end the link with words that say so", async () => {
    const h = setup("guest");
    await h.place();
    for (let i = 0; i < 9; i++) {
      h.last().lose();
      h.resume();
    }
    expect(h.seen.ended).toEqual([]);
    expect(h.seen.states.filter((s) => s === "connected").length).toBe(9);
    h.last().lose();
    h.resume();
    expect(h.seen.ended).toEqual([UNREACHABLE]);
    expect(h.seen.states.filter((s) => s === "connected").length).toBe(9);
    expect(h.last().closed).toBe(true);
    h.clock.advance(120_000);
    expect(h.sockets.length).toBe(11);
    expect(h.clock.pending()).toBe(0);

    // Resumes spread over more than sixty seconds go on.
    const slow = setup("guest");
    await slow.place();
    for (let i = 0; i < 15; i++) {
      slow.last().lose();
      slow.resume();
      slow.clock.advance(6_500);
    }
    expect(slow.seen.ended).toEqual([]);
    expect(slow.seen.states.filter((s) => s === "connected").length).toBe(15);
  });
});
