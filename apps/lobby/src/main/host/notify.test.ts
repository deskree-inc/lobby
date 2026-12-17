import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNotifier, createWaker, NOTIFY_PER_10_MIN, WAKE_KEEP_MS } from "./notify";

describe("notifications (ADR 0068)", () => {
  const setup = () => {
    const on = new Set(["desk"]);
    const shown: { title: string; subtitle: string; body: string; onClick(): void }[] = [];
    const opened: string[] = [];
    let now = 0;
    const notifier = createNotifier({
      allowed: (id) => on.has(id), nameOf: (id) => (id === "desk" || id === "off" ? `Made-up ${id}` : undefined),
      show: (n) => shown.push(n), openPage: (id) => opened.push(id), now: () => now,
    });
    return { notifier, shown, opened, on, tick: (ms: number) => { now += ms; } };
  };

  it("shows the microapp's name as the title, its words on one line each, and a click opens its page", () => {
    const { notifier, shown, opened } = setup();
    expect(notifier.notify("desk", { title: "A question\nwaits", body: "From  the agent\n\nin auth/" })).toEqual({ ok: true });
    expect(shown).toEqual([{ title: "Made-up desk", subtitle: "A question waits", body: "From the agent in auth/", onClick: expect.any(Function) }]);
    shown[0]!.onClick();
    expect(opened).toEqual(["desk"]);
  });

  it("is refused with the switch off, for a bad title or body, and past 6 in ten minutes", () => {
    const { notifier, shown, on, tick } = setup();
    expect(notifier.notify("off", { title: "x" }).ok).toBe(false);
    for (const req of [null, "x", { title: "" }, { title: " " }, { title: "x".repeat(81) }, { title: "x", body: 1 }, { title: "x", body: "y".repeat(241) }]) {
      expect(notifier.notify("desk", req).ok, JSON.stringify(req)).toBe(false);
    }
    for (let i = 0; i < NOTIFY_PER_10_MIN; i++) expect(notifier.notify("desk", { title: `n${i}` }).ok).toBe(true);
    expect(notifier.notify("desk", { title: "late" })).toEqual({ ok: false, reason: expect.stringContaining("too many") });
    tick(10 * 60_000);
    expect(notifier.notify("desk", { title: "again" }).ok).toBe(true);
    on.delete("desk");
    expect(notifier.notify("desk", { title: "off now" }).ok).toBe(false);
    expect(shown).toHaveLength(NOTIFY_PER_10_MIN + 1);
  });
});

describe("wakes (ADR 0068)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    let now = 0;
    const on = new Set(["radio", "coach"]);
    const open = new Map<string, { send: ReturnType<typeof vi.fn<(channel: string) => void>> }[]>();
    const kept: string[] = [];
    const released: string[] = [];
    let loaded: { send: ReturnType<typeof vi.fn<(channel: string) => void>> } | undefined;
    const waker = createWaker({
      list: () => [{ id: "radio", every: 5 }, { id: "coach", every: 60 }, { id: "off", every: 5 }],
      allowed: (id) => on.has(id),
      openFrames: (id) => open.get(id) ?? [],
      keep: (id) => kept.push(id), release: (id) => released.push(id),
      keptFrame: () => loaded,
      channel: "lobby:wake", now: () => now,
      setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    });
    return { waker, on, open, kept, released, load: (f: { send: ReturnType<typeof vi.fn<(channel: string) => void>> }) => { loaded = f; }, at: (ms: number) => { now = ms; } };
  };

  it("an open widget is told every n minutes; a switch turned off stops it and starts the count again", () => {
    const { waker, open, on, at, kept } = setup();
    const widget = { send: vi.fn<(channel: string) => void>() };
    open.set("radio", [widget]);
    waker.tick();
    at(4 * 60_000);
    waker.tick();
    expect(widget.send).not.toHaveBeenCalled();
    at(5 * 60_000);
    waker.tick();
    expect(widget.send).toHaveBeenCalledWith("lobby:wake");
    on.delete("radio");
    at(10 * 60_000);
    waker.tick();
    on.add("radio");
    at(11 * 60_000);
    waker.tick();
    expect(widget.send).toHaveBeenCalledTimes(1);
    expect(kept).toEqual([]);
  });

  it("with nothing open, its page is kept for a minute, told once it loads, then let go", async () => {
    const { waker, kept, released, load, at } = setup();
    waker.tick();
    at(5 * 60_000);
    waker.tick();
    expect(kept).toEqual(["radio"]);
    await vi.advanceTimersByTimeAsync(3_000);
    const page = { send: vi.fn<(channel: string) => void>() };
    load(page);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(page.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(page.send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(WAKE_KEEP_MS);
    expect(page.send).toHaveBeenCalledTimes(1);
    expect(released).toEqual(["radio"]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
