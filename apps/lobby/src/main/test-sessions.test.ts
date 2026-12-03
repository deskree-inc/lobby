import { describe, expect, it, vi } from "vitest";
import { testSessions } from "./test-sessions";

const SESSION = "a".repeat(32);
const stand = () => ({
  of: vi.fn((id: string) => (id === "session-probe" ? { session: SESSION, role: "host" as const, you: 0, state: "live" as const, people: [], path: "relay" as const } : undefined)),
  invitation: vi.fn((session: string) => (session === SESSION ? "lobby:join#made-up" : undefined)),
});

describe("testSessions", () => {
  it("the sessions hook exists only in an unpackaged app with LOBBY_E2E_SESSIONS=1", () => {
    expect(testSessions(true, { LOBBY_E2E_SESSIONS: "1" }, stand())).toBeUndefined();
    expect(testSessions(true, {}, stand())).toBeUndefined();
    for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
      expect(testSessions(false, value === undefined ? {} : { LOBBY_E2E_SESSIONS: value }, stand()), String(value)).toBeUndefined();
    }

    const sessions = stand();
    const hook = testSessions(false, { LOBBY_E2E_SESSIONS: "1" }, sessions);
    expect(Object.keys(hook ?? {})).toEqual(["invitation"]);
    expect(hook?.invitation("session-probe")).toBe("lobby:join#made-up");
    expect(sessions.invitation).toHaveBeenCalledWith(SESSION);
    expect(hook?.invitation("not-in-one")).toBeUndefined();
  });
});
