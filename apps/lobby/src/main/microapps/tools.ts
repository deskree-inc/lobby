// The tools microapps serve, owned by their manifests: a page only says which of its listed tools it serves, and
// a call reaches a page only through the runner it is given. Every reason written here is a fixed sentence that
// repeats no input, no result and no error's text.
import { isPlainObject, type ToolDef } from "./manifest";
import type { MicroappRegistry } from "./registry";
import { validateInput } from "./schema";

export type ToolCaller = { kind: "agent" } | { kind: "microapp"; id: string };
export type ToolCallResult = { ok: true; text: string } | { ok: false; reason: string };
export interface ToolRunner { run(id: string, tool: string, input: unknown, signal: AbortSignal): Promise<unknown> }
export interface ToolRegistry {
  listed(id: string): ToolDef[];                             // from the manifest, whether the microapp runs or not
  register(id: string, name: string): { ok: true; def: ToolDef } | { ok: false; reason: string };
  unregister(id: string, name: string): void;
  unregisterAll(id: string): void;
  registered(id: string): string[];
  call(caller: ToolCaller, id: string, name: string, input: unknown): Promise<ToolCallResult>;
}

const refuse = (reason: string) => Object.freeze({ ok: false as const, reason });
const UNLISTED = refuse("The microapp's manifest does not list that tool.");
const NO_USE = refuse("The calling microapp may not use that tool.");
const TIMED_OUT = refuse("The tool did not answer in time.");
const FAILED = refuse("The tool failed.");
const NOT_JSON = refuse("The tool's result is not JSON.");
const TOO_LARGE = refuse("The tool's result is too large.");

export function createToolRegistry(deps: { registry: MicroappRegistry; mayUse(callerId: string, id: string, tool: string): boolean;
  runner: ToolRunner; maxResultBytes: number; timeoutMs: number; waitMs?: number }): ToolRegistry {
  const names = new Map<string, string[]>();
  const defOf = (id: string, name: string) => deps.registry.get(id)?.tools?.find((t) => t.name === name);

  // Settles at the runner's answer or at the timeout, whichever is first; the timer never outlives the call.
  // A tool whose manifest says it waits for the person has the longer limit, waitMs (ADR 0068); any other, timeoutMs.
  function run(id: string, name: string, input: unknown, timeoutMs: number): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> {
    const controller = new AbortController();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        controller.abort();
        resolve(TIMED_OUT);
      }, timeoutMs);
      const settle = (result: { ok: true; value: unknown } | { ok: false; reason: string }) => {
        clearTimeout(timer);
        resolve(result);
      };
      let answer: Promise<unknown>;
      try {
        answer = Promise.resolve(deps.runner.run(id, name, input, controller.signal));
      } catch {
        settle(FAILED);
        return;
      }
      answer.then((value) => settle({ ok: true, value }), () => settle(FAILED));
    });
  }

  async function call(caller: ToolCaller, id: string, name: string, input: unknown): Promise<ToolCallResult> {
    const def = defOf(id, name);
    if (def === undefined) return UNLISTED;
    if (caller.kind === "microapp" && !deps.mayUse(caller.id, id, name)) return NO_USE;
    const valid = validateInput(def.inputSchema, input);
    if (!valid.ok) return refuse(valid.reason);
    const answer = await run(id, name, input, def.waits === true ? Math.max(deps.waitMs ?? deps.timeoutMs, deps.timeoutMs) : deps.timeoutMs);
    if (!answer.ok) return answer;
    const text = json(answer.value, deps.maxResultBytes);
    return typeof text === "string" ? { ok: true, text } : text;
  }

  return {
    listed: (id) => [...(deps.registry.get(id)?.tools ?? [])],
    register(id, name) {
      const def = defOf(id, name);
      if (def === undefined) return UNLISTED;
      const list = names.get(id) ?? [];
      if (!list.includes(name)) list.push(name);
      names.set(id, list);
      return { ok: true, def };
    },
    unregister(id, name) {
      const list = (names.get(id) ?? []).filter((n) => n !== name);
      if (list.length > 0) names.set(id, list);
      else names.delete(id);
    },
    unregisterAll: (id) => { names.delete(id); },
    registered: (id) => [...(names.get(id) ?? [])],
    // A call never rejects: a fault in a check is refused like any other failure.
    call: (caller, id, name, input) => call(caller, id, name, input).catch(() => FAILED),
  };
}

// The value's JSON text as JSON.stringify writes it, or the refusal. NOT_JSON: a value that is not a tree (an object
// met a second time anywhere, a cycle included; a value copied over IPC may hold one object many times, and its text
// would be far larger than the value), a BigInt, an object that is neither a list nor a plain object once its toJSON
// has run, nothing to write at the top, or a function or symbol anywhere inside, which JSON.stringify would drop
// without a word. TOO_LARGE: text past maxBytes UTF-8 bytes. The text is written part by part with a running
// count, and the walk stops as soon as the count passes the limit, never building the whole text first.
function json(value: unknown, maxBytes: number): string | typeof NOT_JSON | typeof TOO_LARGE {
  const parts: string[] = [];
  const seen = new WeakSet<object>();
  let bytes = 0;
  const write = (part: string) => {
    bytes += Buffer.byteLength(part, "utf8");
    if (bytes > maxBytes) throw TOO_LARGE;
    parts.push(part);
  };
  const visit = (v: unknown) => {
    if (typeof v !== "object" || v === null) return;
    if (seen.has(v)) throw NOT_JSON;
    seen.add(v);
  };
  // What JSON.stringify would write for v, before it is written: its toJSON's value, unwrapped, or undefined.
  const resolve = (key: string, v: unknown): unknown => {
    visit(v);
    if (typeof v === "object" && v !== null && typeof (v as { toJSON?: unknown }).toJSON === "function") {
      const own = v;
      v = (v as { toJSON(key: string): unknown }).toJSON(key);
      if (v !== own) visit(v);
    }
    if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") throw NOT_JSON;
    return v;
  };
  const emit = (v: unknown) => {
    if (typeof v !== "object" || v === null) {
      // A string's text is at least its length in bytes and its two quotes, so a long one is refused unescaped.
      if (typeof v === "string" && bytes + v.length + 2 > maxBytes) throw TOO_LARGE;
      write(JSON.stringify(v));
      return;
    }
    if (Array.isArray(v)) {
      write("[");
      for (let i = 0; i < v.length; i++) {
        if (i > 0) write(",");
        const item = resolve(String(i), v[i]);
        if (item === undefined) write("null");
        else emit(item);
      }
      write("]");
    } else {
      // Only a plain object is listed by its keys: any other (a typed array, a Map, a String wrapper) is not JSON,
      // and listing a typed array's keys alone would cost far more than the limit before a byte is counted.
      if (!isPlainObject(v)) throw NOT_JSON;
      write("{");
      let first = true;
      for (const key of Object.keys(v)) {
        const item = resolve(key, (v as Record<string, unknown>)[key]);
        if (item === undefined) continue;
        write(`${first ? "" : ","}${JSON.stringify(key)}:`);
        first = false;
        emit(item);
      }
      write("}");
    }
  };
  try {
    const top = resolve("", value);
    if (top === undefined) return NOT_JSON;
    emit(top);
    return parts.join("");
  } catch (stop) {
    return stop === TOO_LARGE ? TOO_LARGE : NOT_JSON;
  }
}
