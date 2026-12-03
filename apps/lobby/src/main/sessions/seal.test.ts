import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { newSessionKey, opener, SEAL_OVERHEAD, sealer, type Stream } from "./seal";

const SESSION = "0123456789abcdef0123456789abcdef";
const OTHER_SESSION = "fedcba9876543210fedcba9876543210";
const FRESH = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
const stream = (over: Partial<Stream> = {}): Stream => ({ session: SESSION, kind: "reliable", from: 0, to: 1, fresh: FRESH, ...over });
const bytes = (...b: number[]) => Uint8Array.from(b);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

describe("seal", () => {
  it("a sealed message opens only with the invitation's key", async () => {
    const key = newSessionKey();
    expect(key.bytes.length).toBe(32);
    const plain = bytes(1, 2, 3, 4, 5);
    const sealed = await (await sealer(key, stream())).seal(plain);

    expect(await opener(newSessionKey(), stream()).open(sealed)).toBeUndefined();
    expect(await opener(key, stream()).open(sealed)).toEqual({ counter: 0, plain });

    // The layout read directly: salt, big-endian counter, then AES-256-GCM under the HKDF key.
    const base = await crypto.subtle.importKey("raw", key.bytes as Uint8Array<ArrayBuffer>, "HKDF", false, ["deriveKey"]);
    const info = new TextEncoder().encode("lobby-session-v1reliable");
    const aes = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: sealed.slice(0, 16), info }, base,
      { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const iv = new Uint8Array(12);
    iv.set(sealed.slice(16, 24), 4);
    const id = new TextEncoder().encode(SESSION);
    const additionalData = new Uint8Array(id.length + 8 + 16);
    additionalData.set(id);
    new DataView(additionalData.buffer).setUint32(id.length, 0);
    new DataView(additionalData.buffer).setUint32(id.length + 4, 1);
    additionalData.set(FRESH, id.length + 8);
    const direct = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData, tagLength: 128 }, aes, sealed.slice(24));
    expect(new Uint8Array(direct)).toEqual(plain);
  });

  it("a message sealed as reliable does not open as fast", async () => {
    const key = newSessionKey();
    const reliable = await (await sealer(key, stream({ kind: "reliable" }))).seal(bytes(1));
    const fast = await (await sealer(key, stream({ kind: "fast" }))).seal(bytes(2));
    expect(await opener(key, stream({ kind: "fast" })).open(reliable)).toBeUndefined();
    expect(await opener(key, stream({ kind: "reliable" })).open(fast)).toBeUndefined();
  });

  it("a message for another session does not open", async () => {
    const key = newSessionKey();
    const sealed = await (await sealer(key, stream({ session: OTHER_SESSION }))).seal(bytes(1));
    expect(await opener(key, stream()).open(sealed)).toBeUndefined();
  });

  it("one changed byte anywhere gives undefined", async () => {
    const key = newSessionKey();
    const plain = bytes(9, 8, 7, 6, 5);
    const sealed = await (await sealer(key, stream())).seal(plain);
    const flipped = Array.from(sealed, (_, i) => {
      const copy = sealed.slice();
      copy[i] ^= 0x01;
      return copy;
    });
    const o = opener(key, stream());
    for (const copy of flipped) expect(await o.open(copy)).toBeUndefined();
    expect(await o.open(sealed)).toEqual({ counter: 0, plain });
    for (const copy of flipped) expect(await o.open(copy)).toBeUndefined();
  });

  it("a replayed message is refused", async () => {
    const key = newSessionKey();
    for (const kind of ["reliable", "fast"] as const) {
      const sealed = await (await sealer(key, stream({ kind }))).seal(bytes(4, 2));
      const o = opener(key, stream({ kind }));
      expect(await o.open(sealed)).toEqual({ counter: 0, plain: bytes(4, 2) });
      expect(await o.open(sealed)).toBe("repeat");
    }

    const sealed = await (await sealer(key, stream())).seal(bytes(7));
    const o = opener(key, stream());
    const both = await Promise.all([o.open(sealed), o.open(sealed)]);
    expect(both.filter((r) => typeof r === "object")).toEqual([{ counter: 0, plain: bytes(7) }]);
    expect(both.filter((r) => r === "repeat")).toHaveLength(1);
  });

  it("a reliable message that skips a counter gives undefined, and a fast one is accepted", async () => {
    const key = newSessionKey();
    const r = await sealer(key, stream({ kind: "reliable" }));
    const r0 = await r.seal(bytes(0));
    const r1 = await r.seal(bytes(1));
    const ro = opener(key, stream({ kind: "reliable" }));
    expect(await ro.open(r1)).toBeUndefined();
    expect(await ro.open(r0)).toEqual({ counter: 0, plain: bytes(0) });
    expect(await ro.open(r1)).toEqual({ counter: 1, plain: bytes(1) });
    // Bytes handed over as a view into a larger buffer, as a socket's frame is, read the same.
    const view = (m: Uint8Array) => Buffer.concat([Buffer.alloc(5), m]).subarray(5);
    const vo = opener(key, stream({ kind: "reliable" }));
    expect(await vo.open(view(r0))).toEqual({ counter: 0, plain: bytes(0) });
    expect(await vo.open(view(r1))).toEqual({ counter: 1, plain: bytes(1) });

    const f = await sealer(key, stream({ kind: "fast" }));
    const [f0, f1, f2] = [await f.seal(bytes(0)), await f.seal(bytes(1)), await f.seal(bytes(2))];
    const fo = opener(key, stream({ kind: "fast" }));
    expect(await fo.open(f0)).toEqual({ counter: 0, plain: bytes(0) });
    expect(await fo.open(f2)).toEqual({ counter: 2, plain: bytes(2) });
    expect(await fo.open(f1)).toBe("repeat");
  });

  it("dropping fast messages between two reliable ones breaks neither stream", async () => {
    const key = newSessionKey();
    const r = await sealer(key, stream({ kind: "reliable" }));
    const f = await sealer(key, stream({ kind: "fast" }));
    const r0 = await r.seal(bytes(10));
    const f0 = await f.seal(bytes(20));
    await f.seal(bytes(21));
    await f.seal(bytes(22));
    const f3 = await f.seal(bytes(23));
    const r1 = await r.seal(bytes(11));

    const ro = opener(key, stream({ kind: "reliable" }));
    const fo = opener(key, stream({ kind: "fast" }));
    expect(await ro.open(r0)).toEqual({ counter: 0, plain: bytes(10) });
    expect(await fo.open(f0)).toEqual({ counter: 0, plain: bytes(20) });
    expect(await fo.open(f3)).toEqual({ counter: 3, plain: bytes(23) });
    expect(await ro.open(r1)).toEqual({ counter: 1, plain: bytes(11) });
  });

  it("a message sealed for one receiver's stream is not accepted on another's", async () => {
    const key = newSessionKey();
    const sealed = await (await sealer(key, stream({ from: 0, to: 1 }))).seal(bytes(1));
    expect(await opener(key, stream({ from: 0, to: 2 })).open(sealed)).toBeUndefined();

    const o = opener(key, stream({ from: 0, to: 1 }));
    expect(await o.open(sealed)).toEqual({ counter: 0, plain: bytes(1) });
    // It follows the first salt it accepted: a second sealer of the very same stream is not.
    const second = await (await sealer(key, stream({ from: 0, to: 1 }))).seal(bytes(2));
    expect(await o.open(second)).toBeUndefined();
  });

  it("a stream from one participant does not open as another participant's", async () => {
    const key = newSessionKey();
    const sealed = await (await sealer(key, stream({ from: 1, to: 0 }))).seal(bytes(1));
    expect(await opener(key, stream({ from: 2, to: 0 })).open(sealed)).toBeUndefined();
    expect(await opener(key, stream({ from: 1, to: 0 })).open(sealed)).toEqual({ counter: 0, plain: bytes(1) });
  });

  it("a stream sent back to its own sender does not open", async () => {
    const key = newSessionKey();
    const sealed = await (await sealer(key, stream({ from: 0, to: 1 }))).seal(bytes(1));
    expect(await opener(key, stream({ from: 1, to: 0 })).open(sealed)).toBeUndefined();
  });

  it("a whole stream replayed to a new opener for the same two participants does not open", async () => {
    const key = newSessionKey();
    const freshA = crypto.getRandomValues(new Uint8Array(16));
    const freshB = crypto.getRandomValues(new Uint8Array(16));
    const s = await sealer(key, stream({ fresh: freshA }));
    const messages = [await s.seal(bytes(0)), await s.seal(bytes(1)), await s.seal(bytes(2))];

    const later = opener(key, stream({ fresh: freshB }));
    for (const m of messages) expect(await later.open(m)).toBeUndefined();

    const first = opener(key, stream({ fresh: freshA }));
    for (const [n, m] of messages.entries()) expect(await first.open(m)).toEqual({ counter: n, plain: bytes(n) });
    for (const m of messages) expect(await first.open(m)).toBe("repeat");

    // Fresh bytes that are not exactly 16 are refused, as a participant number that does not fit is.
    await expect(sealer(key, stream({ fresh: new Uint8Array(15) }))).rejects.toThrow(RangeError);
    expect(() => opener(key, stream({ fresh: new Uint8Array(17) }))).toThrow(RangeError);
  });

  it("a session key that is not 32 bytes and a session id that is not 32 hex characters are refused", async () => {
    for (const bad of [new Uint8Array(0), new Uint8Array(31)]) {
      await expect(sealer({ bytes: bad }, stream())).rejects.toThrow(RangeError);
      expect(() => opener({ bytes: bad }, stream())).toThrow(RangeError);
    }
    const key = newSessionKey();
    for (const session of [`${SESSION.slice(0, 31)}\ud800`, SESSION.slice(0, 31), SESSION.toUpperCase()]) {
      await expect(sealer(key, stream({ session }))).rejects.toThrow(RangeError);
      expect(() => opener(key, stream({ session }))).toThrow(RangeError);
    }
  });

  it("two senders given the same number by the relay never share a nonce", async () => {
    const key = newSessionKey();
    const [a, b] = await Promise.all([sealer(key, stream()), sealer(key, stream())]);
    const plain = bytes(1, 2, 3);
    const [fromA, fromB] = await Promise.all([a, b].map((s) => Promise.all(Array.from({ length: 1000 }, () => s.seal(plain)))));
    const pairs = new Set([...fromA, ...fromB].map((m) => hex(m.slice(0, 24))));
    expect(pairs.size).toBe(2000);
    for (const messages of [fromA, fromB]) {
      messages.forEach((m, n) => expect(new DataView(m.buffer, m.byteOffset + 16, 8).getBigUint64(0)).toBe(BigInt(n)));
    }
  });

  it("seal then open gives the bytes back, for any bytes", async () => {
    const key = newSessionKey();
    await fc.assert(fc.asyncProperty(fc.uint8Array(), async (plain) => {
      const sealed = await (await sealer(key, stream())).seal(plain);
      expect(await opener(key, stream()).open(sealed)).toEqual({ counter: 0, plain });
    }), { examples: [[new Uint8Array(0)]] });
  });

  it("seal adds exactly SEAL_OVERHEAD bytes", async () => {
    expect(SEAL_OVERHEAD).toBe(40);
    const s = await sealer(newSessionKey(), stream());
    for (const n of [0, 1, 15, 16, 17, 1000]) expect((await s.seal(new Uint8Array(n))).length).toBe(n + SEAL_OVERHEAD);
  });
});
