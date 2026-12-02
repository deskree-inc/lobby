import type { WebFrameMain } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Microapp, ToolDef } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import { createToolRegistry } from "../microapps/tools";
import { frameToolRunner, type ToolFrames } from "./tool-runner";

// Stand-in frames: only the fields tool-runner.ts reads.
const frame = (node: number, token: string): WebFrameMain =>
  ({ frameTreeNodeId: node, frameToken: token }) as unknown as WebFrameMain;
// A frame that is gone: reading it throws.
const gone = (): WebFrameMain =>
  Object.defineProperties({}, {
    frameTreeNodeId: { get: () => { throw new Error("gone"); } },
    frameToken: { get: () => { throw new Error("gone"); } },
  }) as unknown as WebFrameMain;

// Names a microapp for a recorded place only while the token still matches, as frames.ts does.
function standInIdentity(recorded: Record<number, { token: string; id: string }>) {
  return {
    microappOf(f: WebFrameMain): string | undefined {
      const place = recorded[f.frameTreeNodeId];
      return place !== undefined && place.token === f.frameToken ? place.id : undefined;
    },
  };
}

function make(frames: ToolFrames, recorded: Record<number, { token: string; id: string }>) {
  const send = vi.fn<(frame: WebFrameMain, requestId: string, tool: string, input: unknown) => void>();
  const runner = frameToolRunner({ frames, identity: standInIdentity(recorded), send });
  return { runner, send };
}

// The request id of the nth call sent.
const sentId = (send: ReturnType<typeof make>["send"], n = 0): string => {
  const call = send.mock.calls[n];
  if (call === undefined) throw new Error(`call ${n} was not sent`);
  return call[1];
};

// Where a promise has got to, read without waiting on it; a handler is attached at once.
function track(p: Promise<unknown>) {
  const state: { now: "pending" | "resolved" | "rejected"; value?: unknown } = { now: "pending" };
  p.then((value) => { state.now = "resolved"; state.value = value; }, () => { state.now = "rejected"; });
  return state;
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const signal = () => new AbortController().signal;

afterEach(() => {
  vi.useRealTimers();
});

describe("frame tool runner", () => {
  it("a reply from the frame that was asked settles the call", async () => {
    const asked = frame(5, "t1");
    const { runner, send } = make({ frameFor: async (id) => (id === "notes" ? asked : undefined) }, { 5: { token: "t1", id: "notes" } });
    const input = { text: "a" };
    const value = { notes: ["a"] };

    const call = runner.run("notes", "add", input, signal());
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(asked, expect.any(String), "add", input);
    expect(send.mock.calls[0]?.[0]).toBe(asked);
    expect(send.mock.calls[0]?.[3]).toBe(input);
    const requestId = sentId(send);

    // Matched by place and token, not by the object: the main process gets a new object per message.
    runner.reply(frame(5, "t1"), requestId, { ok: true, value });
    await expect(call).resolves.toBe(value);

    // A second reply to a settled call is dropped.
    expect(() => runner.reply(asked, requestId, { ok: true, value: "again" })).not.toThrow();
    expect(() => runner.reply(asked, requestId, { ok: false })).not.toThrow();

    // A value a page sent that is not JSON is passed on as sent, for the registry to refuse.
    const map = new Map([["a", 1]]);
    const second = runner.run("notes", "add", input, signal());
    await flush();
    runner.reply(asked, sentId(send, 1), { ok: true, value: map });
    await expect(second).resolves.toBe(map);

    // The asked frame's failure rejects with a fixed reason.
    const third = runner.run("notes", "add", input, signal());
    await flush();
    runner.reply(asked, sentId(send, 2), { ok: false });
    await expect(third).rejects.toThrow("The tool failed.");
  });

  it("a reply from a frame that was not asked is ignored", async () => {
    const asked = frame(5, "t1");
    // Nodes 6 and 9 are other frames of the same microapp, 9 even with the asked frame's token; node 7 is another
    // microapp's.
    const recorded: Record<number, { token: string; id: string }> = {
      5: { token: "t1", id: "notes" }, 6: { token: "t6", id: "notes" }, 7: { token: "t7", id: "weather" }, 9: { token: "t1", id: "notes" },
    };
    const { runner, send } = make({ frameFor: async () => asked }, recorded);

    const call = runner.run("notes", "add", { text: "a" }, signal());
    const state = track(call);
    await flush();
    const requestId = sentId(send);

    for (const other of [frame(6, "t6"), frame(9, "t1"), frame(7, "t7"), frame(8, "t1"), gone()]) {
      expect(() => runner.reply(other, requestId, { ok: true, value: "intruder" })).not.toThrow();
      expect(() => runner.reply(other, requestId, { ok: false })).not.toThrow();
    }
    expect(() => runner.reply(asked, "not-a-request", { ok: true, value: "intruder" })).not.toThrow();
    expect(() => runner.reply(asked, "not-a-request", { ok: false })).not.toThrow();
    // The asked frame too, while it no longer names the call's microapp.
    recorded[5] = { token: "t1", id: "weather" };
    expect(() => runner.reply(asked, requestId, { ok: true, value: "renamed" })).not.toThrow();
    delete recorded[5];
    expect(() => runner.reply(asked, requestId, { ok: true, value: "forgotten" })).not.toThrow();
    Object.defineProperty(recorded, 5, { get: () => { throw new Error("identity text"); }, configurable: true });
    expect(() => runner.reply(asked, requestId, { ok: true, value: "unreadable" })).not.toThrow();
    delete recorded[5];
    await flush();
    expect(state.now).toBe("pending");

    recorded[5] = { token: "t1", id: "notes" };
    runner.reply(asked, requestId, { ok: true, value: "asked" });
    await flush();
    expect(state).toEqual({ now: "resolved", value: "asked" });
  });

  it("a reply after the frame's token changed is ignored and the call times out", async () => {
    vi.useFakeTimers();
    const add: ToolDef = { name: "add", description: "Adds a note.", inputSchema: { type: "object", properties: {} } };
    const notes: Microapp = {
      id: "notes", name: "notes", version: "1.0.0", description: "", page: "index.html", permissions: [], tools: [add], dir: "microapps/notes",
    };
    const registry: MicroappRegistry = { list: () => [notes], get: (id) => (id === "notes" ? notes : undefined) };
    const asked = frame(5, "t1");
    const recorded: Record<number, { token: string; id: string }> = { 5: { token: "t1", id: "notes" } };
    const { runner, send } = make({ frameFor: async () => asked }, recorded);
    const tools = createToolRegistry({ registry, mayUse: () => true, runner, maxResultBytes: 1024, timeoutMs: 1_000 });

    const result = tools.call({ kind: "agent" }, "notes", "add", { text: "a" });
    await vi.advanceTimersByTimeAsync(0);
    const requestId = sentId(send);

    // The same place with a new document: the stand-in identity names none for it, and its token is not the one asked.
    runner.reply(frame(5, "t2"), requestId, { ok: true, value: "replaced" });
    // Nor when the new document names the same microapp: it is not the document that was asked.
    recorded[5] = { token: "t2", id: "notes" };
    runner.reply(frame(5, "t2"), requestId, { ok: true, value: "reloaded" });
    await vi.advanceTimersByTimeAsync(999);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ ok: false, reason: "The tool did not answer in time." });

    // The timed-out call was aborted, so even the asked frame's reply now changes nothing.
    expect(() => runner.reply(asked, requestId, { ok: true, value: "late" })).not.toThrow();
  });

  it("a microapp with no frame is refused at once", async () => {
    vi.useFakeTimers();
    const asked = frame(5, "t1");
    const recorded = { 5: { token: "t1", id: "notes" } };

    const none = make({ frameFor: async () => undefined }, recorded);
    await expect(none.runner.run("notes", "add", {}, signal())).rejects.toThrow("The microapp has no frame to run the tool.");
    expect(none.send).not.toHaveBeenCalled();

    // A lookup that fails, a frame that names another microapp or none, a frame that is gone and an identity that
    // throws are refused too.
    const failing = make({ frameFor: async () => { throw new Error("lookup text"); } }, recorded);
    await expect(failing.runner.run("notes", "add", {}, signal())).rejects.toThrow("The microapp has no frame to run the tool.");
    expect(failing.send).not.toHaveBeenCalled();
    const other = make({ frameFor: async () => asked }, { 5: { token: "t1", id: "weather" } });
    await expect(other.runner.run("notes", "add", {}, signal())).rejects.toThrow("The microapp has no frame to run the tool.");
    expect(other.send).not.toHaveBeenCalled();
    const replaced = make({ frameFor: async () => frame(5, "t2") }, recorded);
    await expect(replaced.runner.run("notes", "add", {}, signal())).rejects.toThrow("The microapp has no frame to run the tool.");
    expect(replaced.send).not.toHaveBeenCalled();
    const vanished = make({ frameFor: async () => gone() }, recorded);
    await expect(vanished.runner.run("notes", "add", {}, signal())).rejects.toThrow("The microapp has no frame to run the tool.");
    expect(vanished.send).not.toHaveBeenCalled();
    const unreadable = make({ frameFor: async () => asked },
      Object.defineProperty({}, 5, { get: () => { throw new Error("identity text"); } }) as Record<number, { token: string; id: string }>);
    await expect(unreadable.runner.run("notes", "add", {}, signal())).rejects.toThrow("The microapp has no frame to run the tool.");
    expect(unreadable.send).not.toHaveBeenCalled();

    // A send that throws leaves nothing pending: a reply to its request id changes nothing.
    const broken = make({ frameFor: async () => asked }, recorded);
    broken.send.mockImplementation(() => { throw new Error("send text"); });
    await expect(broken.runner.run("notes", "add", {}, signal())).rejects.toThrow("The tool failed.");
    expect(() => broken.runner.reply(asked, sentId(broken.send), { ok: true, value: "late" })).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a reply to an aborted call is dropped", async () => {
    const asked = frame(5, "t1");
    const recorded = { 5: { token: "t1", id: "notes" }, 6: { token: "t6", id: "notes" } };
    const { runner, send } = make({ frameFor: async (id) => (id === "notes" ? asked : undefined) }, recorded);

    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const call = runner.run("notes", "add", { text: "a" }, controller.signal);
    const state = track(call);
    await flush();
    const requestId = sentId(send);
    controller.abort();
    await expect(call).rejects.toThrow("The tool call was stopped.");
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));

    expect(() => runner.reply(asked, requestId, { ok: true, value: "late" })).not.toThrow();
    await flush();
    expect(state.now).toBe("rejected");

    // Two calls pending at once, each settled only by its own request id.
    const first = track(runner.run("notes", "add", { text: "b" }, signal()));
    const second = track(runner.run("notes", "add", { text: "c" }, signal()));
    await flush();
    const firstId = sentId(send, 1);
    const secondId = sentId(send, 2);
    expect(new Set([requestId, firstId, secondId]).size).toBe(3);
    runner.reply(asked, secondId, { ok: true, value: "second" });
    await flush();
    expect(first.now).toBe("pending");
    expect(second).toEqual({ now: "resolved", value: "second" });
    runner.reply(asked, firstId, { ok: true, value: "first" });
    await flush();
    expect(first).toEqual({ now: "resolved", value: "first" });

    // An abort while the frame is still being found never reaches the frame, nor does a signal aborted on entry.
    let found!: (frame: WebFrameMain | undefined) => void;
    const held = make({ frameFor: () => new Promise((resolve) => { found = resolve; }) }, recorded);
    const waiting = new AbortController();
    const early = runner.run("notes", "add", {}, AbortSignal.abort());
    track(early);
    const late = held.runner.run("notes", "add", {}, waiting.signal);
    const lateState = track(late);
    waiting.abort();
    found(asked);
    await expect(late).rejects.toThrow("The tool call was stopped.");
    await expect(early).rejects.toThrow("The tool call was stopped.");
    expect(lateState.now).toBe("rejected");
    expect(held.send).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(3);
  });
});
