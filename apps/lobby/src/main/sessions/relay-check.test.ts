// Runs only when LOBBY_RELAY_BIN names a built relay (factory/checks.sh sets it after cargo build). A path that names no
// file fails, never skips, and so does a missing openssl. The relay serves wss:// on a free loopback port with a
// certificate made here in a temp folder, and no test reaches any other host.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect, createServer as createTlsServer, type Server as TlsServer } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkRelay } from "./relay-check";
import { LOBBY_MAX_MESSAGE_BYTES, MAX_TEXT_BYTES, openOnRelay, type Socket } from "./relay-client";
import { boundedSocket, boundedSocketWith } from "./socket";

const BIN = process.env.LOBBY_RELAY_BIN;
const ACCESS_KEY = "made-up-access-key-0123456789";
const LIMITS = { maxText: MAX_TEXT_BYTES, maxBinary: () => LOBBY_MAX_MESSAGE_BYTES, allowLoopback: true };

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

const setTimer = (ms: number, cb: () => void) => {
  const t = setTimeout(cb, ms);
  return () => clearTimeout(t);
};

describe.skipIf(!BIN)("the relay check against the real relay", () => {
  let child: ChildProcess | undefined;
  let dir: string | undefined;
  const servers: TlsServer[] = [];
  // Each test awaits the start, so a relay that cannot start fails every test instead of skipping it.
  let ready: Promise<{ address: string; cert: Buffer; key: Buffer }>;

  const start = async () => {
    if (!BIN || !existsSync(BIN)) throw new Error("LOBBY_RELAY_BIN names no file");
    dir = mkdtempSync(join(tmpdir(), "lobby-relay-check-"));
    const certFile = join(dir, "cert.pem");
    const keyFile = join(dir, "key.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1",
      "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
    const port = await freePort();
    child = spawn(BIN, [], {
      env: {
        ...process.env, LOBBY_RELAY_LISTEN: `127.0.0.1:${port}`, LOBBY_RELAY_CERT: certFile, LOBBY_RELAY_KEY: keyFile,
        LOBBY_RELAY_ACCESS_KEY: ACCESS_KEY, LOBBY_RELAY_SESSIONS_PER_ADDRESS: "1",
      },
      stdio: "ignore",
    });
    const started = Date.now();
    while (!(await accepts(port))) {
      if (Date.now() - started > 10_000) throw new Error("the relay did not listen within 10 seconds");
      await new Promise((r) => setTimeout(r, 50));
    }
    return { address: `wss://127.0.0.1:${port}/`, cert: readFileSync(certFile), key: readFileSync(keyFile) };
  };

  // boundedSocket with the temp certificate trusted, as the system trusts a real relay's.
  const trusting = (cert: Buffer) => (url: string) => boundedSocketWith(url, LIMITS, {
    lookup: async () => [],
    tlsConnect: (options) => tlsConnect({ ...options, ca: cert }),
  });

  beforeAll(() => {
    ready = start();
    ready.catch(() => {});
  });

  afterAll(() => {
    child?.kill();
    for (const server of servers) server.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("a relay that answers is reachable, with the time it took", async () => {
    const { address, cert } = await ready;
    const result = await checkRelay({ address, connect: trusting(cert), now: Date.now, setTimer, timeoutMs: 10_000 });
    if (!result.reachable) throw new Error(result.reason);
    expect(Number.isInteger(result.ms)).toBe(true);
    expect(result.ms).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(result.at))).toBe(false);
  }, 20_000);

  it("a certificate the system does not trust is not reachable, with Lobby's words", async () => {
    const { address } = await ready;
    const result = await checkRelay({ address, connect: (url) => boundedSocket(url, LIMITS), now: Date.now, setTimer, timeoutMs: 10_000 });
    expect(result).toEqual({ reachable: false, reason: "Lobby could not reach the relay, or could not trust its certificate.", at: expect.any(String) });
  }, 20_000);

  it("no answer within the limit is not reachable", async () => {
    const { cert, key } = await ready;
    // A server with the same certificate that takes the connection, reads what comes, and never says a word.
    let accepted = 0;
    let closed = 0;
    const server = createTlsServer({ key, cert }, (s) => {
      accepted++;
      s.resume();
      s.on("error", () => {});
      s.on("close", () => closed++);
    });
    server.on("tlsClientError", () => {});
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };

    const result = await checkRelay({ address: `wss://127.0.0.1:${port}/`, connect: trusting(cert), now: Date.now, setTimer, timeoutMs: 300 });
    expect(result).toEqual({ reachable: false, reason: "The relay did not answer in time.", at: expect.any(String) });
    expect(accepted).toBe(1);
    await until(() => (closed === 1 ? true : undefined));
  }, 20_000);

  it("the check sends no access key and no invitation, and the relay sees no session", async () => {
    const { address, cert } = await ready;
    const sent: (string | Uint8Array)[] = [];
    let closes = 0;
    // The socket the check is given, recording every frame it sends and every close it asks for.
    const recording = (url: string): Socket => {
      const inner = trusting(cert)(url);
      return {
        send: (data) => {
          sent.push(data);
          inner.send(data);
        },
        close: () => {
          closes++;
          inner.close();
        },
        on: (e) => inner.on(e),
      };
    };
    const result = await checkRelay({ address, connect: recording, now: Date.now, setTimer, timeoutMs: 10_000 });
    expect(result.reachable).toBe(true);
    expect(sent).toEqual(['{"t":"ping"}']);
    for (const frame of sent) {
      const text = typeof frame === "string" ? frame : Buffer.from(frame).toString("latin1");
      for (const secret of [ACCESS_KEY, "session", "token", "lobby:join"]) expect(text).not.toContain(secret);
    }
    expect(closes).toBeGreaterThan(0);

    // The relay allows one session from this address, and a host can still open it: the check held none.
    const opened = await openOnRelay(
      { connect: trusting(cert), now: Date.now, setTimer, randomHex: (n) => randomBytes(n).toString("hex") },
      { relay: address, session: randomBytes(16).toString("hex"), as: "host", accessKey: ACCESS_KEY },
    );
    if (!opened.ok) throw new Error(opened.reason);
    opened.link.leave();
  }, 20_000);
});
