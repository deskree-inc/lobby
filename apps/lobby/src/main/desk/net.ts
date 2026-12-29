// How the computers of a desk reach each other (ADR 0095): a TLS 1.2 connection on the local network whose only key is
// one both ends already hold (ECDHE-PSK, so a key found later opens nothing recorded earlier), and a UDP question that
// finds a desk's address again after it changed. No certificate, no server of anyone's, and no package: node:tls.
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { connect as tlsConnect, createServer, type TLSSocket } from "node:tls";
import { cleanName, isId, lineReader, readMessage, type Message } from "./wire";

export const DESK_PORT = 24817;
const TLS = { minVersion: "TLSv1.2", maxVersion: "TLSv1.2", ciphers: "ECDHE-PSK-CHACHA20-POLY1305" } as const;
const QUIET_MS = 7000;                                         // a connection that hears nothing for this long is dropped
const PING_MS = 2000;
const CONNECT_MS = 4000;
const MAX_WAITING = 32 * 1024 * 1024;                          // bytes not yet sent before a connection counts as stuck

// Home and office networks only (and 100.64/10, which private networks such as Tailscale use): never the internet.
const NEAR = new BlockList();
for (const [net, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16], ["100.64.0.0", 10], ["127.0.0.0", 8]] as const) NEAR.addSubnet(net, bits);
export function isNear(address: string | undefined): boolean {
  const v4 = (address ?? "").replace(/^::ffff:/iu, "");
  return isIPv4(v4) && NEAR.check(v4);
}

export interface Link {
  readonly address: string;
  send(m: Message): void;
  onMessage(cb: (m: Message) => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

function linkOf(socket: TLSSocket): Link {
  const address = (socket.remoteAddress ?? "").replace(/^::ffff:/iu, "");
  let deliver: ((m: Message) => void) | undefined;
  const early: Message[] = [];
  const closers: (() => void)[] = [];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    socket.destroy();
    for (const cb of closers) cb();
  };
  const send = (m: Message) => {
    if (closed || !socket.writable) return;
    if (socket.writableLength > MAX_WAITING) { close(); return; }
    socket.write(`${JSON.stringify(m)}\n`);
  };
  // Counted from what was heard, not with the socket's own timeout, which every ping sent from here would start again: a
  // computer asleep or off the network would keep the mouse until the system gave up on it, minutes later.
  let heard = performance.now();
  const ping = setInterval(() => { if (performance.now() - heard > QUIET_MS) close(); else send({ t: "ping" }); }, PING_MS);
  const read = lineReader((line) => {
    if (closed) return;
    const m = readMessage(line);
    if (m === undefined) close();
    else if (m.t === "ping") return;
    else if (deliver) deliver(m);
    else if (early.length < 16) early.push(m);
    else close();
  });
  socket.setNoDelay(true);
  socket.on("data", (chunk) => { heard = performance.now(); if (!read(chunk)) close(); });
  socket.on("error", close);
  socket.on("close", close);
  return {
    address, send, close,
    onMessage: (cb) => { deliver = cb; for (const m of early.splice(0)) cb(m); },
    onClose: (cb) => { if (closed) cb(); else closers.push(cb); },
  };
}

export interface Listener { close(): void; port: number }

// The computer with the mouse and keyboard listens. keyOf gives the key an identity must hold, or nothing.
export function listen(deps: { port: number; keyOf(identity: string): Buffer | undefined; onLink(identity: string, link: Link): void; onError(error: Error): void }): Promise<Listener> {
  const names = new WeakMap<object, string>();
  const server = createServer({
    ...TLS, handshakeTimeout: CONNECT_MS,
    pskCallback: (socket, identity) => {
      const key = isNear(socket.remoteAddress) ? deps.keyOf(identity) : undefined;
      if (key === undefined) return null;
      names.set(socket, identity);
      return key;
    },
  }, (socket) => {
    const identity = names.get(socket);
    if (identity === undefined) socket.destroy();
    else deps.onLink(identity, linkOf(socket));
  });
  server.maxConnections = 32;
  server.on("connection", (socket) => { if (!isNear(socket.remoteAddress)) socket.destroy(); });
  server.on("tlsClientError", (_error, socket) => socket.destroy());
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(deps.port, "0.0.0.0", () => {
      server.off("error", reject);
      server.on("error", deps.onError);
      const at = server.address();
      resolve({ port: typeof at === "object" && at !== null ? at.port : deps.port, close: () => { server.close(); } });
    });
  });
}

// The other computer connects out. Undefined when nobody answers there, or whoever does lacks the key.
export function connect(address: string, port: number, identity: string, key: Buffer): Promise<Link | undefined> {
  if (!isNear(address)) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const socket = tlsConnect({ ...TLS, host: address, port, checkServerIdentity: () => undefined, pskCallback: () => ({ psk: key, identity }) });
    const failed = () => { clearTimeout(timer); socket.destroy(); resolve(undefined); };
    const timer = setTimeout(failed, CONNECT_MS);
    socket.once("error", failed);
    socket.once("close", failed);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      socket.off("error", failed);
      socket.off("close", failed);
      resolve(linkOf(socket));
    });
  });
}

// Finding a desk: a question sent to everyone on the network, answered with a name and a port. Neither proves
// anything, so nothing rests on them: only the key opens the connection.
export interface Found { address: string; port: number; desk: string; name: string }
const TAG = "lobby-desk-1";

export function addressesHere(): string[] {
  return Object.values(networkInterfaces()).flatMap((list) => list ?? []).filter((a) => a.family === "IPv4" && !a.internal && isNear(a.address)).map((a) => a.address);
}

function broadcasts(): string[] {
  const out = new Set<string>(["255.255.255.255"]);
  for (const a of Object.values(networkInterfaces()).flatMap((list) => list ?? [])) {
    if (a.family !== "IPv4" || a.internal) continue;
    const mask = a.netmask.split(".").map(Number);
    out.add(a.address.split(".").map((n, i) => (Number(n) | (~mask[i] & 255))).join("."));
  }
  return [...out];
}

// Answers while the desk is on, or while a code shows (then it says so, for the computer that has the code).
export function answerFinds(deps: { port: number; tcpPort: number; desk: string; name: string; pairing(): boolean; joined(): boolean }): Promise<{ close(): void } | undefined> {
  return new Promise((resolve) => {
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    let answered = 0;
    const reset = setInterval(() => { answered = 0; }, 1000);
    const close = () => { clearInterval(reset); try { socket.close(); } catch { /* closed already */ } };
    socket.on("error", () => { close(); resolve(undefined); });
    socket.on("message", (bytes, from) => {
      if (bytes.length > 200 || !isNear(from.address) || answered >= 20) return;
      const [tag, what] = bytes.toString("utf8").split(" ");
      if (tag !== TAG || !((what === "pairing" && deps.pairing()) || (what === deps.desk && deps.joined()))) return;
      answered += 1;
      socket.send(JSON.stringify({ tag: TAG, desk: deps.desk, port: deps.tcpPort, name: deps.name }), from.port, from.address, () => undefined);
    });
    socket.bind(deps.port, "0.0.0.0", () => resolve({ close }));
  });
}

// what: "pairing" for any desk showing a code, or one desk's id.
export function find(what: string, port: number, ms: number, to: () => string[] = broadcasts): Promise<Found[]> {
  return new Promise((resolve) => {
    const socket: UdpSocket = createSocket("udp4");
    const found = new Map<string, Found>();
    let over = false;
    const done = () => {
      if (over) return;
      over = true;
      clearInterval(again);
      clearTimeout(timer);
      try { socket.close(); } catch { /* closed already */ }
      resolve([...found.values()]);
    };
    const ask = () => { for (const address of to()) socket.send(`${TAG} ${what}`, port, address, () => undefined); };
    let again: NodeJS.Timeout | undefined;
    const timer = setTimeout(done, ms);
    socket.on("error", done);
    socket.on("message", (bytes, from) => {
      if (bytes.length > 1000 || !isNear(from.address) || found.size >= 16) return;
      try {
        const m = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
        if (m.tag !== TAG || !isId(m.desk) || !Number.isInteger(m.port) || (m.port as number) < 1 || (m.port as number) > 65_535) return;
        found.set(`${from.address}:${m.port as number}`, { address: from.address, port: m.port as number, desk: m.desk, name: cleanName(m.name) });
        if (what !== "pairing" && m.desk === what) done();
      } catch {
        // Not an answer.
      }
    });
    socket.bind(0, () => {
      if (over) return;
      try { socket.setBroadcast(true); } catch { done(); return; }
      ask();
      again = setInterval(ask, 400);
    });
  });
}
