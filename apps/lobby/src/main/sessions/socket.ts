// Lobby's own WebSocket client (RFC 6455) for a relay, which is not trusted. It reads each frame's header first and ends
// the link before it reads or keeps a frame over the limit, so a relay cannot make Lobby hold a large message. It offers
// no extension, so nothing is compressed; masks every frame it sends; and checks the certificate as Node checks any TLS
// server's. What waits to be written is bounded too: one pong at most, and MAX_QUEUED_BYTES in all. A relay name is
// looked up once, every address it gives (or the address written) must be global unicast, and the connection goes to
// one of those addresses, so a second lookup cannot send it elsewhere. 127.0.0.1, and ws://, only with allowLoopback,
// which only tests pass.
// It never throws: every outcome is one close, with "not-accepted" when the relay broke the rules.
import { createHash, randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { connect as netConnect, isIP, type Socket as NetSocket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { isGlobalUnicast } from "../host/network-guard";
import type { Socket } from "./relay-client";

type SocketEvents = Parameters<Socket["on"]>[0];
export interface Network {
  lookup(host: string): Promise<string[]>;
  tlsConnect(options: { host: string; port: number; servername?: string }): NetSocket;
}

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_ANSWER_BYTES = 8_192;
const MAX_CONTROL_BYTES = 125;
const OP = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;
const KNOWN_OPS = new Set<number>(Object.values(OP));
const TOO_BIG = 1009;
const PROTOCOL = 1002;
const NORMAL = 1000;
const MAX_FRAME_HEAD = 14;                                // 2 bytes, an 8-byte length and the mask
// What may wait unwritten in the stream. Lobby sends a relay at most 1 MiB a second (relay-client.ts caps it there), so
// a relay that has left two seconds of that unread is not reading: the link ends rather than hold more.
const MAX_QUEUED_BYTES = 2 * 1_048_576;
// From the start of the connection to a valid upgrade answer; a relay that has not answered by then is unreachable.
const HANDSHAKE_MS = 10_000;
// After Lobby ends its half, the relay has this long to close its own before the stream is destroyed.
const CLOSE_GRACE_MS = 2_000;

const realNetwork: Network = {
  lookup: async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address),
  tlsConnect: (options) => tlsConnect(options),
};

export function boundedSocket(url: string, opts: { maxText: number; maxBinary(): number; allowLoopback: boolean }): Socket {
  return boundedSocketWith(url, opts, realNetwork);
}

// boundedSocket with the name lookup and the TLS connect passed in, for the tests.
export function boundedSocketWith(url: string, opts: { maxText: number; maxBinary(): number; allowLoopback: boolean }, network: Network): Socket {
  let events: SocketEvents = { open() {}, message() {}, close() {} };
  let state: "connecting" | "open" | "done" = "connecting";
  let stream: NetSocket | undefined;
  let buf: Buffer = Buffer.alloc(0);
  let handshaken = false;
  const key = randomBytes(16).toString("base64");

  // The message being gathered from fragments: its opcode, its parts and their total.
  let fragOp = 0;
  let parts: Buffer[] = [];
  let gathered = 0;
  let judged = false;                                     // the frame at the front of the buffer passed its size check
  let pongWaiting = false;                                // a pong is queued and not yet handed to the system
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;

  const finish = (reason?: "not-accepted") => {
    if (state === "done") return;
    state = "done";
    clearTimeout(handshakeTimer);
    buf = Buffer.alloc(0);
    parts = [];
    if (reason === undefined) events.close();
    else events.close(reason);
  };
  const later = (reason?: "not-accepted") => setImmediate(() => finish(reason));

  const write = (bytes: Buffer, written?: () => void) => {
    try {
      stream?.write(bytes, written);
    } catch {
      // the stream is going away; its close reports it
    }
  };
  // Whether a frame of this payload still keeps what waits to be written within MAX_QUEUED_BYTES.
  const fits = (len: number) => (stream?.writableLength ?? 0) + MAX_FRAME_HEAD + len <= MAX_QUEUED_BYTES;
  // Every frame the client sends is one masked frame with FIN set. The caller checks fits() first.
  const sendFrame = (op: number, payload: Buffer, written?: () => void) => {
    const mask = randomBytes(4);
    const len = payload.length;
    const head = len < 126 ? Buffer.from([0x80 | op, 0x80 | len])
      : len < 65_536 ? Buffer.from([0x80 | op, 0x80 | 126, len >> 8, len & 0xff])
      : Buffer.concat([Buffer.from([0x80 | op, 0x80 | 127]), Buffer.alloc(8)]);
    if (len >= 65_536) head.writeBigUInt64BE(BigInt(len), 2);
    const body = Buffer.alloc(len);
    for (let i = 0; i < len; i++) body[i] = payload[i] ^ mask[i & 3];
    write(Buffer.concat([head, mask, body]), written);
  };
  const status = (code: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(code);
    return b;
  };

  // A violation: a close frame best effort (none during the handshake, or past the write cap), then the stream is
  // destroyed at once.
  const violate = (code: number) => {
    if (state === "done") return;
    if (handshaken && fits(2)) sendFrame(OP.close, status(code));
    stream?.destroy();
    finish("not-accepted");
  };
  // Lobby's half is ended; a relay that never closes its own is cut off after CLOSE_GRACE_MS.
  const endStream = () => {
    const s = stream;
    if (!s) return;
    s.end();
    const t = setTimeout(() => s.destroy(), CLOSE_GRACE_MS);
    t.unref?.();
    s.once("close", () => clearTimeout(t));
  };

  const readAnswer = (): boolean => {
    const end = buf.indexOf("\r\n\r\n");
    if (end < 0 || end + 4 > MAX_ANSWER_BYTES) {
      if (buf.length >= MAX_ANSWER_BYTES) violate(PROTOCOL);
      return false;
    }
    const lines = buf.subarray(0, end).toString("latin1").split("\r\n");
    buf = buf.subarray(end + 4);
    const headers = new Map<string, string>();
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(":");
      if (colon <= 0) {
        violate(PROTOCOL);
        return false;
      }
      headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
    }
    const accept = createHash("sha1").update(key + GUID).digest("base64");
    const ok = /^HTTP\/1\.1 101(?: |$)/.test(lines[0])
      && headers.get("upgrade")?.toLowerCase() === "websocket"
      && (headers.get("connection") ?? "").toLowerCase().split(",").some((t) => t.trim() === "upgrade")
      && headers.get("sec-websocket-accept") === accept
      && !headers.has("sec-websocket-extensions")
      && !headers.has("sec-websocket-protocol");
    if (!ok) {
      violate(PROTOCOL);
      return false;
    }
    handshaken = true;
    clearTimeout(handshakeTimer);
    state = "open";
    events.open();
    return state === "open";
  };

  const deliver = (op: number, payload: Buffer) => {
    if (op === OP.binary) return events.message(new Uint8Array(payload));
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(payload);
    } catch {
      return violate(PROTOCOL);
    }
    events.message(text);
  };

  // Reads whole frames from the buffer. Each header is judged as soon as its bytes are in, before any payload.
  const readFrames = () => {
    while (state === "open") {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const op = buf[0] & 0x0f;
      const control = op >= 8;
      const len7 = buf[1] & 0x7f;
      if ((buf[0] & 0x70) !== 0 || !KNOWN_OPS.has(op) || (buf[1] & 0x80) !== 0) return violate(PROTOCOL);
      if (control && (!fin || len7 > MAX_CONTROL_BYTES)) return violate(fin ? TOO_BIG : PROTOCOL);
      if (op === OP.continuation && fragOp === 0) return violate(PROTOCOL);
      if ((op === OP.text || op === OP.binary) && fragOp !== 0) return violate(PROTOCOL);
      const at = len7 === 126 ? 4 : len7 === 127 ? 10 : 2;
      if (buf.length < at) return;
      let len = len7;
      if (len7 === 126) len = buf.readUInt16BE(2);
      else if (len7 === 127) {
        const high = buf.readUInt32BE(2);
        if (high & 0x80000000) return violate(TOO_BIG);
        len = high * 2 ** 32 + buf.readUInt32BE(6);
      }
      // Judged once per frame, even when its payload comes in several reads.
      if (!control && !judged) {
        judged = true;
        const message = op === OP.continuation ? fragOp : op;
        const prior = op === OP.continuation ? gathered : 0;
        const limit = message === OP.text ? opts.maxText : opts.maxBinary();
        if (prior + len > limit) return violate(TOO_BIG);
      }
      if (buf.length < at + len) return;
      // Copied out, so nothing keeps the receive buffer alive.
      const payload = Buffer.from(buf.subarray(at, at + len));
      buf = buf.subarray(at + len);
      judged = false;

      if (op === OP.ping) {
        // At most one pong waits to be written: a ping that arrives while one does is ignored, as RFC 6455 allows, so a
        // relay that pings and never reads cannot grow the queue.
        if (pongWaiting) continue;
        if (!fits(len)) return violate(TOO_BIG);
        pongWaiting = true;
        sendFrame(OP.pong, payload, () => {
          pongWaiting = false;
        });
      } else if (op === OP.close) {
        if (fits(2)) sendFrame(OP.close, payload.subarray(0, 2));
        endStream();
        return finish();
      } else if (op === OP.continuation) {
        if (len > 0) parts.push(payload);
        gathered += len;
        if (fin) {
          const whole = Buffer.concat(parts, gathered);
          const kind = fragOp;
          fragOp = 0;
          parts = [];
          gathered = 0;
          deliver(kind, whole);
        }
      } else if (op !== OP.pong) {
        if (fin) deliver(op, payload);
        else {
          fragOp = op;
          parts = len > 0 ? [payload] : [];
          gathered = len;
        }
      }
    }
  };

  const onData = (chunk: Buffer) => {
    if (state === "done") return;
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    if (!handshaken && !readAnswer()) return;
    readFrames();
  };

  const start = (s: NetSocket, connected: string, hostHeader: string, target: string) => {
    stream = s;
    handshakeTimer = setTimeout(() => {
      s.destroy();
      finish();
    }, HANDSHAKE_MS);
    handshakeTimer.unref?.();
    s.on(connected, () => {
      if (state === "done") return;
      write(Buffer.from([
        `GET ${target} HTTP/1.1`,
        `Host: ${hostHeader}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
        "", "",
      ].join("\r\n"), "latin1"));
    });
    s.on("data", onData);
    s.on("error", () => finish());
    s.on("end", () => finish());
    s.on("close", () => finish());
  };

  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    parsed = undefined;
  }
  const target = parsed ? `${parsed.pathname || "/"}${parsed.search}` : "/";
  if (parsed?.protocol === "ws:" && opts.allowLoopback && parsed.hostname === "127.0.0.1") {
    try {
      start(netConnect(parsed.port === "" ? 80 : Number(parsed.port), "127.0.0.1"), "connect", parsed.host, target);
    } catch {
      later();
    }
  } else if (parsed?.protocol === "wss:" && parsed.hostname !== "") {
    const u = parsed;
    const host = u.hostname.startsWith("[") && u.hostname.endsWith("]") ? u.hostname.slice(1, -1) : u.hostname;
    const port = u.port === "" ? 443 : Number(u.port);
    const connectTo = (address: string, servername: string | undefined) => {
      if (state === "done") return;
      try {
        start(network.tlsConnect({ host: address, port, ...(servername === undefined ? {} : { servername }) }), "secureConnect", u.host, target);
      } catch {
        later();
      }
    };
    // An address is judged as a looked-up one is; 127.0.0.1 is let through only with allowLoopback, for the tests.
    if (isIP(host) !== 0) {
      if (isGlobalUnicast(host) || (opts.allowLoopback && host === "127.0.0.1")) connectTo(host, undefined);
      else later("not-accepted");
    } else {
      // Looked up once; every address must be global unicast, and the connection goes to one that was checked. A lookup
      // that fails or gives nothing is a plain close, like any relay that cannot be reached, so the link retries.
      let lookedUp: Promise<string[]>;
      try {
        lookedUp = network.lookup(host);
      } catch {
        lookedUp = Promise.reject(new Error("lookup failed"));
      }
      lookedUp.then(
        (addresses) => {
          if (!Array.isArray(addresses) || addresses.length === 0) return later();
          if (!addresses.every((a) => typeof a === "string" && isGlobalUnicast(a))) return later("not-accepted");
          connectTo(addresses[0], host);
        },
        () => later(),
      );
    }
  } else {
    later();
  }

  return {
    send(data) {
      if (state !== "open") return;
      const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      if (!fits(bytes.length)) return violate(TOO_BIG);
      sendFrame(typeof data === "string" ? OP.text : OP.binary, bytes);
    },
    close() {
      if (state === "done") return;
      if (state === "open") {
        if (fits(2)) sendFrame(OP.close, status(NORMAL));
        endStream();
      } else stream?.destroy();
      finish();
    },
    on(e) {
      events = e;
    },
  };
}
