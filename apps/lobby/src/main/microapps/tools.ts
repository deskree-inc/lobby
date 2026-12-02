// The tools microapps serve, owned by their manifests: a page only says which of its listed tools it serves, and
// a call reaches a page only through the runner it is given. Every reason written here is a fixed sentence that
// repeats no input, no result and no error's text.
import type { ToolDef } from "./manifest";
import type { MicroappRegistry } from "./registry";
import { validateInput } from "./schema";

export type ToolCaller = { kind: "agent" } | { kind: "microapp"; id: string };
export type ToolCallResult = { ok: true; text: string } | { ok: false; reason: string };
export interface ToolRunner { run(id: string, tool: string, input: unknown, signal: AbortSignal): Promise<unknown> }
export interface ToolRegistry {
  listed(id: string): ToolDef[];                             // from the manifest, whether the microapp runs or not
  register(id: string, name: string): { ok: true; def: ToolDef } | { ok: false; reason: string };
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
  runner: ToolRunner; maxResultBytes: number; timeoutMs: number }): ToolRegistry {
  const names = new Map<string, string[]>();
  const defOf = (id: string, name: string) => deps.registry.get(id)?.tools?.find((t) => t.name === name);

  // Settles at the runner's answer or at the timeout, whichever is first; the timer never outlives the call.
  function run(id: string, name: string, input: unknown): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> {
    const controller = new AbortController();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        controller.abort();
        resolve(TIMED_OUT);
      }, deps.timeoutMs);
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
    const answer = await run(id, name, input);
    if (!answer.ok) return answer;
    const text = json(answer.value);
    if (text === undefined) return NOT_JSON;
    if (Buffer.byteLength(text, "utf8") > deps.maxResultBytes) return TOO_LARGE;
    return { ok: true, text };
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
    unregisterAll: (id) => { names.delete(id); },
    registered: (id) => [...(names.get(id) ?? [])],
    // A call never rejects: a fault in a check is refused like any other failure.
    call: (caller, id, name, input) => call(caller, id, name, input).catch(() => FAILED),
  };
}

// The value's JSON text, or undefined when it is not JSON: a cycle or a BigInt, nothing to write at the top, or a
// function or symbol anywhere inside, which JSON.stringify would otherwise drop without a word.
function json(value: unknown): string | undefined {
  try {
    const text = JSON.stringify(value, (_key, v: unknown) => {
      if (typeof v === "function" || typeof v === "symbol") throw new TypeError("Not JSON.");
      return v;
    });
    return typeof text === "string" ? text : undefined;
  } catch {
    return undefined;
  }
}
