import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRecord } from "../../shared/types";
import type { GlanceEvent } from "./state";
import { GlanceStore } from "./store";

type Kind = GlanceEvent["kind"];
type EventFields = { sessionId?: string; title?: string; at?: number; toolName?: string };

function ev(kind: Kind, fields: EventFields = {}): GlanceEvent {
  return { harness: "claude-code", sessionId: "s1", cwd: "/work/a", at: clock, ...fields, kind } as GlanceEvent;
}

let clock = 0;
let changes: SessionRecord[][] = [];

function makeStore(): GlanceStore {
  return new GlanceStore({ now: () => clock, onChange: (records) => changes.push(records) });
}

beforeEach(() => {
  vi.useFakeTimers();
  clock = 1_000;
  changes = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GlanceStore", () => {
  it("applyFromHooks notifies with the new snapshot", () => {
    const store = makeStore();
    store.applyFromHooks(ev("started"));
    store.applyFromHooks(ev("prompted", { sessionId: "s2" }));
    expect(changes).toHaveLength(2);
    expect(changes[1]).toEqual(store.snapshot());
    expect(changes[1].map((r) => [r.key, r.origin, r.status])).toEqual([
      ["claude-code:s1", "outside", "idle"],
      ["claude-code:s2", "outside", "running"],
    ]);
  });

  it("a hook event for a session Lobby started is ignored", () => {
    const store = makeStore();
    store.applyFromLobby(ev("prompted"));
    changes = [];
    store.applyFromHooks(ev("permission-asked", { toolName: "Bash" }));
    store.applyFromHooks(ev("ended"));
    expect(changes).toEqual([]);
    expect(store.snapshot()).toMatchObject([{ key: "claude-code:s1", origin: "lobby", status: "running" }]);
  });

  it("applyFromLobby creates a record with origin lobby", () => {
    const store = makeStore();
    store.applyFromLobby(ev("started", { title: "a task" }));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toEqual([
      { key: "claude-code:s1", harness: "claude-code", sessionId: "s1", cwd: "/work/a", title: "a task",
        origin: "lobby", status: "idle", lastEventAt: 1_000 },
    ]);
  });

  it("lastHookEventAt is set by hook events only", () => {
    const store = makeStore();
    expect(store.lastHookEventAt("claude-code")).toBeUndefined();
    store.applyFromLobby(ev("started"));
    expect(store.lastHookEventAt("claude-code")).toBeUndefined();
    clock = 2_000;
    store.applyFromHooks(ev("started", { sessionId: "s2" }));
    expect(store.lastHookEventAt("claude-code")).toBe(2_000);
    expect(store.lastHookEventAt("codex")).toBeUndefined();
    // An event ignored because the session is Lobby's still counts as a hook arriving.
    clock = 3_000;
    store.applyFromHooks(ev("prompted"));
    expect(store.lastHookEventAt("claude-code")).toBe(3_000);
  });

  it("sweeping marks a silent running session stale", () => {
    const store = makeStore();
    store.applyFromHooks(ev("prompted", { at: 1_000 }));
    store.startSweeping();
    changes = [];

    clock = 1_000 + 30 * 60_000;
    vi.advanceTimersByTime(60_000);
    expect(changes).toEqual([]);

    clock = 1_000 + 30 * 60_000 + 1;
    vi.advanceTimersByTime(60_000);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject([{ key: "claude-code:s1", status: "stale" }]);

    // Already stale: a later tick changes nothing and sends nothing.
    vi.advanceTimersByTime(60_000);
    expect(changes).toHaveLength(1);
  });

  it("startSweeping twice keeps one timer, at the newer period", () => {
    const store = makeStore();
    store.startSweeping(10_000);
    store.startSweeping(20_000);
    expect(vi.getTimerCount()).toBe(1);
    store.applyFromHooks(ev("prompted", { at: 1_000 }));
    changes = [];
    clock = 1_000 + 30 * 60_000 + 1;
    vi.advanceTimersByTime(10_000);
    expect(changes).toEqual([]);
    vi.advanceTimersByTime(10_000);
    expect(changes).toHaveLength(1);
  });

  it("a hook event arriving after a Lobby-started session's ended creates no record", () => {
    const store = makeStore();
    store.applyFromLobby(ev("started"));
    store.applyFromLobby(ev("ended"));
    expect(store.snapshot()).toEqual([]);
    changes = [];
    store.applyFromHooks(ev("turn-ended"));
    expect(store.snapshot()).toEqual([]);
    expect(changes).toEqual([]);
  });

  it("snapshot returns a new array each time", () => {
    const store = makeStore();
    store.applyFromHooks(ev("started"));
    const first = store.snapshot();
    first.length = 0;
    expect(store.snapshot()).toHaveLength(1);
  });

  it("load replaces the state, and a later hook event for a loaded session updates that record", () => {
    const store = makeStore();
    store.applyFromHooks(ev("started", { sessionId: "gone" }));
    changes = [];
    const loaded: SessionRecord[] = [
      { key: "claude-code:s1", harness: "claude-code", sessionId: "s1", cwd: "/work/a", title: "a task",
        origin: "outside", status: "running", lastEventAt: 500 },
      { key: "claude-code:s2", harness: "claude-code", sessionId: "s2", cwd: "/work/b",
        origin: "outside", status: "stale", lastEventAt: 600 },
    ];
    store.load(loaded);
    // As given: no status changes, and nothing is notified.
    expect(store.snapshot()).toEqual(loaded);
    expect(changes).toEqual([]);

    clock = 2_000;
    store.applyFromHooks(ev("permission-asked", { sessionId: "s2", toolName: "Bash" }));
    expect(changes).toHaveLength(1);
    expect(store.snapshot()).toEqual([
      loaded[0],
      { ...loaded[1], cwd: "/work/a", status: "waiting", waitingTool: "Bash", lastEventAt: 2_000 },
    ]);
  });
});
