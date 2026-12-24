import { describe, expect, it } from "vitest";
import { clipHash, clipParts, clipReader, type Clip } from "./clip";
import { keyOfCode, newCode, readCode, shownCode } from "./code";
import { readInput } from "./input";
import { isWayHome, swapped } from "./keys";
import { freePlace, neighbour } from "./layout";
import { isNear } from "./net";
import { cleanName, lineReader, MAX_CLIP, MAX_LINE, readMessage } from "./wire";

describe("the desk's squares", () => {
  it("puts a new computer to the right, then left, up, down, then further out", () => {
    const taken = [{ x: 0, y: 0 }];
    for (const at of [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 }, { x: 2, y: 0 }]) {
      expect(freePlace(taken)).toEqual(at);
      taken.push(at);
    }
  });
  it("finds who shares a side, never who is a square away", () => {
    const all = [{ at: { x: 1, y: 0 } }, { at: { x: 0, y: 2 } }];
    expect(neighbour({ x: 0, y: 0 }, "right", all)).toBe(all[0]);
    expect(neighbour({ x: 0, y: 0 }, "down", all)).toBeUndefined();
    expect(neighbour({ x: 0, y: 3 }, "up", all)).toBe(all[1]);
  });
});

describe("keys", () => {
  it("trades Ctrl and ⌘, left and right, and nothing else", () => {
    expect([0xe0, 0xe3, 0xe4, 0xe7, 0xe2, 0x04].map(swapped)).toEqual([0xe3, 0xe0, 0xe7, 0xe4, 0xe2, 0x04]);
  });
  it("comes home on Ctrl, Alt and Escape together", () => {
    expect(isWayHome(new Set([0xe4, 0xe2, 0x29]))).toBe(true);
    expect(isWayHome(new Set([0xe0, 0x29]))).toBe(false);
  });
});

describe("the pairing code", () => {
  it("is read however it was typed", () => {
    const code = newCode();
    expect(readCode(` ${shownCode(code).toLowerCase()} `)).toBe(code);
    expect(readCode("OIL00-00000")).toBe("0110000000");
    for (const bad of ["", "ABCDE", "ABCDE-FGHJKM", "ABCDE-FGHJ!", "UUUUU-UUUUU"]) expect(readCode(bad)).toBeUndefined();
  });
  it("gives the same 32 bytes for the same code only", async () => {
    const [a, b, c] = await Promise.all(["0123456789", "0123456789", "0123456788"].map(keyOfCode));
    expect(a).toHaveLength(32);
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
  });
});

describe("messages from another computer", () => {
  it("are taken only when every field is right", () => {
    expect(readMessage('{"t":"m","x":3,"y":-4,"extra":1}')).toEqual({ t: "m", x: 3, y: -4 });
    for (const bad of ["", "[]", "null", '{"t":"m","x":1.5,"y":0}', '{"t":"k","c":2,"s":1}', '{"t":"k","c":4,"s":3}', '{"t":"b","n":6,"d":true}',
      '{"t":"enter","side":"in","at":0}', '{"t":"hit","side":"left","at":2}', '{"t":"hello","v":2,"name":"a","os":"mac"}', '{"t":"clip","n":1,"kind":"file","part":0,"of":1,"data":""}',
      '{"t":"clip","n":1,"kind":"text","part":0,"of":9999,"data":""}', '{"t":"run"}']) expect(readMessage(bad)).toBeUndefined();
  });
  it("clean a name to one short line", () => {
    expect(cleanName("My\n\u202eMac\u0007  Pro")).toBe("MyMac Pro");
    expect(cleanName("x".repeat(200))).toHaveLength(60);
    expect(cleanName(4)).toBe("A computer");
  });
  it("come whole out of any pieces, and a line too long is refused", () => {
    const lines: string[] = [];
    const read = lineReader((l) => lines.push(l));
    expect(read(Buffer.from("on"))).toBe(true);
    expect(read(Buffer.from("e\ntwo\nthr"))).toBe(true);
    expect(read(Buffer.from("ee\n"))).toBe(true);
    expect(lines).toEqual(["one", "two", "three"]);
    expect(read(Buffer.alloc(MAX_LINE + 1, 65))).toBe(false);
  });
});

describe("the clipboard", () => {
  const big: Clip = { kind: "image", data: Buffer.alloc(200_000, 7) };
  it("is cut up and put together again", () => {
    const got: Clip[] = [];
    const read = clipReader((c) => got.push(c));
    const parts = clipParts(big, 1);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(readMessage(JSON.stringify(p))).toEqual(p);
    parts.forEach(read);
    expect(got).toHaveLength(1);
    expect(clipHash(got[0])).toBe(clipHash(big));
  });
  it("is dropped when a part is missing, and one too large is not sent", () => {
    const got: Clip[] = [];
    const read = clipReader((c) => got.push(c));
    clipParts(big, 1).filter((p) => p.part !== 1).forEach(read);
    expect(got).toEqual([]);
    expect(clipParts({ kind: "text", data: Buffer.alloc(MAX_CLIP + 1) }, 1)).toEqual([]);
  });
});

describe("what the input program says", () => {
  it("is read word by word", () => {
    expect(readInput("hit right 0.5000")).toEqual({ t: "hit", side: "right", at: 0.5 });
    expect(readInput("k 224 1")).toEqual({ t: "k", c: 224, s: 1 });
    expect(readInput("keep a-token.1")).toEqual({ t: "keep", token: "a-token.1" });
    for (const bad of ["", "hit in 0.5", "hit left", "m 1", "m a b", "b 0 1", "k 999 1", "keep", "what"]) expect(readInput(bad)).toBeUndefined();
  });
});

it("only private addresses are near", () => {
  for (const a of ["192.168.1.4", "10.1.2.3", "172.31.0.1", "::ffff:127.0.0.1", "100.100.1.1", "169.254.3.4"]) expect(isNear(a)).toBe(true);
  for (const a of ["8.8.8.8", "172.32.0.1", "example.com", "::1", "", undefined]) expect(isNear(a)).toBe(false);
});
