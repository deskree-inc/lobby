// The server is one each test writes on node:net, bound to 127.0.0.1 on a port the system picks, so it can send any
// bytes at all. No test reaches any other host.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { connect as netConnect, createServer, type Server, type Socket as NetSocket } from "node:net";
import os from "node:os";
import path from "node:path";
import { createServer as createTlsServer } from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOBBY_MAX_MESSAGE_BYTES, MAX_TEXT_BYTES, openOnRelay, type RelayLink, type Socket } from "./relay-client";
import { boundedSocket, boundedSocketWith } from "./socket";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const NOT_ACCEPTED = "The relay sent something Lobby does not accept.";
const SESSION = "5e55101d000000000000000000000a01";

function until<T>(probe: () => T | undefined, ms = 2_000): Promise<T | undefined> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const v = probe();
      if (v !== undefined || Date.now() - started > ms) return resolve(v);
      setTimeout(tick, 5);
    };
    tick();
  });
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One connection the server accepted: what the client sent, and whether it has gone.
class Peer {
  received = Buffer.alloc(0);
  closed = false;
  constructor(readonly socket: NetSocket) {
    accepted.push(socket);
    socket.on("data", (chunk: Buffer) => {
      this.received = Buffer.concat([this.received, chunk]);
    });
    socket.on("error", () => {});
    socket.on("end", () => {
      this.closed = true;
    });
    socket.on("close", () => {
      this.closed = true;
    });
  }
  private get end() {
    return this.received.indexOf("\r\n\r\n");
  }
  async request(): Promise<string> {
    await until(() => (this.end >= 0 ? true : undefined));
    return this.received.subarray(0, this.end).toString("latin1");
  }
  header(name: string, request: string) {
    const line = request.split("\r\n").find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`));
    return line?.slice(line.indexOf(":") + 1).trim();
  }
  // Answers the handshake. A test can put another accept value, more headers or the first frame bytes in the answer.
  async answer(over: { accept?: string; headers?: string[]; then?: Buffer } = {}) {
    const request = await this.request();
    const key = this.header("Sec-WebSocket-Key", request) ?? "";
    const accept = over.accept ?? createHash("sha1").update(key + GUID).digest("base64");
    const lines = ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, ...(over.headers ?? [])];
    this.write(Buffer.concat([Buffer.from(lines.join("\r\n") + "\r\n\r\n", "latin1"), over.then ?? Buffer.alloc(0)]));
    return request;
  }
  write(bytes: Buffer | Uint8Array) {
    try {
      this.socket.write(bytes, () => {});
    } catch {
      // the client has gone
    }
  }
  // Every frame the client sent after its request, unmasked.
  frames() {
    const out: { fin: boolean; op: number; masked: boolean; mask: Buffer; payload: Buffer }[] = [];
    let b = this.received.subarray(this.end + 4);
    while (b.length >= 2) {
      let len = b[1] & 0x7f;
      let at = 2;
      if (len === 126) {
        len = b.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        len = Number(b.readBigUInt64BE(2));
        at = 10;
      }
      const masked = (b[1] & 0x80) !== 0;
      const mask = masked ? b.subarray(at, at + 4) : Buffer.alloc(4);
      if (masked) at += 4;
      if (b.length < at + len) break;
      const payload = Buffer.from(b.subarray(at, at + len)).map((x, i) => x ^ mask[i % 4]);
      out.push({ fin: (b[0] & 0x80) !== 0, op: b[0] & 0x0f, masked, mask: Buffer.from(mask), payload: Buffer.from(payload) });
      b = b.subarray(at + len);
    }
    return out;
  }
}

// A frame as a server would write it, or as a hostile one might.
function frame(op: number, payload: Buffer | string, o: { fin?: boolean; rsv?: number; mask?: boolean } = {}): Buffer {
  const body = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  const b0 = ((o.fin ?? true) ? 0x80 : 0) | ((o.rsv ?? 0) << 4) | op;
  const m = o.mask ? 0x80 : 0;
  let head: Buffer;
  if (body.length < 126) head = Buffer.from([b0, m | body.length]);
  else if (body.length < 65_536) {
    head = Buffer.from([b0, m | 126, 0, 0]);
    head.writeUInt16BE(body.length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = b0;
    head[1] = m | 127;
    head.writeBigUInt64BE(BigInt(body.length), 2);
  }
  // A masked frame uses an all-zero mask, so its payload is unchanged.
  return Buffer.concat([head, o.mask ? Buffer.alloc(4) : Buffer.alloc(0), body]);
}

const servers: Server[] = [];
const temps: string[] = [];
const accepted: NetSocket[] = [];
afterEach(async () => {
  // A paused or half-open connection would keep its server from closing.
  for (const s of accepted.splice(0)) s.destroy();
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function serve(o: { allowHalfOpen?: boolean } = {}) {
  const peers: Peer[] = [];
  const server = createServer({ allowHalfOpen: o.allowHalfOpen ?? false }, (s) => peers.push(new Peer(s)));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  return {
    port,
    url: `ws://127.0.0.1:${port}/lobby`,
    peers,
    next: async () => (await until(() => peers[0]))!,
  };
}

function record(s: Socket) {
  const seen = { opens: 0, messages: [] as (string | Uint8Array)[], closes: [] as unknown[][] };
  s.on({
    open: () => seen.opens++,
    message: (d) => seen.messages.push(d),
    close: (...args: unknown[]) => seen.closes.push(args),
  });
  return seen;
}

const opts = (over: Partial<{ maxText: number; maxBinary(): number; allowLoopback: boolean }> = {}) => ({
  maxText: 64,
  maxBinary: () => 64,
  allowLoopback: true,
  ...over,
});

// Opens a client on a new server and finishes the handshake.
async function opened(o = opts()) {
  const srv = await serve();
  const client = boundedSocket(srv.url, o);
  const seen = record(client);
  const peer = await srv.next();
  await peer.answer();
  await until(() => (seen.opens > 0 ? true : undefined));
  expect(seen.opens).toBe(1);
  return { srv, client, seen, peer };
}

describe("boundedSocket", () => {
  it("a frame announced as larger than the limit ends the link before its bytes are read", async () => {
    const srv = await serve();
    const client = boundedSocket(srv.url, opts({ maxBinary: () => LOBBY_MAX_MESSAGE_BYTES }));
    const seen = record(client);
    const peer = await srv.next();
    const header = Buffer.alloc(10);
    header[0] = 0x82;
    header[1] = 0x7f;
    header.writeBigUInt64BE(1_073_741_824n, 2);
    await peer.answer({ then: header });
    // The server waits up to 2 seconds for the client to close, and only then writes the payload.
    await until(() => (peer.closed ? true : undefined), 2_000);
    const closedBeforePayload = peer.closed;
    peer.write(Buffer.alloc(1_024, 7));
    await pause(50);
    expect(closedBeforePayload).toBe(true);
    expect(seen.messages).toEqual([]);
    expect(seen.closes).toEqual([["not-accepted"]]);
  });

  it("a fragmented message is bounded by the sum of its parts", async () => {
    // Text: 5 then 6 bytes, over a limit of 10.
    const text = await opened(opts({ maxText: 10 }));
    text.peer.write(frame(1, "hello", { fin: false }));
    text.peer.write(frame(0, "world!"));
    await until(() => text.seen.closes[0]);
    expect(text.seen.messages).toEqual([]);
    expect(text.seen.closes).toEqual([["not-accepted"]]);

    // Binary: 6 then 5 bytes, over a limit of 10, read at each frame's header.
    let reads = 0;
    const binary = await opened(opts({ maxBinary: () => (reads++, 10) }));
    binary.peer.write(frame(2, Buffer.alloc(6, 1), { fin: false }));
    binary.peer.write(frame(0, Buffer.alloc(5, 2)));
    await until(() => binary.seen.closes[0]);
    expect(binary.seen.messages).toEqual([]);
    expect(binary.seen.closes).toEqual([["not-accepted"]]);
    expect(reads).toBe(2);

    // Parts that add up to exactly the limit arrive as one message, with a ping between them.
    const exact = await opened(opts({ maxText: 10 }));
    exact.peer.write(Buffer.concat([frame(1, "hello", { fin: false }), frame(9, "p"), frame(0, "world")]));
    await until(() => exact.seen.messages[0]);
    expect(exact.seen.messages).toEqual(["helloworld"]);
    expect(exact.seen.closes).toEqual([]);
    exact.client.close();
  });

  it("the handshake is refused when the server's accept value is wrong", async () => {
    const srv = await serve();
    const client = boundedSocket(srv.url, opts());
    const seen = record(client);
    const peer = await srv.next();
    await peer.answer({ accept: createHash("sha1").update("another key" + GUID).digest("base64") });
    await until(() => seen.closes[0]);
    expect(seen.opens).toBe(0);
    expect(seen.closes).toEqual([["not-accepted"]]);
  });

  it("no extension is offered and one the server names anyway ends the link", async () => {
    const srv = await serve();
    const client = boundedSocket(srv.url, opts());
    const seen = record(client);
    const peer = await srv.next();
    const request = await peer.answer({ headers: ["Sec-WebSocket-Extensions: permessage-deflate"] });
    expect(request.startsWith("GET /lobby HTTP/1.1\r\n")).toBe(true);
    expect(peer.header("Host", request)).toBe(`127.0.0.1:${srv.port}`);
    expect(peer.header("Sec-WebSocket-Version", request)).toBe("13");
    expect(peer.header("Sec-WebSocket-Extensions", request)).toBeUndefined();
    expect(peer.header("Sec-WebSocket-Protocol", request)).toBeUndefined();
    expect(peer.header("Cookie", request)).toBeUndefined();
    await until(() => seen.closes[0]);
    expect(seen.opens).toBe(0);
    expect(seen.closes).toEqual([["not-accepted"]]);
  });

  it("every frame the client sends is masked", async () => {
    const { client, peer, seen } = await opened();
    client.send("hi");
    client.send(Uint8Array.from([1, 2, 3]));
    peer.write(frame(9, "abc"));
    await until(() => (peer.frames().length >= 3 ? true : undefined));
    client.close();
    await until(() => (peer.frames().length >= 4 ? true : undefined));
    const sent = peer.frames();
    expect(sent.map((f) => [f.fin, f.op, f.masked])).toEqual([[true, 1, true], [true, 2, true], [true, 10, true], [true, 8, true]]);
    expect(sent.map((f) => [...f.payload])).toEqual([[...Buffer.from("hi")], [1, 2, 3], [...Buffer.from("abc")], [0x03, 0xe8]]);
    expect(new Set(sent.map((f) => f.mask.toString("hex"))).size).toBe(4);
    expect(seen.closes).toEqual([[]]);
  });

  it("a ping is answered and a pong is ignored", async () => {
    const { client, peer, seen } = await opened();
    peer.write(frame(9, "ping-data"));
    await until(() => (peer.frames().length >= 1 ? true : undefined));
    expect(peer.frames().map((f) => [f.op, f.payload.toString()])).toEqual([[10, "ping-data"]]);
    peer.write(frame(10, "unasked"));
    peer.write(frame(1, "after"));
    await until(() => seen.messages[0]);
    expect(seen.messages).toEqual(["after"]);
    expect(peer.frames().length).toBe(1);
    expect(seen.closes).toEqual([]);
    client.close();
  });

  it("a reserved bit, an unknown opcode, a masked server frame and an orphan continuation each end the link", async () => {
    const hostile = [
      frame(2, Buffer.from([1]), { rsv: 4 }),
      frame(1, "x", { rsv: 1 }),
      frame(3, Buffer.from([1])),
      frame(11, Buffer.alloc(0)),
      frame(2, Buffer.from([1]), { mask: true }),
      frame(0, Buffer.from([1])),
      frame(9, Buffer.alloc(0), { fin: false }),
      frame(9, Buffer.alloc(126)),
      Buffer.concat([frame(1, "a", { fin: false }), frame(2, Buffer.from([1]))]),
      frame(1, Buffer.from([0xc3, 0x28])),
    ];
    for (const bytes of hostile) {
      const { peer, seen } = await opened();
      peer.write(bytes);
      await until(() => seen.closes[0]);
      expect(seen.messages, bytes.toString("hex")).toEqual([]);
      expect(seen.closes, bytes.toString("hex")).toEqual([["not-accepted"]]);
      await until(() => (peer.closed ? true : undefined));
      expect(peer.closed).toBe(true);
    }
  });

  it("text and binary round-trip at exactly the limit", async () => {
    const text = "é".repeat(8);                        // 16 UTF-8 bytes
    const bytes = Uint8Array.from({ length: 32 }, (_, i) => i);
    const { client, peer, seen } = await opened(opts({ maxText: 16, maxBinary: () => 32 }));
    peer.write(Buffer.concat([frame(1, text), frame(2, Buffer.from(bytes))]));
    await until(() => seen.messages[1]);
    expect(seen.messages).toEqual([text, bytes]);
    expect(seen.messages[1]).toBeInstanceOf(Uint8Array);
    client.send(seen.messages[0]);
    client.send(seen.messages[1]);
    await until(() => (peer.frames().length >= 2 ? true : undefined));
    expect(peer.frames().map((f) => [f.op, [...f.payload]])).toEqual([[1, [...Buffer.from(text)]], [2, [...bytes]]]);

    // One byte more is refused.
    const over = await opened(opts({ maxText: 16, maxBinary: () => 32 }));
    over.peer.write(frame(1, text + "a"));
    await until(() => over.seen.closes[0]);
    expect(over.seen.closes).toEqual([["not-accepted"]]);
    client.close();
  });

  // 30 s: openssl makes a 2048-bit RSA key first, which alone can take seconds on a Windows runner.
  it("a wss server with a certificate the system does not trust is refused", async () => {
    // A missing openssl fails the test: it is never skipped.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lobby-socket-cert-"));
    temps.push(dir);
    const certFile = path.join(dir, "cert.pem");
    const keyFile = path.join(dir, "key.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1",
      "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
    let secured = 0;
    let request = 0;
    const server = createTlsServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, (s) => {
      secured++;
      s.on("data", () => request++);
      s.on("error", () => {});
    });
    server.on("tlsClientError", () => {});
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };

    // allowLoopback lets 127.0.0.1 past the address check; the certificate is still checked.
    const seen = record(boundedSocket(`wss://127.0.0.1:${port}/`, opts()));
    await until(() => seen.closes[0]);
    await pause(50);
    expect(seen.opens).toBe(0);
    expect(seen.closes).toEqual([[]]);
    expect(secured).toBe(0);
    expect(request).toBe(0);
  }, 30_000);

  it("a ws address is refused unless it is 127.0.0.1 with allowLoopback", async () => {
    const srv = await serve();
    const refused: [string, boolean][] = [
      [`ws://127.0.0.1:${srv.port}/`, false],
      [`ws://localhost:${srv.port}/`, true],
      [`http://127.0.0.1:${srv.port}/`, true],
      [`https://127.0.0.1:${srv.port}/`, true],
      ["not an address", true],
      ["", true],
    ];
    for (const [url, allowLoopback] of refused) {
      const seen = record(boundedSocket(url, opts({ allowLoopback })));
      expect(seen.closes, url).toEqual([]);
      await until(() => seen.closes[0]);
      expect(seen.closes, url).toEqual([[]]);
      expect(seen.opens).toBe(0);
    }
    await pause(50);
    expect(srv.peers.length).toBe(0);

    // The same server, with 127.0.0.1 and allowLoopback, is reached.
    const client = boundedSocket(srv.url, opts());
    record(client);
    expect((await srv.next()) !== undefined).toBe(true);
    client.close();
  });

  it("a 64-bit length is compared in full", async () => {
    for (const high of [1, 0x80000000]) {
      const { peer, seen } = await opened(opts({ maxBinary: () => 100 }));
      const header = Buffer.alloc(10);
      header[0] = 0x82;
      header[1] = 0x7f;
      header.writeUInt32BE(high, 2);
      header.writeUInt32BE(10, 6);                    // 2^32 + 10 must not read as 10
      peer.write(Buffer.concat([header, Buffer.alloc(10, 1)]));
      await until(() => seen.closes[0]);
      expect(seen.messages).toEqual([]);
      expect(seen.closes).toEqual([["not-accepted"]]);
    }
  });

  it("send before open and after close is ignored, and close is reported once", async () => {
    const srv = await serve();
    const client = boundedSocket(srv.url, opts());
    const seen = record(client);
    client.send("early");
    const peer = await srv.next();
    await peer.answer();
    await until(() => (seen.opens > 0 ? true : undefined));
    client.close();
    client.close();
    client.send("late");
    await until(() => (peer.closed ? true : undefined));
    expect(peer.frames().map((f) => f.op)).toEqual([8]);
    expect(seen.closes).toEqual([[]]);
  });

  it("a close frame from the server is answered and reported as a plain close", async () => {
    const { peer, seen } = await opened();
    peer.write(frame(8, Buffer.from([0x03, 0xe9])));
    await until(() => seen.closes[0]);
    await until(() => (peer.frames().length > 0 ? true : undefined));
    expect(peer.frames().map((f) => [f.op, [...f.payload]])).toEqual([[8, [0x03, 0xe9]]]);
    expect(seen.closes).toEqual([[]]);
  });

  it("an answer longer than 8192 bytes with no end ends the link", async () => {
    const srv = await serve();
    const seen = record(boundedSocket(srv.url, opts()));
    const peer = await srv.next();
    await peer.request();
    peer.write(Buffer.from("HTTP/1.1 101 Switching Protocols\r\nX-Filler: " + "a".repeat(9_000), "latin1"));
    await until(() => seen.closes[0]);
    expect(seen.opens).toBe(0);
    expect(seen.closes).toEqual([["not-accepted"]]);
  });

  it("openOnRelay over a bounded socket ends with words when the relay sends an oversized frame", async () => {
    const srv = await serve();
    let link: RelayLink | undefined;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const deps = {
      connect: (url: string) => boundedSocket(url, { maxText: MAX_TEXT_BYTES, maxBinary: () => link?.limits.maxMessageBytes ?? LOBBY_MAX_MESSAGE_BYTES, allowLoopback: true }),
      now: Date.now,
      setTimer: (ms: number, cb: () => void) => {
        const t = setTimeout(() => {
          timers.delete(t);
          cb();
        }, ms);
        timers.add(t);
        return () => {
          clearTimeout(t);
          timers.delete(t);
        };
      },
      randomHex: (n: number) => "ab".repeat(n),
    };
    const placing = openOnRelay(deps, { relay: srv.url, session: SESSION, as: "host" });
    const peer = await srv.next();
    await peer.answer();
    await until(() => (peer.frames().length > 0 ? true : undefined));
    expect(JSON.parse(peer.frames()[0].payload.toString()).t).toBe("open");
    peer.write(frame(1, JSON.stringify({ t: "opened", you: 0, limits: { maxMessageBytes: 2_048, bytesPerSecond: 1_048_576 } })));
    const result = await placing;
    if (!result.ok) throw new Error(result.reason);
    link = result.link;
    const ended: string[] = [];
    link.on({ data() {}, arrived() {}, left() {}, state: (s) => ended.push(s), ended: (r) => ended.push(r) });

    // Within Lobby's own 65,536 but over the 2,048 this relay stated.
    const header = Buffer.from([0x82, 126, 0, 0]);
    header.writeUInt16BE(2_049, 2);
    peer.write(header);
    await until(() => ended[0]);
    expect(ended).toEqual([NOT_ACCEPTED]);
    await pause(700);                                 // past the first reconnect's 500 ms
    expect(srv.peers.length).toBe(1);
    expect(ended).toEqual([NOT_ACCEPTED]);
    expect(timers.size).toBe(0);
  });
});

describe("boundedSocket and the names it looks up", () => {
  it("a relay name that resolves to a private address is refused before anything connects", async () => {
    for (const address of ["10.0.0.7", "127.0.0.1", "192.168.1.2", "169.254.1.1", "::1", "fd00::1", "::ffff:10.0.0.1"]) {
      const connects: unknown[] = [];
      const lookups: string[] = [];
      const seen = record(boundedSocketWith("wss://relay.example.com/lobby", opts({ allowLoopback: false }), {
        lookup: async (host) => (lookups.push(host), [address]),
        tlsConnect: (o) => (connects.push(o), netConnect(1, "127.0.0.1")),
      }));
      expect(seen.closes).toEqual([]);
      await until(() => seen.closes[0]);
      expect(lookups).toEqual(["relay.example.com"]);
      expect(seen.closes, address).toEqual([["not-accepted"]]);
      expect(connects).toEqual([]);
    }
  });

  it("a name with one public and one private address is refused", async () => {
    const connects: unknown[] = [];
    const seen = record(boundedSocketWith("wss://relay.example.com/", opts({ allowLoopback: false }), {
      lookup: async () => ["8.8.8.8", "10.1.2.3"],
      tlsConnect: (o) => (connects.push(o), netConnect(1, "127.0.0.1")),
    }));
    await until(() => seen.closes[0]);
    expect(seen.closes).toEqual([["not-accepted"]]);
    expect(connects).toEqual([]);
  });

  it("a failed lookup is a plain close and never throws", async () => {
    const lookups: (() => Promise<string[]>)[] = [
      async () => {
        throw new Error("no such name");
      },
      async () => [],
      () => {
        throw new Error("thrown at once");
      },
    ];
    for (const lookup of lookups) {
      const connects: unknown[] = [];
      let seen: ReturnType<typeof record> | undefined;
      expect(() => {
        seen = record(boundedSocketWith("wss://relay.example.com/", opts({ allowLoopback: false }), {
          lookup,
          tlsConnect: (o) => (connects.push(o), netConnect(1, "127.0.0.1")),
        }));
      }).not.toThrow();
      expect(seen!.closes).toEqual([]);
      await until(() => seen!.closes[0]);
      await pause(20);
      expect(seen!.closes).toEqual([[]]);
      expect(connects).toEqual([]);
    }
  });

  it("a connect that throws is reported as one close on a later tick", async () => {
    const seen = record(boundedSocketWith("wss://203.0.113.9:8443/", opts({ allowLoopback: false }), {
      lookup: async () => {
        throw new Error("an address needs no lookup");
      },
      tlsConnect: () => {
        throw new Error("cannot connect");
      },
    }));
    expect(seen.closes).toEqual([]);
    await until(() => seen.closes[0]);
    await pause(20);
    expect(seen.closes).toEqual([[]]);
  });

  it("the connection goes to the address that was checked, with the name as the TLS server name", async () => {
    // The test's connect stands in for node:tls: it records what it was asked, then reaches the plain test server.
    const srv = await serve();
    const connects: unknown[] = [];
    const client = boundedSocketWith("wss://relay.example.com:8443/lobby", opts({ allowLoopback: false }), {
      lookup: async () => ["8.8.8.8", "2001:4860:4860::8888"],
      tlsConnect: (o) => {
        connects.push(o);
        const s = netConnect(srv.port, "127.0.0.1");
        s.once("connect", () => s.emit("secureConnect"));
        return s;
      },
    });
    const seen = record(client);
    const peer = await srv.next();
    const request = await peer.answer();
    await until(() => (seen.opens > 0 ? true : undefined));
    expect(connects).toEqual([{ host: "8.8.8.8", port: 8443, servername: "relay.example.com" }]);
    expect(peer.header("Host", request)).toBe("relay.example.com:8443");
    expect(seen.opens).toBe(1);
    client.close();
  });
});

// Opens through the seam, so the test holds the client's own stream: the name "resolves" to a public address, and the
// stand-in TLS connect reaches the plain test server.
async function openedThrough(srv: Awaited<ReturnType<typeof serve>>) {
  let stream: NetSocket | undefined;
  const client = boundedSocketWith(`wss://relay.example.com:${srv.port}/`, opts({ allowLoopback: false }), {
    lookup: async () => ["8.8.8.8"],
    tlsConnect: () => {
      const s = netConnect(srv.port, "127.0.0.1");
      s.once("connect", () => s.emit("secureConnect"));
      stream = s;
      return s;
    },
  });
  const seen = record(client);
  const peer = await srv.next();
  await peer.answer();
  await until(() => (seen.opens > 0 ? true : undefined));
  expect(seen.opens).toBe(1);
  return { client, seen, peer, stream: stream! };
}

describe("what boundedSocket writes, and how long it waits", () => {
  it("a relay that sends pings and never reads cannot grow what Lobby queues", async () => {
    const srv = await serve();
    const { client, seen, peer, stream } = await openedThrough(srv);
    peer.socket.pause();
    let most = 0;
    stream.on("data", () => {
      most = Math.max(most, stream.writableLength);
    });
    // About 25 MB of 125-byte pings, far more than the system's buffers take, and none of the pongs is read.
    const batch = Buffer.concat(Array.from({ length: 1_000 }, () => frame(9, Buffer.alloc(125, 1))));
    for (let i = 0; i < 200; i++) await new Promise<void>((r) => peer.socket.write(batch, () => r()));
    await pause(50);
    // Every ping was read, yet what waited to be written never passed one pong, and the link stays open.
    expect(stream.bytesRead).toBeGreaterThan(200 * batch.length);
    expect(most).toBeLessThanOrEqual(2 + 4 + 125);
    expect(seen.closes).toEqual([]);
    client.close();
  }, 20_000);

  it("send past the write cap closes the socket and never throws", async () => {
    const srv = await serve();
    const { client, seen, peer, stream } = await openedThrough(srv);
    peer.socket.pause();
    const big = new Uint8Array(65_536);
    let most = 0;
    for (let i = 0; i < 2_000 && seen.closes.length === 0; i++) {
      expect(() => client.send(big)).not.toThrow();
      most = Math.max(most, stream.writableLength);
    }
    expect(seen.closes).toEqual([["not-accepted"]]);
    expect(most).toBeLessThanOrEqual(2 * 1_048_576);
    expect(stream.destroyed).toBe(true);
    expect(() => client.send(big)).not.toThrow();
    expect(seen.closes).toEqual([["not-accepted"]]);
  });

  it("a relay that never closes its half is cut off after the grace time", async () => {
    const srv = await serve({ allowHalfOpen: true });
    const { client, seen, stream } = await openedThrough(srv);
    client.close();
    expect(seen.closes).toEqual([[]]);
    await pause(500);
    expect(stream.destroyed).toBe(false);
    await until(() => (stream.destroyed ? true : undefined), 3_000);
    expect(stream.destroyed).toBe(true);
  });

  it("a relay that does not answer the upgrade within 10 seconds is a plain close", async () => {
    const srv = await serve();
    const tick = () => new Promise((r) => setImmediate(r));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const seen = record(boundedSocket(srv.url, opts()));
      while (srv.peers.length === 0) await tick();
      const peer = srv.peers[0];
      while (peer.received.indexOf("\r\n\r\n") < 0) await tick();
      vi.advanceTimersByTime(9_999);
      await tick();
      expect(seen.closes).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(seen.closes).toEqual([[]]);
      while (!peer.closed) await tick();
      expect(seen.opens).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a wss address that is not global unicast is refused before anything connects", async () => {
    const cases: [string, boolean][] = [
      ["wss://10.0.0.1/", false],
      ["wss://[::ffff:a00:1]/", false],
      ["wss://[fd00::1]:8443/", false],
      ["wss://127.0.0.1/", false],
      ["wss://169.254.169.254/", true],
    ];
    for (const [url, allowLoopback] of cases) {
      const connects: unknown[] = [];
      const seen = record(boundedSocketWith(url, opts({ allowLoopback }), {
        lookup: async () => ["8.8.8.8"],
        tlsConnect: (o) => (connects.push(o), netConnect(1, "127.0.0.1")),
      }));
      expect(seen.closes, url).toEqual([]);
      await until(() => seen.closes[0]);
      expect(seen.closes, url).toEqual([["not-accepted"]]);
      expect(connects, url).toEqual([]);
    }

    // A global address, and 127.0.0.1 with allowLoopback, are connected to as written, with no server name.
    for (const [url, allowLoopback, host] of [["wss://8.8.8.8/", false, "8.8.8.8"], ["wss://127.0.0.1:9/", true, "127.0.0.1"]] as const) {
      const connects: unknown[] = [];
      const client = boundedSocketWith(url, opts({ allowLoopback }), {
        lookup: async () => [],
        tlsConnect: (o) => {
          connects.push(o);
          const s = netConnect(1, "127.0.0.1");
          s.on("error", () => {});
          return s;
        },
      });
      record(client);
      expect(connects).toEqual([{ host, port: url.includes(":9/") ? 9 : 443 }]);
      client.close();
    }
  });
});
