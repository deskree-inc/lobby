// Sealing a session's messages: one sender's messages of one kind to one receiver form a stream, sealed with AES-256-GCM
// under a key derived by HKDF-SHA-256 from the session key and a salt the sealer picks. A sealed message is the salt (16
// bytes), a big-endian counter (8 bytes), then the ciphertext and its 16-byte tag; the session id, both participant
// numbers and the receiver's fresh bytes are the additional data. Only the engine's own Web Crypto, no package. open never throws: anything that does
// not open gives undefined, and a counter it has already accepted gives "repeat".

import type { Kind, Participant, SessionId } from "./wire";

export type SessionKey = { readonly bytes: Uint8Array };       // 32 random bytes; never serialised by this file
export interface Sealer { seal(plain: Uint8Array): Promise<Uint8Array> }
export interface Opener { open(sealed: Uint8Array): Promise<{ counter: number; plain: Uint8Array } | "repeat" | undefined> }
export interface Stream { session: SessionId; kind: Kind; from: Participant; to: Participant; fresh: Uint8Array }   // who seals, for whom, and the receiver's 16 fresh bytes
export const SEAL_OVERHEAD = 40;                               // bytes added to each message

const KEY_BYTES = 32;
const SALT_BYTES = 16;
const FRESH_BYTES = 16;
const HEADER_BYTES = 24;                                       // the salt, then the counter
const MAX_PARTICIPANT = 0xffffffff;
const SESSION_ID = /^[0-9a-f]{32}$/;
const encoder = new TextEncoder();

export function newSessionKey(): SessionKey {
  return { bytes: crypto.getRandomValues(new Uint8Array(KEY_BYTES)) };
}

// The session id, then the sender's and the receiver's numbers, four bytes each, big-endian, then the 16 bytes the
// receiver made fresh for this pairing, so a whole stream sealed for an earlier opener does not open on a later one.
function additionalData(stream: Stream): Uint8Array<ArrayBuffer> {
  if (typeof stream.session !== "string" || !SESSION_ID.test(stream.session)) throw new RangeError("session id must be 32 hex characters");
  for (const p of [stream.from, stream.to]) {
    if (!Number.isInteger(p) || p < 0 || p > MAX_PARTICIPANT) throw new RangeError("participant out of range");
  }
  if (!(stream.fresh instanceof Uint8Array) || stream.fresh.length !== FRESH_BYTES) throw new RangeError("fresh bytes must be 16 bytes");
  const id = encoder.encode(stream.session);
  const ad = new Uint8Array(id.length + 8 + FRESH_BYTES);
  ad.set(id);
  const view = new DataView(ad.buffer);
  view.setUint32(id.length, stream.from);
  view.setUint32(id.length + 4, stream.to);
  ad.set(stream.fresh, id.length + 8);
  return ad;
}

// Fails closed: a key of any other length is refused rather than stretched by HKDF.
function checkKey(key: SessionKey): void {
  if (!(key?.bytes instanceof Uint8Array) || key.bytes.length !== KEY_BYTES) throw new RangeError("session key must be 32 bytes");
}

const baseKey = (key: SessionKey) =>
  crypto.subtle.importKey("raw", key.bytes as Uint8Array<ArrayBuffer>, "HKDF", false, ["deriveKey"]);

const streamKey = (base: CryptoKey, salt: Uint8Array<ArrayBuffer>, kind: Kind) =>
  crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: encoder.encode(`lobby-session-v1${kind}`) }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

// The nonce is 4 zero bytes, then the message's 8 counter bytes.
function nonce(counter: Uint8Array): Uint8Array<ArrayBuffer> {
  const iv = new Uint8Array(12);
  iv.set(counter, 4);
  return iv;
}

export async function sealer(key: SessionKey, stream: Stream): Promise<Sealer> {
  checkKey(key);
  const additional = additionalData(stream);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const aes = await streamKey(await baseKey(key), salt, stream.kind);
  let next = 0;
  return {
    // The counter is taken before the first await, so concurrent calls never share one.
    async seal(plain) {
      if (next > Number.MAX_SAFE_INTEGER) throw new RangeError("counter out of range");
      const counter = next++;
      const header = new Uint8Array(HEADER_BYTES);
      header.set(salt);
      new DataView(header.buffer).setBigUint64(SALT_BYTES, BigInt(counter));
      const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce(header.subarray(SALT_BYTES)), additionalData: additional,
        tagLength: 128 }, aes, plain as Uint8Array<ArrayBuffer>);
      const sealed = new Uint8Array(HEADER_BYTES + body.byteLength);
      sealed.set(header);
      sealed.set(new Uint8Array(body), HEADER_BYTES);
      return sealed;
    },
  };
}

export function opener(key: SessionKey, stream: Stream): Opener {
  checkKey(key);
  const additional = additionalData(stream);
  const base = baseKey(key);
  base.catch(() => undefined);                                 // a failed import is seen, as undefined, by open
  let followed: { salt: Uint8Array; aes: CryptoKey } | undefined;   // set by the first message accepted
  let next = 0;                                                // reliable: the counter expected; fast: one above the highest accepted
  let last: Promise<unknown> = Promise.resolve();

  const sameSalt = (a: Uint8Array, b: Uint8Array) => a.every((x, i) => x === b[i]);

  async function openOne(sealed: Uint8Array): Promise<{ counter: number; plain: Uint8Array } | "repeat" | undefined> {
    try {
      if (sealed.length < SEAL_OVERHEAD) return undefined;
      const salt = sealed.slice(0, SALT_BYTES);
      const counterBytes = sealed.slice(SALT_BYTES, HEADER_BYTES);
      const big = new DataView(counterBytes.buffer).getBigUint64(0);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
      const counter = Number(big);
      if (followed && !sameSalt(salt, followed.salt)) return undefined;
      const aes = followed?.aes ?? await streamKey(await base, salt, stream.kind);
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce(counterBytes), additionalData: additional,
        tagLength: 128 }, aes, sealed.slice(HEADER_BYTES)));
      // It opened, so the counter is judged now, with no await between checking it and recording it.
      if (stream.kind === "reliable") {
        if (counter < next) return "repeat";
        if (counter > next) return undefined;
      } else if (followed && counter < next) {
        return "repeat";
      }
      next = counter + 1;
      followed ??= { salt, aes };
      return { counter, plain };
    } catch {
      return undefined;
    }
  }

  return {
    // Each call waits for the one before it, so messages are judged in the order they were handed over.
    // A copy of its own, taken at the call: a Buffer's slice is a view into a shared pool, never a copy.
    open(sealed) {
      let bytes: Uint8Array | undefined;
      try {
        bytes = new Uint8Array(sealed);
      } catch {
        bytes = undefined;
      }
      const result = last.then(() => (bytes ? openOne(bytes) : undefined));
      last = result;
      return result;
    },
  };
}
