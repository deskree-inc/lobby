import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ManifestError } from "./manifest";
import { MAX_SCHEMA_DEPTH, parseSchema, validateInput, type JsonSchema } from "./schema";

// Every node type of the subset, with every keyword it may hold.
const every = {
  type: "object",
  description: "A note.",
  properties: {
    text: { type: "string", maxLength: 10, description: "The text." },
    kind: { type: "string", enum: ["plain", "list"] },
    size: { type: "number", minimum: -1.5, maximum: 2.5 },
    count: { type: "integer", minimum: 0, maximum: 3 },
    done: { type: "boolean" },
    tags: { type: "array", items: { type: "string", maxLength: 3 }, maxItems: 2 },
    meta: { type: "object", properties: { at: { type: "integer" } }, required: ["at"], additionalProperties: false },
    constructor: { type: "string" },
  },
  required: ["text"],
  additionalProperties: false,
} as const;

const object = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: "object", properties, ...extra });

describe("schema", () => {
  it("the subset is read", () => {
    const schema = parseSchema(structuredClone(every));
    expect(schema).toEqual(every);
    expect(Object.hasOwn(schema.properties, "constructor")).toBe(true);
    expect(parseSchema({ type: "object", properties: {} })).toEqual({ type: "object", properties: {} });
    const loose = parseSchema(object({ list: { type: "array", items: object({}) } }));
    expect(loose).toEqual(object({ list: { type: "array", items: object({}) } }));
  });

  it("a schema using $ref, oneOf, pattern or format is refused", () => {
    const refused: unknown[] = [
      object({ a: { $ref: "#/x" } }),
      object({ a: { oneOf: [{ type: "string" }] } }),
      object({ a: { type: "string", pattern: "^a$" } }),
      object({ a: { type: "string", format: "email" } }),
      object({}, { $ref: "#/x" }),
      // Every keyword outside the subset is refused, not only those four.
      object({ a: { type: "string", default: "x" } }),
      object({ a: { anyOf: [{ type: "string" }] } }),
      object({ a: { type: "string" } }, { allOf: [] }),
      object({}, { title: "T" }),
      object({}, { $schema: "x" }),
      object({ a: { type: "number", exclusiveMinimum: 0 } }),
      object({ a: { type: "string", minLength: 1 } }),
      object({ a: { type: "string", minimum: 1 } }),
      object({ a: { type: "number", maxLength: 1 } }),
      object({ a: { type: "boolean", enum: ["true"] } }),
      object({ a: { type: "array", items: { type: "string" }, minItems: 1 } }),
      JSON.parse('{"type":"object","properties":{},"__proto__":{}}'),
      // A wrong type, a top level that is not an object, missing properties or items.
      { type: "string" },
      { type: "array", items: { type: "string" } },
      object({ a: { type: "null" } }),
      object({ a: { type: ["string", "null"] } }),
      object({ a: {} }),
      object({ a: "string" }),
      { type: "object" },
      object({ a: { type: "object" } }),
      object({ a: { type: "array" } }),
      object({ a: { type: "array", items: [{ type: "string" }] } }),
      { type: "object", properties: [] },
      // additionalProperties, required, enum, the limits and description.
      object({}, { additionalProperties: true }),
      object({}, { additionalProperties: {} }),
      object({ a: { type: "string" } }, { required: "a" }),
      object({ a: { type: "string" } }, { required: [1] }),
      object({ a: { type: "string" } }, { required: ["b"] }),
      object({ a: { type: "string" } }, { required: ["toString"] }),
      object({ a: { type: "string", enum: [] } }),
      object({ a: { type: "string", enum: ["x", 1] } }),
      object({ a: { type: "string", enum: "x" } }),
      object({ a: { type: "string", maxLength: -1 } }),
      object({ a: { type: "string", maxLength: 1.5 } }),
      object({ a: { type: "string", maxLength: "3" } }),
      object({ a: { type: "array", items: { type: "string" }, maxItems: -1 } }),
      object({ a: { type: "number", minimum: Number.NaN } }),
      object({ a: { type: "number", maximum: Number.POSITIVE_INFINITY } }),
      object({ a: { type: "integer", minimum: "0" } }),
      object({ a: { type: "boolean", description: 1 } }),
      object({}, { description: null }),
      // A property named __proto__ is refused.
      JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}'),
      // Not an object at all.
      null, [], "object", 3, undefined, [object({})],
    ];
    for (const json of refused) {
      expect(() => parseSchema(json), JSON.stringify(json)).toThrow(ManifestError);
    }
  });

  it("validateInput refuses a missing required field, a wrong type, a string over maxLength, a number outside its range, an unknown field when additionalProperties is false, and an input that is not an object", () => {
    const schema = parseSchema(structuredClone(every));
    expect(validateInput(schema, { text: "hello" })).toEqual({ ok: true });
    expect(validateInput(schema, {
      text: "0123456789", kind: "list", size: 2.5, count: 3, done: false, tags: ["a", "abc"], meta: { at: 1 }, constructor: "x",
    })).toEqual({ ok: true });

    const refused: [unknown, string][] = [
      [{}, "text"],
      [{ kind: "plain" }, "text"],
      [JSON.parse('{"__proto__":{"text":"x"}}'), "text"],
      [{ text: 7 }, "text"],
      [{ text: "01234567890" }, "text"],
      [{ text: "a", kind: "other" }, "kind"],
      [{ text: "a", size: -2 }, "size"],
      [{ text: "a", size: 3 }, "size"],
      [{ text: "a", size: "1" }, "size"],
      [{ text: "a", count: 1.5 }, "count"],
      [{ text: "a", count: 4 }, "count"],
      [{ text: "a", count: -1 }, "count"],
      [{ text: "a", done: "true" }, "done"],
      [{ text: "a", tags: "a" }, "tags"],
      [{ text: "a", tags: ["a", "b", "c"] }, "tags"],
      [{ text: "a", tags: ["abcd"] }, "tags"],
      [{ text: "a", tags: [1] }, "tags"],
      [{ text: "a", meta: {} }, "meta"],
      [{ text: "a", meta: { at: 1, other: 2 } }, "meta"],
      [{ text: "a", meta: [] }, "meta"],
      [{ text: "a", constructor: 1 }, "constructor"],
    ];
    for (const [input, field] of refused) {
      const result = validateInput(schema, input);
      expect(result.ok, JSON.stringify(input)).toBe(false);
      expect((result as { reason: string }).reason, JSON.stringify(input)).toContain(field);
    }

    // An unknown field when additionalProperties is false, inherited names included; the reason never repeats it.
    for (const key of ["other", "toString", "hasOwnProperty", "valueOf", "__proto__"]) {
      const input = JSON.parse(`{"text":"a",${JSON.stringify(key)}:"secret-value"}`);
      const result = validateInput(schema, input);
      expect(result.ok, key).toBe(false);
      expect((result as { reason: string }).reason, key).not.toContain("secret-value");
      expect((result as { reason: string }).reason, key).not.toContain(key);
    }
    // A required field is looked up on the input's own properties, so an inherited constructor does not count.
    const ctor = parseSchema(object({ constructor: { type: "string" } }, { required: ["constructor"] }));
    expect(validateInput(ctor, {})).toEqual({ ok: false, reason: expect.stringContaining("constructor") });
    expect(validateInput(ctor, { constructor: "x" })).toEqual({ ok: true });
    const open = parseSchema(object({ a: { type: "string" } }));
    expect(validateInput(open, { toString: 1, constructor: [], b: 2 })).toEqual({ ok: true });

    // An input that is not an object.
    for (const input of [null, [], [{ text: "a" }], "text", 3, true, undefined, new Date(0)]) {
      expect(validateInput(schema, input).ok, String(input)).toBe(false);
    }

    // The reason never repeats the input's value.
    const result = validateInput(schema, { text: "a-very-long-secret" });
    expect((result as { reason: string }).reason).not.toContain("secret");
  });

  it("validateInput never throws, for any JSON value", () => {
    const schemas: JsonSchema[] = [
      parseSchema(structuredClone(every)),
      parseSchema(object({ a: { type: "array", items: { type: "array", items: object({ b: { type: "number" } }, { required: ["b"] }) } } })),
      parseSchema(object({})),
    ];
    const input = fc.oneof(
      fc.jsonValue(),
      fc.dictionary(fc.constantFrom("text", "kind", "size", "count", "done", "tags", "meta", "a", "b", "constructor", "toString", "__proto__"), fc.jsonValue()),
    );
    fc.assert(fc.property(fc.constantFrom(...schemas), input, (schema, value) => {
      const result = validateInput(schema, value);
      expect(typeof result.ok).toBe("boolean");
    }), { numRuns: 2000 });
  });

  it("a schema nested deeper than the stack allows is refused with ManifestError, not a RangeError", () => {
    const schema = object({ a: nested(20_000) });
    expect(() => parseSchema(schema)).toThrow(ManifestError);
  });

  it("a schema 32 levels deep is accepted", () => {
    // The top object, 30 arrays and the string leaf: 32 schema objects on the longest path.
    expect(MAX_SCHEMA_DEPTH).toBe(32);
    expect(parseSchema(object({ a: nested(30) }))).toEqual(object({ a: nested(30) }));
    expect(parseSchema(object({ a: object({ b: nested(29) }) }))).toEqual(object({ a: object({ b: nested(29) }) }));
  });

  it("a schema 33 levels deep is refused with the limit named", () => {
    for (const schema of [object({ a: nested(31) }), object({ a: object({ b: nested(30) }) })]) {
      expect(() => parseSchema(schema)).toThrow(ManifestError);
      expect(() => parseSchema(schema)).toThrow(/32/);
    }
  });

  // An astral character is two UTF-16 units and one code point, so each limit is checked with both kinds.
  it("a property name of 64 characters is read and one of 65 is refused", () => {
    const places = (name: string) => [
      object({ [name]: { type: "string" } }),
      object({ outer: object({ [name]: { type: "string" } }) }),
      object({ list: { type: "array", items: object({ [name]: { type: "string" } }) } }),
    ];
    for (const char of ["a", "\u{1F4D3}"]) {
      for (const schema of places(char.repeat(64))) expect(parseSchema(schema), char).toEqual(schema);
      for (const schema of places(char.repeat(65))) {
        expect(() => parseSchema(schema), char).toThrow(ManifestError);
        expect(() => parseSchema(schema), char).toThrow(/64/);
      }
    }
  });

  it("an enum value of 64 characters is read and one of 65 is refused", () => {
    const places = (value: string) => [
      object({ kind: { type: "string", enum: [value] } }),
      object({ kind: { type: "string", enum: ["plain", "list", value] } }),
      object({ outer: object({ list: { type: "array", items: { type: "string", enum: ["plain", value] } } }) }),
    ];
    for (const char of ["a", "\u{1F4D3}"]) {
      for (const schema of places(char.repeat(64))) expect(parseSchema(schema), char).toEqual(schema);
      for (const schema of places(char.repeat(65))) {
        expect(() => parseSchema(schema), char).toThrow(ManifestError);
        expect(() => parseSchema(schema), char).toThrow(/64/);
      }
    }
  });

  it("a description of 500 characters at any depth is read and one of 501 is refused", () => {
    const places = (description: string) => [
      object({}, { description }),
      object({ text: { type: "string", description } }),
      object({ list: { type: "array", items: { type: "string" }, description } }),
      object({ list: { type: "array", items: { type: "string", description } } }),
      object({ outer: object({ done: { type: "boolean", description } }) }),
      object({ outer: object({ size: { type: "number", description }, count: { type: "integer", description } }) }),
      object({ outer: object({}, { description }) }),
    ];
    for (const char of ["a", "\u{1F4D3}"]) {
      for (const schema of places(char.repeat(500))) expect(parseSchema(schema), char).toEqual(schema);
      for (const schema of places(char.repeat(501))) {
        expect(() => parseSchema(schema), char).toThrow(ManifestError);
        expect(() => parseSchema(schema), char).toThrow(/500/);
      }
    }
  });

  it("the refusal names the limit and holds none of the schema's text", () => {
    const secret = (n: number) => "secret".repeat(Math.ceil(n / 6)).slice(0, n);
    const sibling = { siblingField: { type: "string", description: "Sibling words." } };
    const cases: [unknown, string][] = [
      [object({ ...sibling, [secret(65)]: { type: "string" } }), "64"],
      [object({ ...sibling, kindField: { type: "string", enum: ["plainValue", secret(65)] } }), "64"],
      [object({ ...sibling, textField: { type: "string", description: secret(501) } }), "500"],
    ];
    for (const [schema, limit] of cases) {
      try {
        parseSchema(schema);
        expect.unreachable(limit);
      } catch (error) {
        expect(error, limit).toBeInstanceOf(ManifestError);
        const message = (error as Error).message;
        expect(message, limit).toContain(limit);
        for (const text of ["secret", "siblingField", "Sibling words", "kindField", "plainValue", "textField"]) {
          expect(message, limit).not.toContain(text);
        }
      }
    }
  });

  it("an input nested deeper than 32 levels is refused", () => {
    // Under a field the schema does not list, so no type mismatch can be what refuses it.
    const schema = parseSchema(object({}));
    expect(validateInput(schema, deepInput(32))).toEqual({ ok: true });
    const result = validateInput(schema, deepInput(33));
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toContain("32");
    expect((result as { reason: string }).reason).not.toContain("secret");
    expect((result as { reason: string }).reason).not.toContain("hidden");
    // Far deeper than the stack allows is refused the same way.
    expect(validateInput(schema, deepInput(100_000))).toEqual(result);
    // A fault that is not the stack running out is thrown, never reported as nesting.
    const faulty = { get hidden(): unknown { throw new Error("boom"); } };
    expect(() => validateInput(schema, faulty)).toThrow("boom");
  });

  it("an input that repeats one object at every level is refused quickly", () => {
    // 30 levels, each holding the level below under two fields: 2^30 paths through a few dozen objects.
    let shared: unknown = { hidden: "x" };
    for (let i = 0; i < 30; i++) shared = { left: shared, right: shared };
    const schema = parseSchema(object({}));
    const start = performance.now();
    expect(validateInput(schema, { hidden: shared })).toEqual({ ok: false, reason: "The input is too large." });
    expect(performance.now() - start).toBeLessThan(1000);
    // A cycle is an object met a second time too.
    const loop: Record<string, unknown> = { hidden: "x" };
    loop.self = loop;
    expect(validateInput(schema, { hidden: loop })).toEqual({ ok: false, reason: "The input is too large." });
  });

  it("a list of 10,000 numbers is accepted", () => {
    const list = parseSchema(object({ list: { type: "array", items: { type: "number" } } }));
    expect(validateInput(list, { list: Array.from({ length: 10_000 }, (_, i) => i) })).toEqual({ ok: true });
    expect(validateInput(parseSchema(object({})), { hidden: new Array(100_000).fill(0) })).toEqual({ ok: true });
    // A list with a huge length and no items is walked by its items, not its length, and refused at its first hole.
    const sparse: unknown[] = [];
    sparse.length = 4_000_000_000;
    const start = performance.now();
    expect(validateInput(list, { list: sparse }).ok).toBe(false);
    expect(validateInput(parseSchema(object({})), { hidden: sparse })).toEqual({ ok: true });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("an input that uses the same object twice is refused", () => {
    const schema = parseSchema(object({ a: object({ n: { type: "number" } }), b: { type: "array", items: object({ n: { type: "number" } }) } }));
    const leaf = { n: 1 };
    // Each place a copy of its own passes; the same object in two places, listed or not, does not.
    expect(validateInput(schema, { a: { n: 1 }, b: [{ n: 1 }, { n: 1 }] })).toEqual({ ok: true });
    for (const input of [{ a: leaf, b: [leaf] }, { b: [leaf, leaf] }, { a: leaf, hidden: leaf }, { hidden: [leaf, { deeper: leaf }] }]) {
      expect(validateInput(schema, input)).toEqual({ ok: false, reason: "The input is too large." });
    }
    const list: unknown[] = [];
    expect(validateInput(schema, { b: [], hidden: [list, list] })).toEqual({ ok: false, reason: "The input is too large." });
  });

  it("a 120 MB Uint8Array input is refused quickly", () => {
    const bytes = new Uint8Array(120 * 1024 * 1024);
    const start = performance.now();
    // Under a field the schema does not list, and under one it lists as a list.
    expect(validateInput(parseSchema(object({})), { hidden: bytes })).toEqual({ ok: false, reason: "The input holds a value that is not JSON." });
    const listed = parseSchema(object({ list: { type: "array", items: { type: "integer" } } }));
    expect(validateInput(listed, { list: bytes })).toEqual({ ok: false, reason: "The input holds a value that is not JSON." });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("a String wrapper of 1e8 characters in an input is refused as not JSON", () => {
    const wrapped = new String("x".repeat(1e8));
    const start = performance.now();
    expect(validateInput(parseSchema(object({})), { hidden: wrapped })).toEqual({ ok: false, reason: "The input holds a value that is not JSON." });
    expect(validateInput(parseSchema(object({ text: { type: "string" } })), { text: wrapped }))
      .toEqual({ ok: false, reason: "The input holds a value that is not JSON." });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("a Map input is refused", () => {
    const schema = parseSchema(object({}));
    const start = performance.now();
    expect(validateInput(schema, new Map([["text", "a"]])).ok).toBe(false);
    // Every object that is neither a list nor a plain object, wherever it sits, is refused before its keys are read.
    const others: unknown[] = [
      new Map([["a", 1]]), new Set([1]), new Date(0), new ArrayBuffer(8), new DataView(new ArrayBuffer(8)),
      new Float64Array(4), new Number(1), new Boolean(true), new String("a"), /a/,
    ];
    for (const other of others) {
      for (const input of [{ hidden: other }, { hidden: [other] }, { hidden: { deeper: other } }]) {
        expect(validateInput(schema, input), Object.prototype.toString.call(other))
          .toEqual({ ok: false, reason: "The input holds a value that is not JSON." });
      }
    }
    // A plain object without a prototype is still a plain object.
    expect(validateInput(schema, { hidden: Object.assign(Object.create(null), { a: [1] }) })).toEqual({ ok: true });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("validateInput called from a nearly full stack refuses the input and does not throw", () => {
    const schema = parseSchema(object({ a: nested(30) }));
    let input: unknown = "x";
    for (let i = 0; i < 30; i++) input = [input];
    expect(validateInput(schema, { a: input })).toEqual({ ok: true });
    // Each level takes one more frame and checks again, so the stack runs out inside a check, never in this helper.
    const descend = (): string => {
      const result = validateInput(schema, { a: input });
      return result.ok ? descend() : result.reason;
    };
    expect(descend()).toMatch(/too deeply/);
  });
});

// An array node whose items nest n levels down to a string.
function nested(n: number): unknown {
  let node: unknown = { type: "string" };
  for (let i = 0; i < n; i++) node = { type: "array", items: node };
  return node;
}

// An input object n levels deep, with lists and objects in turn under an unlisted field, down to a string.
function deepInput(n: number): Record<string, unknown> {
  let value: unknown = { hidden: "secret" };
  for (let i = 2; i < n; i++) value = i % 2 === 0 ? [value] : { hidden: value };
  return n > 1 ? { hidden: value } : (value as Record<string, unknown>);
}
