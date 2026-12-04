import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Transport } from "./host/transport";

// The transport is a stand-in: the hook is judged by whether it makes one, and how it hands calls and events across.
const transport = { connect: vi.fn(), signal: vi.fn(), send: vi.fn(() => true), close: vi.fn(), on: vi.fn() };
const createTransport = vi.fn((_deps: { preload: string; discovery(): string | undefined }) => transport as unknown as Transport);
vi.mock("./host/transport", () => ({ createTransport }));

const { testTransport } = await import("./test-transport");

describe("testTransport", () => {
  it("a packaged app never gets the test hook, whatever the environment holds", () => {
    expect(testTransport(true, { LOBBY_E2E_TRANSPORT: "1" })).toBeUndefined();
    expect(testTransport(true, {})).toBeUndefined();
    expect(createTransport).not.toHaveBeenCalled();
  });

  it("an unpackaged app gets it only when LOBBY_E2E_TRANSPORT is 1", () => {
    for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
      expect(testTransport(false, value === undefined ? {} : { LOBBY_E2E_TRANSPORT: value }), String(value)).toBeUndefined();
    }
    expect(createTransport).not.toHaveBeenCalled();
  });

  it("the hook makes one transport with the discovery address empty, and hands its calls and events across", () => {
    const hook = testTransport(false, { LOBBY_E2E_TRANSPORT: "1" })!;
    expect(createTransport).toHaveBeenCalledTimes(1);
    const deps = createTransport.mock.calls[0]![0];
    expect(deps.preload).toBe(join(__dirname, "../preload/transport.js"));
    expect(deps.discovery()).toBe("");
    expect(Object.keys(hook).sort()).toEqual(["close", "connect", "events", "send", "signal"]);

    expect(hook.send("s", 1, "fast", [1, 2, 3])).toBe(true);
    expect(transport.send).toHaveBeenCalledWith("s", 1, "fast", new Uint8Array([1, 2, 3]));
    hook.connect("s", 1, "caller");
    expect(transport.connect).toHaveBeenCalledWith("s", 1, "caller");

    const events = transport.on.mock.calls[0]![0] as Parameters<Transport["on"]>[0];
    events.signal("s", 1, { t: "offer", sdp: "v=0" });
    events.data("s", 1, "reliable", new Uint8Array([4, 5]));
    events.state("s", 1, "direct");
    expect(hook.events()).toEqual([
      { e: "signal", session: "s", peer: 1, s: { t: "offer", sdp: "v=0" } },
      { e: "data", session: "s", peer: 1, kind: "reliable", sealed: [4, 5] },
      { e: "state", session: "s", peer: 1, s: "direct" },
    ]);
    // Taken once: the next call starts empty.
    expect(hook.events()).toEqual([]);
  });
});
