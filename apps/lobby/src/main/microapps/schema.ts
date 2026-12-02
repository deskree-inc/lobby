// The subset of JSON Schema a microapp tool's input may use, read from outside input. Any keyword outside the
// subset is refused, so validateInput never meets one it does not check.
import { ManifestError, isPlainObject } from "./manifest";

export type JsonSchema = { type: "object"; properties: Record<string, JsonSchemaValue>; required?: string[]; additionalProperties?: false; description?: string };
export type JsonSchemaValue =
  | { type: "string"; enum?: string[]; maxLength?: number; description?: string }
  | { type: "number" | "integer"; minimum?: number; maximum?: number; description?: string }
  | { type: "boolean"; description?: string }
  | { type: "array"; items: JsonSchemaValue; maxItems?: number; description?: string }
  | JsonSchema;

// Decision 27: the schema objects on the longest path from the top, each step through properties or items one more.
// An input may nest no deeper: its top object is level 1, and each object or list inside it one more.
export const MAX_SCHEMA_DEPTH = 32;
// Decision 27: the longest property name or enum value, and the longest description, in characters.
const MAX_NAME = 64;
const MAX_DESCRIPTION = 500;

const KEYWORDS: Record<string, readonly string[]> = {
  object: ["type", "properties", "required", "additionalProperties", "description"],
  string: ["type", "enum", "maxLength", "description"],
  number: ["type", "minimum", "maximum", "description"],
  integer: ["type", "minimum", "maximum", "description"],
  boolean: ["type", "description"],
  array: ["type", "items", "maxItems", "description"],
};

// Its messages never repeat a keyword or a property name: both are the author's text.
export function parseSchema(json: unknown): JsonSchema {
  if (!isPlainObject(json) || json.type !== "object") throw new ManifestError("The schema's top level must be an object node.");
  try {
    return node(json, 1) as JsonSchema;
  } catch (error) {
    // The depth limit stops the walk first; a stack that runs out anyway is refused like any other schema.
    if (error instanceof RangeError) throw new ManifestError("The schema is nested too deeply.");
    throw error;
  }
}

function node(json: unknown, depth: number): JsonSchemaValue {
  if (depth > MAX_SCHEMA_DEPTH) throw new ManifestError(`The schema nests deeper than ${MAX_SCHEMA_DEPTH} levels.`);
  if (!isPlainObject(json)) throw new ManifestError("A schema node is not an object.");
  const type = json.type;
  if (typeof type !== "string" || !Object.hasOwn(KEYWORDS, type)) throw new ManifestError("A schema node has a type outside the subset.");
  if (Object.keys(json).some((key) => !KEYWORDS[type]!.includes(key))) throw new ManifestError("A schema node uses a keyword outside the subset.");
  const { properties, required, additionalProperties, description, enum: values, maxLength, minimum, maximum, items, maxItems } = json;

  let out: JsonSchemaValue;
  if (type === "object") {
    if (!isPlainObject(properties)) throw new ManifestError("An object node needs properties.");
    const props: Record<string, JsonSchemaValue> = {};
    for (const [key, value] of Object.entries(properties)) {
      if (key === "__proto__") throw new ManifestError("A schema property has a name that is not allowed.");
      if (longer(key, MAX_NAME)) throw new ManifestError(`A schema property name is longer than ${MAX_NAME} characters.`);
      props[key] = node(value, depth + 1);
    }
    const o: JsonSchema = { type, properties: props };
    if (required !== undefined) {
      if (!Array.isArray(required) || !required.every((r) => typeof r === "string" && Object.hasOwn(props, r))) {
        throw new ManifestError("The required list must name properties of its node.");
      }
      o.required = [...required];
    }
    if (additionalProperties !== undefined) {
      if (additionalProperties !== false) throw new ManifestError("additionalProperties may only be false.");
      o.additionalProperties = false;
    }
    out = o;
  } else if (type === "string") {
    const s: JsonSchemaValue & { type: "string" } = { type };
    if (values !== undefined) {
      if (!Array.isArray(values) || values.length === 0 || !values.every((v) => typeof v === "string")) {
        throw new ManifestError("An enum must be a non-empty list of strings.");
      }
      if (values.some((v) => longer(v, MAX_NAME))) throw new ManifestError(`An enum value is longer than ${MAX_NAME} characters.`);
      s.enum = [...values];
    }
    if (maxLength !== undefined) s.maxLength = count(maxLength, "maxLength");
    out = s;
  } else if (type === "number" || type === "integer") {
    const n: JsonSchemaValue & { type: "number" | "integer" } = { type };
    if (minimum !== undefined) n.minimum = finite(minimum, "minimum");
    if (maximum !== undefined) n.maximum = finite(maximum, "maximum");
    out = n;
  } else if (type === "array") {
    const a: JsonSchemaValue & { type: "array" } = { type, items: node(items, depth + 1) };
    if (maxItems !== undefined) a.maxItems = count(maxItems, "maxItems");
    out = a;
  } else {
    out = { type: "boolean" };
  }
  if (description !== undefined) {
    if (typeof description !== "string") throw new ManifestError("A schema description must be a string.");
    if (longer(description, MAX_DESCRIPTION)) throw new ManifestError(`A schema description is longer than ${MAX_DESCRIPTION} characters.`);
    out.description = description;
  }
  return out;
}

// Whether text holds more than max characters, counted in code points; the count stops one past the limit.
function longer(text: string, max: number): boolean {
  if (text.length <= max) return false;
  let n = 0;
  for (const _ of text) if (++n > max) return true;
  return false;
}

function count(value: unknown, keyword: string): number {
  if (!Number.isInteger(value) || (value as number) < 0) throw new ManifestError(`${keyword} must be a non-negative integer.`);
  return value as number;
}

function finite(value: unknown, keyword: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ManifestError(`${keyword} must be a finite number.`);
  return value;
}

// Every lookup keyed by the input is on own properties only. A reason names the field by the schema's own
// names, never an input key the schema does not list, and never repeats a value.
export function validateInput(schema: JsonSchema, input: unknown): { ok: true } | { ok: false; reason: string } {
  try {
    if (!isPlainObject(input)) return { ok: false, reason: "The input must be an object." };
    const shape = measure(input);
    if (shape === "deep") return { ok: false, reason: `The input nests deeper than ${MAX_SCHEMA_DEPTH} levels.` };
    if (shape === "large") return { ok: false, reason: "The input is too large." };
    if (shape === "not-json") return { ok: false, reason: "The input holds a value that is not JSON." };
    const reason = check(schema, input, "");
    return reason === undefined ? { ok: true } : { ok: false, reason };
  } catch (error) {
    // A check that runs out of stack refuses the input rather than throwing; any other fault is not about nesting.
    if (error instanceof RangeError) return { ok: false, reason: "The input is nested too deeply to check." };
    throw error;
  }
}

// Whether an input nests past the depth limit, or is not a tree, anywhere, under fields the schema does not list
// too. A value copied over IPC may hold one object many times, so a walk that visits it at each place could do work
// far beyond the input's size; an object met a second time anywhere, a cycle included, is refused instead. Each
// object is then walked once, so the work is linear in the input's size, and the walk stops one level past the depth
// limit, so it never runs the stack out. The check that follows visits no more than this walk did. Only lists and
// plain objects are stepped into: any other object (a typed array, a Map, a Date, a String wrapper) is not JSON and
// is refused before its keys are read, since listing a typed array's keys alone costs far more than its size.
function measure(input: object): "deep" | "large" | "not-json" | undefined {
  const seen = new WeakSet<object>();
  const walk = (value: object, depth: number): "deep" | "large" | "not-json" | undefined => {
    if (!Array.isArray(value) && !isPlainObject(value)) return "not-json";
    if (depth > MAX_SCHEMA_DEPTH) return "deep";
    if (seen.has(value)) return "large";
    seen.add(value);
    for (const item of Object.values(value)) {
      if (typeof item !== "object" || item === null) continue;
      const found = walk(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return walk(input, 1);
}

function check(schema: JsonSchemaValue, value: unknown, path: string): string | undefined {
  const field = path === "" ? "The input" : `The field ${path}`;
  switch (schema.type) {
    case "object": {
      if (!isPlainObject(value)) return `${field} must be an object.`;
      const at = (key: string) => (path === "" ? key : `${path}.${key}`);
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(value, key)) return `The field ${at(key)} is missing.`;
      }
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(schema.properties, key)) {
          const reason = check(schema.properties[key]!, value[key], at(key));
          if (reason !== undefined) return reason;
        } else if (schema.additionalProperties === false) {
          return `${field} holds a field its schema does not list.`;
        }
      }
      return undefined;
    }
    case "string":
      if (typeof value !== "string") return `${field} must be a string.`;
      if (schema.enum !== undefined && !schema.enum.includes(value)) return `${field} is not one of its allowed values.`;
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${field} is longer than ${schema.maxLength} characters.`;
      return undefined;
    case "number":
    case "integer":
      if (schema.type === "integer" ? !Number.isInteger(value) : typeof value !== "number" || !Number.isFinite(value)) {
        return `${field} must be ${schema.type === "integer" ? "an integer" : "a number"}.`;
      }
      if (schema.minimum !== undefined && (value as number) < schema.minimum) return `${field} is below ${schema.minimum}.`;
      if (schema.maximum !== undefined && (value as number) > schema.maximum) return `${field} is above ${schema.maximum}.`;
      return undefined;
    case "boolean":
      return typeof value === "boolean" ? undefined : `${field} must be true or false.`;
    case "array": {
      if (!Array.isArray(value)) return `${field} must be a list.`;
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${field} has more than ${schema.maxItems} items.`;
      for (const [i, item] of value.entries()) {
        const reason = check(schema.items, item, `${path}[${i}]`);
        if (reason !== undefined) return reason;
      }
      return undefined;
    }
  }
}
