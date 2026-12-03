import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decodeControl, decodeData, encodeControl, encodeData, type Refusal, type ToRelay } from "./wire";

const FIXTURES = fileURLToPath(new URL("../../../../../relay/fixtures/", import.meta.url));
const REFUSALS: Refusal[] = ["no-session", "session-full", "address-limit", "access-key", "too-large", "too-fast", "version", "not-host"];

type Step = { from: "host" | "guest" | "relay"; to?: string; n?: number; text?: string; hex?: string; close?: true };
type Exchange = { name: string; relay?: Record<string, unknown>; steps: Step[] };

function exchanges(): Exchange[] {
  const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".json")).sort();
  expect(files.length).toBeGreaterThan(0);
  return files.map((f) => JSON.parse(readFileSync(join(FIXTURES, f), "utf8")) as Exchange);
}

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

const LIMITS = { maxMessageBytes: 65536, bytesPerSecond: 1048576 };
const VALID: Record<string, unknown>[] = [
  { t: "opened", you: 0, limits: LIMITS },
  { t: "joined", you: 1, limits: LIMITS },
  { t: "resumed", you: 0, limits: LIMITS },
  { t: "arrived", participant: 2 },
  { t: "left", participant: 2 },
  { t: "ended", reason: "dropped" },
  { t: "refused", code: "too-fast" },
  { t: "pong" },
];

describe("wire", () => {
  it("every control message in the fixtures decodes and encodes back to the same text", () => {
    const codes = new Set<string>();
    let count = 0;
    for (const x of exchanges()) {
      for (const step of x.steps) {
        if (step.text === undefined) continue;
        count++;
        if (step.from === "relay") {
          const m = decodeControl(step.text);
          expect(m, `${x.name}: ${step.text}`).toBeDefined();
          expect(JSON.stringify(m), x.name).toBe(step.text);
          if (m?.t === "refused") codes.add(m.code);
        } else {
          expect(encodeControl(JSON.parse(step.text) as ToRelay), x.name).toBe(step.text);
          expect(decodeControl(step.text), `${x.name}: ${step.text}`).toBeUndefined();
        }
      }
    }
    expect(count).toBeGreaterThan(0);
    expect([...codes].sort()).toEqual([...REFUSALS].sort());
  });

  it("every data frame in the fixtures decodes and encodes back to the same bytes", () => {
    let count = 0;
    for (const x of exchanges()) {
      for (const step of x.steps) {
        if (step.hex === undefined) continue;
        count++;
        expect(step.hex, x.name).toMatch(/^([0-9a-f]{2})+$/);
        const bytes = fromHex(step.hex);
        const d = decodeData(bytes);
        expect(d, `${x.name}: ${step.hex}`).toBeDefined();
        if (d) expect(encodeData(d.from, d.kind, d.sealed), x.name).toEqual(bytes);
      }
    }
    expect(count).toBeGreaterThan(0);
  });

  it("decodeControl gives undefined for an unknown t, a missing field and text that is not JSON", () => {
    for (const m of VALID) {
      expect(JSON.stringify(decodeControl(JSON.stringify(m)))).toBe(JSON.stringify(m));
      for (const key of Object.keys(m)) {
        const less = Object.fromEntries(Object.entries(m).filter(([k]) => k !== key));
        expect(decodeControl(JSON.stringify(less)), JSON.stringify(less)).toBeUndefined();
      }
      expect(decodeControl(JSON.stringify({ ...m, extra: 1 })), JSON.stringify(m)).toBeUndefined();
      if ("limits" in m) {
        expect(decodeControl(JSON.stringify({ ...m, limits: { maxMessageBytes: 65536 } }))).toBeUndefined();
        expect(decodeControl(JSON.stringify({ ...m, limits: { ...LIMITS, extra: 1 } }))).toBeUndefined();
        expect(decodeControl(JSON.stringify({ ...m, limits: { ...LIMITS, bytesPerSecond: 0 } }))).toBeUndefined();
        expect(decodeControl(JSON.stringify({ ...m, limits: { ...LIMITS, maxMessageBytes: 1.5 } }))).toBeUndefined();
      }
    }
    const bad = [
      { t: "hello" }, { t: "ping" }, { t: "leave" }, { t: 7 }, {},
      { t: "opened", you: 1, limits: LIMITS },
      { t: "joined", you: 0, limits: LIMITS },
      { t: "joined", you: 2 ** 32, limits: LIMITS },
      { t: "joined", you: 1.5, limits: LIMITS },
      { t: "joined", you: "1", limits: LIMITS },
      { t: "resumed", you: -1, limits: LIMITS },
      { t: "arrived", participant: 0 },
      { t: "left", participant: -3 },
      { t: "ended", reason: "bored" },
      { t: "refused", code: "nope" },
      { t: "refused", code: "toString" },
    ];
    for (const m of bad) expect(decodeControl(JSON.stringify(m)), JSON.stringify(m)).toBeUndefined();
    for (const text of ["", "{", "pong", "null", "[]", "[{\"t\":\"pong\"}]", "7", "\"pong\"", "true", "{\"t\":\"pong\"}x"]) {
      expect(decodeControl(text), text).toBeUndefined();
    }
    fc.assert(
      fc.property(fc.string(), (s) => {
        let json = true;
        try {
          JSON.parse(s);
        } catch {
          json = false;
        }
        fc.pre(!json);
        expect(decodeControl(s)).toBeUndefined();
      }),
    );
  });

  it("decodeControl gives undefined for text that is not in canonical form", () => {
    const opened = '{"t":"opened","you":0,"limits":{"maxMessageBytes":65536,"bytesPerSecond":1048576}}';
    expect(decodeControl(opened)).toBeDefined();
    for (const text of [
      '{"t":"pong","t":"pong"}',
      '{"t":"refused","code":"too-fast","code":"too-fast"}',
      '{"t": "pong"}',
      ' {"t":"pong"}',
      '{"t":"pong"}\n',
      '{"t":"opened","you":0,"limits":{"maxMessageBytes":65536, "bytesPerSecond":1048576}}',
      '{"you":0,"t":"opened","limits":{"maxMessageBytes":65536,"bytesPerSecond":1048576}}',
      '{"t":"opened","you":0,"limits":{"bytesPerSecond":1048576,"maxMessageBytes":65536}}',
      '{"participant":2,"t":"arrived"}',
      '{"t":"opened","you":0,"limits":{"maxMessageBytes":65536.0,"bytesPerSecond":1048576}}',
      '{"t":"arrived","participant":1.0}',
      '{"t":"arrived","participant":1e0}',
      '{"t":"opened","you":0,"limits":{"maxMessageBytes":6.5536e4,"bytesPerSecond":1048576}}',
      '{"t":"opened","you":-0,"limits":{"maxMessageBytes":65536,"bytesPerSecond":1048576}}',
      '{"t":"resumed","you":-0,"limits":{"maxMessageBytes":65536,"bytesPerSecond":1048576}}',
      '{"t":"p\\u006fng"}',
      '{"\\u0074":"pong"}',
    ]) {
      expect(decodeControl(text), text).toBeUndefined();
    }
  });

  it("decodeData gives undefined for a frame shorter than its header and for an unknown kind", () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 4 }), (frame) => {
      expect(decodeData(frame)).toBeUndefined();
    }));
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 255 }).filter((k) => k !== 1 && k !== 2),
        fc.uint8Array({ minLength: 4 }),
        (kind, rest) => {
          expect(decodeData(Uint8Array.from([kind, ...rest]))).toBeUndefined();
        },
      ),
    );
  });

  it("decodeControl and decodeData never throw, for any input", () => {
    fc.assert(fc.property(fc.string({ unit: "binary" }), (s) => void decodeControl(s)));
    fc.assert(fc.property(fc.jsonValue(), (v) => void decodeControl(JSON.stringify(v))));
    fc.assert(
      fc.property(
        fc.constantFrom(...VALID.map((m) => m.t as string)),
        fc.dictionary(fc.string(), fc.jsonValue()),
        (t, rest) => void decodeControl(JSON.stringify({ ...rest, t })),
      ),
    );
    for (const text of ['{"__proto__":{"t":"pong"}}', '{"t":"pong","__proto__":null}', '{"t":"pong","constructor":1}', "[".repeat(100000) + "]".repeat(100000)]) {
      expect(() => decodeControl(text)).not.toThrow();
    }
    fc.assert(fc.property(fc.uint8Array(), (frame) => void decodeData(frame)));
  });
});
