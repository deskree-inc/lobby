import { describe, expect, it, vi } from "vitest";
import type { SessionEvent } from "./sessions/service";
import { testSessions } from "./test-sessions";

const SESSION = "a".repeat(32);
// The service's stand-in: of and invitation for one session, and onPage keeping each listener so a test can call it.
const stand = () => {
  const listeners = new Map<string, ((e: SessionEvent) => void)[]>();
  return {
    of: vi.fn((id: string) => (id === "session-probe" ? { session: SESSION, role: "host" as const, you: 0, state: "live" as const, people: [], path: "relay" as const } : undefined)),
    invitation: vi.fn((session: string) => (session === SESSION ? "lobby:join#made-up" : undefined)),
    onPage: vi.fn((id: string, cb: (e: SessionEvent) => void) => {
      listeners.set(id, [...(listeners.get(id) ?? []), cb]);
      return () => {};
    }),
    emit: (id: string, e: SessionEvent) => {
      for (const cb of listeners.get(id) ?? []) cb(e);
    },
  };
};

describe("testSessions", () => {
  it("the sessions hook exists only in an unpackaged app with LOBBY_E2E_SESSIONS=1", () => {
    expect(testSessions(true, { LOBBY_E2E_SESSIONS: "1" }, stand())).toBeUndefined();
    expect(testSessions(true, {}, stand())).toBeUndefined();
    for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
      expect(testSessions(false, value === undefined ? {} : { LOBBY_E2E_SESSIONS: value }, stand()), String(value)).toBeUndefined();
    }

    const sessions = stand();
    const hook = testSessions(false, { LOBBY_E2E_SESSIONS: "1" }, sessions);
    expect(Object.keys(hook ?? {})).toEqual(["invitation", "watch", "ended"]);
    expect(hook?.invitation("session-probe")).toBe("lobby:join#made-up");
    expect(sessions.invitation).toHaveBeenCalledWith(SESSION);
    expect(hook?.invitation("not-in-one")).toBeUndefined();
  });

  it("watch subscribes once to a microapp's page events", () => {
    const sessions = stand();
    const hook = testSessions(false, { LOBBY_E2E_SESSIONS: "1" }, sessions)!;
    hook.watch("session-probe");
    hook.watch("session-probe");
    expect(sessions.onPage).toHaveBeenCalledTimes(1);
    expect(sessions.onPage).toHaveBeenCalledWith("session-probe", expect.any(Function));
  });

  it("ended gives the reason of the last ended event since watch, and nothing for another microapp", () => {
    const sessions = stand();
    const hook = testSessions(false, { LOBBY_E2E_SESSIONS: "1" }, sessions)!;
    sessions.emit("session-probe", { t: "ended", reason: "Before the watch." });
    expect(hook.ended("session-probe")).toBeUndefined();
    hook.watch("session-probe");
    expect(hook.ended("session-probe")).toBeUndefined();
    sessions.emit("session-probe", { t: "state", state: "reconnecting" });
    expect(hook.ended("session-probe")).toBeUndefined();
    sessions.emit("session-probe", { t: "ended", reason: "You left the session." });
    sessions.emit("session-probe", { t: "ended", reason: "The relay could not be reached." });
    expect(hook.ended("session-probe")).toBe("The relay could not be reached.");
    expect(hook.ended("other")).toBeUndefined();
  });
});
