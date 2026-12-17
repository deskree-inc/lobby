import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { Microapp, ToolDef } from "./manifest";
import type { MicroappRegistry } from "./registry";
import { createToolRegistry, type ToolCaller, type ToolCallResult, type ToolRunner } from "./tools";

const add: ToolDef = {
  name: "add",
  description: "Adds a note.",
  inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 20 } }, required: ["text"], additionalProperties: false },
};
const clear: ToolDef = { name: "clear", description: "Clears the notes.", inputSchema: { type: "object", properties: {} } };
const show: ToolDef = { name: "show", description: "Shows the weather.", inputSchema: { type: "object", properties: {} } };

const app = (id: string, tools?: ToolDef[]): Microapp => ({
  id, name: id, version: "1.0.0", description: "", page: "index.html", permissions: [], ...(tools ? { tools } : {}), dir: `microapps/${id}`,
});
const ask: ToolDef = { name: "ask", description: "Asks the person.", inputSchema: { type: "object", properties: {} }, waits: true };
const apps = [app("notes", [add, clear]), app("weather", [show]), app("plain"), app("desk", [ask])];
const registry: MicroappRegistry = { list: () => [...apps], get: (id) => apps.find((a) => a.id === id) };

const agent: ToolCaller = { kind: "agent" };
const runnerOf = (run: ToolRunner["run"]) => ({ run: vi.fn(run) });

function make(deps: { runner?: ToolRunner; mayUse?: (callerId: string, id: string, tool: string) => boolean; maxResultBytes?: number } = {}) {
  return createToolRegistry({
    registry,
    mayUse: deps.mayUse ?? (() => true),
    runner: deps.runner ?? runnerOf(async () => "done"),
    maxResultBytes: deps.maxResultBytes ?? 100 * 1024,
    timeoutMs: 30_000,
    waitMs: 3_600_000,
  });
}

const refused = (result: ToolCallResult): string => {
  expect(result).toEqual({ ok: false, reason: expect.any(String) });
  return (result as { reason: string }).reason;
};

describe("tool registry", () => {
  it("a tool the manifest does not list is refused", async () => {
    const runner = runnerOf(async () => "done");
    const tools = make({ runner });
    expect(tools.register("notes", "show")).toEqual({ ok: false, reason: expect.any(String) });
    expect(tools.register("notes", "remove")).toEqual({ ok: false, reason: expect.any(String) });
    expect(tools.register("plain", "add")).toEqual({ ok: false, reason: expect.any(String) });
    expect(tools.register("ghost", "add")).toEqual({ ok: false, reason: expect.any(String) });
    expect(tools.registered("notes")).toEqual([]);
    expect(tools.registered("ghost")).toEqual([]);

    refused(await tools.call(agent, "notes", "show", {}));
    refused(await tools.call(agent, "notes", "remove", {}));
    refused(await tools.call(agent, "plain", "add", { text: "a" }));
    refused(await tools.call(agent, "ghost", "add", { text: "a" }));
    refused(await tools.call({ kind: "microapp", id: "weather" }, "notes", "remove", {}));
    expect(runner.run).not.toHaveBeenCalled();
  });

  it("register returns the manifest's description and schema", () => {
    const tools = make();
    const result = tools.register("notes", "add");
    expect(result).toEqual({ ok: true, def: add });
    expect((result as { def: ToolDef }).def).toEqual({
      name: "add",
      description: "Adds a note.",
      inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 20 } }, required: ["text"], additionalProperties: false },
    });

    // In the order first registered, without repeats.
    expect(tools.register("notes", "clear")).toEqual({ ok: true, def: clear });
    expect(tools.register("notes", "add")).toEqual({ ok: true, def: add });
    expect(tools.register("weather", "show")).toEqual({ ok: true, def: show });
    expect(tools.registered("notes")).toEqual(["add", "clear"]);
    expect(tools.registered("weather")).toEqual(["show"]);

    // unregisterAll forgets one microapp's tools and no other's.
    tools.unregisterAll("notes");
    expect(tools.registered("notes")).toEqual([]);
    expect(tools.registered("weather")).toEqual(["show"]);
    expect(tools.register("notes", "clear")).toEqual({ ok: true, def: clear });
    expect(tools.registered("notes")).toEqual(["clear"]);
  });

  it("unregister removes one name and leaves the others", () => {
    const tools = make();
    tools.register("notes", "add");
    tools.register("notes", "clear");
    tools.register("weather", "show");
    tools.unregister("notes", "add");
    expect(tools.registered("notes")).toEqual(["clear"]);
    expect(tools.registered("weather")).toEqual(["show"]);
    // A name not registered, or another microapp's, changes nothing.
    tools.unregister("notes", "show");
    tools.unregister("weather", "clear");
    expect(tools.registered("notes")).toEqual(["clear"]);
    expect(tools.registered("weather")).toEqual(["show"]);
    tools.unregister("notes", "clear");
    expect(tools.registered("notes")).toEqual([]);
    expect(tools.register("notes", "add")).toEqual({ ok: true, def: add });
    expect(tools.registered("notes")).toEqual(["add"]);
  });

  it("a call with an input the schema refuses never reaches the runner", async () => {
    const runner = runnerOf(async () => "done");
    const tools = make({ runner });
    for (const input of [{}, { text: 7 }, { text: "a".repeat(21) }, { text: "a", other: "secret-value" }, null, "text", [{ text: "a" }]]) {
      const reason = refused(await tools.call(agent, "notes", "add", input));
      expect(reason, JSON.stringify(input)).not.toContain("secret-value");
    }
    // validateInput's own reason, naming the schema's field, is passed on.
    expect(await tools.call(agent, "notes", "add", { text: 7 })).toEqual({ ok: false, reason: expect.stringContaining("text") });
    // An input whose check throws is refused too: the call resolves, and its reason holds none of the error.
    const faulty = { text: "a", get other(): unknown { throw new Error("secret-error-text"); } };
    expect(await tools.call(agent, "notes", "add", faulty)).toEqual({ ok: false, reason: expect.not.stringContaining("secret") });
    expect(runner.run).not.toHaveBeenCalled();
    expect(await tools.call(agent, "notes", "add", { text: "a" })).toEqual({ ok: true, text: '"done"' });
    expect(runner.run).toHaveBeenCalledTimes(1);
    expect(runner.run).toHaveBeenCalledWith("notes", "add", { text: "a" }, expect.any(AbortSignal));
  });

  it("a microapp caller without the use is refused and the runner is not asked", async () => {
    const runner = runnerOf(async () => "done");
    const mayUse = vi.fn((callerId: string) => callerId === "weather");
    const tools = make({ runner, mayUse });
    refused(await tools.call({ kind: "microapp", id: "plain" }, "notes", "add", { text: "a" }));
    expect(mayUse).toHaveBeenCalledWith("plain", "notes", "add");
    // Asked before the input is checked, so a caller without the use learns nothing of the schema.
    refused(await tools.call({ kind: "microapp", id: "plain" }, "notes", "add", { text: 7 }));
    expect(runner.run).not.toHaveBeenCalled();

    expect(await tools.call({ kind: "microapp", id: "weather" }, "notes", "add", { text: "a" })).toEqual({ ok: true, text: '"done"' });
    expect(mayUse).toHaveBeenLastCalledWith("weather", "notes", "add");
    expect(runner.run).toHaveBeenCalledTimes(1);

    // A mayUse that throws refuses the call rather than rejecting it.
    const throwing = make({ runner, mayUse: () => { throw new Error("secret-error-text"); } });
    expect(await throwing.call({ kind: "microapp", id: "weather" }, "notes", "add", { text: "a" }))
      .toEqual({ ok: false, reason: expect.not.stringContaining("secret") });
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it("with maxResultBytes 100 KB a result one byte over is refused", async () => {
    let value: unknown;
    const tools = make({ runner: runnerOf(async () => value), maxResultBytes: 100 * 1024 });
    // A string's JSON text is the string and its two quotes.
    value = "x".repeat(100 * 1024 - 2);
    expect(await tools.call(agent, "notes", "clear", {})).toEqual({ ok: true, text: JSON.stringify(value) });
    value = "x".repeat(100 * 1024 - 1);
    refused(await tools.call(agent, "notes", "clear", {}));
    // Counted in UTF-8 bytes, not characters: each é is two.
    value = "é".repeat((100 * 1024 - 2) / 2);
    expect(await tools.call(agent, "notes", "clear", {})).toEqual({ ok: true, text: JSON.stringify(value) });
    value = `${"é".repeat((100 * 1024 - 2) / 2)}x`;
    refused(await tools.call(agent, "notes", "clear", {}));
  });

  it("a tool that waits for the person has waitMs, and is refused only after it", async () => {
    vi.useFakeTimers();
    try {
      let answer: (v: unknown) => void = () => undefined;
      const tools = make({ runner: runnerOf(() => new Promise((resolve) => { answer = resolve; })) });
      let result: ToolCallResult | undefined;
      void tools.call(agent, "desk", "ask", {}).then((r) => { result = r; });
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(result).toBeUndefined();
      answer("yes");
      await vi.advanceTimersByTimeAsync(0);
      expect(result).toEqual({ ok: true, text: "\"yes\"" });
      expect(vi.getTimerCount()).toBe(0);

      void tools.call(agent, "desk", "ask", {}).then((r) => { result = r; });
      result = undefined;
      await vi.advanceTimersByTimeAsync(3_600_000 - 1);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toEqual({ ok: false, reason: "The tool did not answer in time." });
    } finally {
      vi.useRealTimers();
    }
  });

  it("with timeoutMs 30 s a runner that takes 31 s is aborted and the call is refused", async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      let late: "resolve" | "reject" = "resolve";
      const runner = runnerOf((_id, _tool, _input, signal) => {
        signals.push(signal);
        const way = late;
        return new Promise((resolve, reject) => setTimeout(() => (way === "resolve" ? resolve("late") : reject(new Error("late"))), 31_000));
      });
      const tools = make({ runner });

      for (const way of ["resolve", "reject"] as const) {
        late = way;
        let result: ToolCallResult | undefined;
        void tools.call(agent, "notes", "clear", {}).then((r) => { result = r; });
        await vi.advanceTimersByTimeAsync(29_999);
        expect(result, way).toBeUndefined();
        expect(signals.at(-1)!.aborted, way).toBe(false);
        // At 30 s, before the runner settles, the call is refused and the runner's signal aborted.
        await vi.advanceTimersByTimeAsync(1);
        expect(result, way).toEqual({ ok: false, reason: expect.any(String) });
        expect(signals.at(-1)!.aborted, way).toBe(true);
        // The runner settling later changes nothing, and a late rejection is never unhandled.
        await vi.advanceTimersByTimeAsync(1_000);
        expect(result, way).toEqual({ ok: false, reason: expect.any(String) });
        expect(vi.getTimerCount(), way).toBe(0);
      }

      // A call that settles clears its timer.
      const quick = make({ runner: runnerOf(async () => "done") });
      expect(await quick.call(agent, "notes", "clear", {})).toEqual({ ok: true, text: '"done"' });
      expect(vi.getTimerCount()).toBe(0);
      const failing = make({ runner: runnerOf(() => { throw new Error("now"); }) });
      refused(await failing.call(agent, "notes", "clear", {}));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a runner that throws gives a reason holding none of its message", async () => {
    const runners = [
      runnerOf(() => { throw new Error("secret-error-text"); }),
      runnerOf(async () => { throw new Error("secret-error-text"); }),
      runnerOf(() => Promise.reject(new TypeError("secret-error-text"))),
      runnerOf(() => Promise.reject("secret-error-text")),
    ];
    for (const runner of runners) {
      const reason = refused(await make({ runner }).call(agent, "notes", "add", { text: "secret-input" }));
      expect(reason).not.toContain("secret");
      expect(runner.run).toHaveBeenCalledTimes(1);
    }
  });

  it("a result that is a function or holds a cycle is refused", async () => {
    const cycle: Record<string, unknown> = { a: 1 };
    cycle.self = cycle;
    for (const value of [() => 1, cycle, { a: 1, f: () => 1 }, [1, () => 1], { s: Symbol("s") }, Symbol("s"), undefined, 1n, { n: 1n }]) {
      const reason = refused(await make({ runner: runnerOf(async () => value) }).call(agent, "notes", "clear", {}));
      expect(reason, String(typeof value)).not.toMatch(/\bself\b|1n/);
    }
    // A JSON value passes, null included, written as JSON.stringify writes it.
    for (const value of [null, 0, "", [], { a: [1, "b", true, null] }, { d: new Date(0), u: undefined, n: Number.NaN, h: [undefined] }]) {
      expect(await make({ runner: runnerOf(async () => value) }).call(agent, "notes", "clear", {})).toEqual({ ok: true, text: JSON.stringify(value) });
    }
    await fc.assert(fc.asyncProperty(fc.jsonValue(), async (value) => {
      expect(await make({ runner: runnerOf(async () => value) }).call(agent, "notes", "clear", {})).toEqual({ ok: true, text: JSON.stringify(value) });
    }), { numRuns: 300 });
  });

  it("a result that repeats one large object many times is refused without being fully serialized", async () => {
    // 40 levels, each holding the level below twice: 2^40 copies of one object of about 1 KB in the text.
    let writes = 0;
    const large = { toJSON: () => { writes++; return { s: "x".repeat(1000) }; } };
    let shared: unknown = large;
    for (let i = 0; i < 40; i++) shared = [shared, shared];
    const tools = make({ runner: runnerOf(async () => shared) });
    const start = performance.now();
    const reason = refused(await tools.call(agent, "notes", "clear", {}));
    expect(performance.now() - start).toBeLessThan(1000);
    expect(writes).toBeLessThan(200);
    // Refused as not JSON, the same reason as a cycle.
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(reason).toBe(refused(await make({ runner: runnerOf(async () => cycle) }).call(agent, "notes", "clear", {})));
    // Many distinct objects pass, each at its own place, up to the size limit.
    const many = Array.from({ length: 5_000 }, (_, i) => ({ i }));
    expect(await make({ runner: runnerOf(async () => many) }).call(agent, "notes", "clear", {})).toEqual({ ok: true, text: JSON.stringify(many) });
  });

  it("a result that uses the same object twice is refused", async () => {
    const leaf = { n: 1 };
    const list: unknown[] = [];
    const date = new Date(0);
    for (const value of [[leaf, leaf], { a: leaf, b: [leaf] }, { a: [list, list] }, [date, date], { a: { b: leaf }, c: { d: { e: leaf } } }]) {
      refused(await make({ runner: runnerOf(async () => value) }).call(agent, "notes", "clear", {}));
    }
    // A toJSON that returns the same object each time repeats it too.
    const same = { n: 1 };
    const twice = [{ toJSON: () => same }, { toJSON: () => same }];
    refused(await make({ runner: runnerOf(async () => twice) }).call(agent, "notes", "clear", {}));
    // Copies at each place pass.
    const copies = [{ n: 1 }, { n: 1 }, { a: { n: 1 } }];
    expect(await make({ runner: runnerOf(async () => copies) }).call(agent, "notes", "clear", {})).toEqual({ ok: true, text: JSON.stringify(copies) });
  });

  it("a 50 MB Uint8Array result is refused quickly", async () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const notJson = refused(await make({ runner: runnerOf(async () => cycle) }).call(agent, "notes", "clear", {}));
    const bytes = new Uint8Array(50 * 1024 * 1024);
    const start = performance.now();
    expect(await make({ runner: runnerOf(async () => bytes) }).call(agent, "notes", "clear", {})).toEqual({ ok: false, reason: notJson });
    expect(await make({ runner: runnerOf(async () => ({ data: [bytes] })) }).call(agent, "notes", "clear", {})).toEqual({ ok: false, reason: notJson });
    expect(performance.now() - start).toBeLessThan(1000);
    // Every object that is neither a list nor a plain object is refused as not JSON, before its keys are read.
    const others: unknown[] = [
      new Map([["a", 1]]), new Set([1]), new ArrayBuffer(8), new DataView(new ArrayBuffer(8)),
      new Number(1), new Boolean(true), new String("x".repeat(1e8)), /a/,
    ];
    for (const other of others) {
      for (const value of [other, { a: other }, [other]]) {
        expect(await make({ runner: runnerOf(async () => value) }).call(agent, "notes", "clear", {}), Object.prototype.toString.call(other))
          .toEqual({ ok: false, reason: notJson });
      }
    }
    expect(performance.now() - start).toBeLessThan(1000);
    // A Date writes what its toJSON returns, as JSON.stringify does, and an object without a prototype passes.
    const plain = { at: new Date(0), bare: Object.assign(Object.create(null), { a: 1 }) };
    expect(await make({ runner: runnerOf(async () => plain) }).call(agent, "notes", "clear", {})).toEqual({ ok: true, text: JSON.stringify(plain) });
  });

  it("listed works for a microapp that is not running", () => {
    const tools = make();
    expect(tools.listed("notes")).toEqual([add, clear]);
    expect(tools.listed("weather")).toEqual([show]);
    expect(tools.listed("plain")).toEqual([]);
    expect(tools.listed("ghost")).toEqual([]);
    expect(tools.registered("notes")).toEqual([]);
  });
});
