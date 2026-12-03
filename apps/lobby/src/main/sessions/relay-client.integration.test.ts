// Runs only when LOBBY_RELAY_BIN names a built relay (factory/checks.sh sets it after cargo build). A path that names no
// file fails, never skips. The relay listens on a free loopback port, and no test reaches any other host.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { connect, createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOBBY_MAX_MESSAGE_BYTES, MAX_TEXT_BYTES, openOnRelay, refusalWords, type RelayLink } from "./relay-client";
import { boundedSocket } from "./socket";
import { decodeControl, type Kind } from "./wire";

const BIN = process.env.LOBBY_RELAY_BIN;

// Asks the OS for a free loopback port.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(port, "127.0.0.1");
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
  });
}

// Opens or joins as the app will: the socket reads the link's live limits once it is placed.
async function openOn(req: Parameters<typeof openOnRelay>[1]) {
  let link: RelayLink | undefined;
  const deps = {
    connect: (url: string) => boundedSocket(url, { maxText: MAX_TEXT_BYTES, maxBinary: () => link?.limits.maxMessageBytes ?? LOBBY_MAX_MESSAGE_BYTES, allowLoopback: true }),
    now: Date.now,
    setTimer: (ms: number, cb: () => void) => {
      const t = setTimeout(cb, ms);
      return () => clearTimeout(t);
    },
    randomHex: (n: number) => randomBytes(n).toString("hex"),
  };
  const result = await openOnRelay(deps, req);
  if (result.ok) link = result.link;
  return result;
}

function until<T>(probe: () => T | undefined, ms = 5_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = probe();
      if (v !== undefined) return resolve(v);
      if (Date.now() - started > ms) return reject(new Error("timed out"));
      setTimeout(tick, 10);
    };
    tick();
  });
}

function record(link: RelayLink) {
  const seen = { data: [] as { from: number; kind: Kind; sealed: Uint8Array }[], arrived: [] as number[], ended: [] as string[] };
  link.on({
    data: (from, kind, sealed) => seen.data.push({ from, kind, sealed }),
    arrived: (p) => seen.arrived.push(p),
    left: () => {},
    state: () => {},
    ended: (r) => seen.ended.push(r),
  });
  return seen;
}

async function place(relay: string, session: string, as: "host" | "guest") {
  const result = await openOn({ relay, session, as });
  if (!result.ok) throw new Error(result.reason);
  return result.link;
}

describe.skipIf(!BIN)("relay client against the real relay", () => {
  let child: ChildProcess | undefined;
  // Each test awaits the start, so a relay that cannot start fails every test instead of skipping it.
  let ready: Promise<string>;

  const start = async () => {
    if (!BIN || !existsSync(BIN)) throw new Error("LOBBY_RELAY_BIN names no file");
    const port = await freePort();
    child = spawn(BIN, [], { env: { ...process.env, LOBBY_RELAY_LISTEN: `127.0.0.1:${port}` }, stdio: "ignore" });
    const started = Date.now();
    while (!(await accepts(port))) {
      if (Date.now() - started > 10_000) throw new Error("the relay did not listen within 10 seconds");
      await new Promise((r) => setTimeout(r, 50));
    }
    return `ws://127.0.0.1:${port}`;
  };

  beforeAll(() => {
    ready = start();
    ready.catch(() => {});
  });

  afterAll(() => {
    child?.kill();
  });

  it("a host and a guest exchange data through the real relay", async () => {
    const relay = await ready;
    const session = randomBytes(16).toString("hex");
    const host = await place(relay, session, "host");
    const fromGuest = record(host);
    const guest = await place(relay, session, "guest");
    const fromHost = record(guest);
    expect(guest.you).toBe(1);
    await until(() => (fromGuest.arrived.length > 0 ? true : undefined));
    expect(fromGuest.arrived).toEqual([1]);

    expect(host.send(1, "reliable", Uint8Array.from([1, 2, 3]))).toEqual({ ok: true });
    const got = await until(() => fromHost.data[0]);
    expect(got).toEqual({ from: 0, kind: "reliable", sealed: Uint8Array.from([1, 2, 3]) });

    expect(guest.send(0, "reliable", Uint8Array.from([4, 5]))).toEqual({ ok: true });
    const back = await until(() => fromGuest.data[0]);
    expect(back).toEqual({ from: 1, kind: "reliable", sealed: Uint8Array.from([4, 5]) });

    guest.leave();
    host.leave();
    expect(fromGuest.ended).toEqual([]);
    expect(fromHost.ended).toEqual([]);
  }, 20_000);

  it("the real relay's refusals match refusalWords' codes", async () => {
    const relay = await ready;
    const never = await openOn({ relay, session: randomBytes(16).toString("hex"), as: "guest" });
    expect(never).toEqual({ ok: false, reason: refusalWords("no-session") });

    const session = randomBytes(16).toString("hex");
    const host = await place(relay, session, "host");
    const guest = await place(relay, session, "guest");
    const seen = record(guest);
    guest.drop(1);
    const ended = await until(() => seen.ended[0]);
    expect(ended).toBe(refusalWords("not-host"));
    host.leave();

    const socket = boundedSocket(relay, { maxText: MAX_TEXT_BYTES, maxBinary: () => LOBBY_MAX_MESSAGE_BYTES, allowLoopback: true });
    const texts: string[] = [];
    socket.on({
      open: () => socket.send(JSON.stringify({ t: "open", v: 2, session: randomBytes(16).toString("hex"), token: randomBytes(16).toString("hex") })),
      message: (data) => {
        if (typeof data === "string") texts.push(data);
      },
      close: () => {},
    });
    const text = await until(() => texts[0]);
    socket.close();
    expect(decodeControl(text)).toEqual({ t: "refused", code: "version" });
    expect(refusalWords("version")).toBe("The relay speaks another version of Lobby's protocol.");
  }, 20_000);
});
