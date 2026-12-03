import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { directWords } from "../microapps/words";
import { ATTEMPT_MS, directPath, MAX_SIGNALS, UNANSWERED_MS } from "./direct";

// One pair's path over fake time, with every loss counted.
function path() {
  const lost = vi.fn();
  const p = directPath({
    now: () => Date.now(),
    later: (ms, cb) => {
      const t = setTimeout(cb, ms);
      return () => clearTimeout(t);
    },
    lost,
  });
  return { p, lost };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a pair's path", () => {
  it("directWords is the sentence of the plan", () => {
    expect(directWords()).toBe("If you connect directly, the other people in this session, and the service that helps machines find each other, can see your network address. You can stay on the relay in settings.");
  });

  it("starts on the relay and makes one attempt, lost when it is not direct within ten seconds", () => {
    const { p, lost } = path();
    expect(p.state).toBe("relay");
    expect(p.reached()).toBe(false);
    expect(p.begin()).toBe(true);
    expect(p.state).toBe("trying");
    vi.advanceTimersByTime(ATTEMPT_MS - 1);
    expect(lost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(p.fall()).toBe(true);
    expect(p.state).toBe("relay");
    expect(p.fall()).toBe(false);
    // No second attempt.
    expect(p.begin()).toBe(false);
    expect(p.state).toBe("relay");
  });

  it("direct in time stops the attempt's timer", () => {
    const { p, lost } = path();
    p.begin();
    vi.advanceTimersByTime(ATTEMPT_MS - 1);
    expect(p.reached()).toBe(true);
    expect(p.state).toBe("direct");
    vi.advanceTimersByTime(ATTEMPT_MS);
    expect(lost).not.toHaveBeenCalled();
  });

  it("a reliable frame sent direct and not acknowledged within three seconds loses the path", () => {
    const { p, lost } = path();
    p.begin();
    p.reached();
    p.sent(0, Date.now());
    vi.advanceTimersByTime(1_000);
    p.sent(1, Date.now());
    // Sent again, a frame keeps the time it first went.
    vi.advanceTimersByTime(1_000);
    p.sent(0, Date.now());
    p.acked(0);
    // Frame 1 went at 1 s: its three seconds end at 4 s.
    vi.advanceTimersByTime(UNANSWERED_MS - 1_000 - 1);
    expect(lost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("acknowledged in time, nothing is lost, and nothing is watched on the relay", () => {
    const { p, lost } = path();
    p.sent(0, Date.now());
    p.begin();
    p.sent(1, Date.now());
    vi.advanceTimersByTime(ATTEMPT_MS - 1);
    p.reached();
    for (let i = 0; i < 100; i++) {
      p.sent(i, Date.now());
      vi.advanceTimersByTime(UNANSWERED_MS - 1);
      p.acked(i);
    }
    vi.advanceTimersByTime(UNANSWERED_MS * 2);
    expect(lost).not.toHaveBeenCalled();
    // Back on the relay, what was unanswered is forgotten.
    p.sent(100, Date.now());
    p.fall();
    vi.advanceTimersByTime(UNANSWERED_MS * 2);
    expect(lost).not.toHaveBeenCalled();
  });

  it("a frame by the relay means the other end is there, once the first three seconds of direct have passed", () => {
    const { p } = path();
    expect(p.relayed(Date.now())).toBe(false);
    p.begin();
    expect(p.relayed(Date.now() + UNANSWERED_MS)).toBe(false);
    p.reached();
    expect(p.relayed(Date.now() + UNANSWERED_MS - 1)).toBe(false);
    expect(p.relayed(Date.now() + UNANSWERED_MS)).toBe(true);
  });

  it("signals are capped each way", () => {
    const { p } = path();
    for (let i = 0; i < MAX_SIGNALS; i++) expect(p.signal("out")).toBe(true);
    expect(p.signal("out")).toBe(false);
    for (let i = 0; i < MAX_SIGNALS; i++) expect(p.signal("in")).toBe(true);
    expect(p.signal("in")).toBe(false);
  });
});
