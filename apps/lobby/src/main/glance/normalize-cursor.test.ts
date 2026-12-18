import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizeCursor } from "./normalize-cursor";
import { reduce, type GlanceEvent } from "./state";

// Experiment 6's captured payloads from Cursor's command-line agent (scrubbed).
const FIXTURES = fileURLToPath(new URL("../../../test/fixtures/cursor/hooks/", import.meta.url));
const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const NOW = 7_000;

const fixtures = Object.fromEntries(readdirSync(FIXTURES).filter((n) => n.endsWith(".json"))
  .map((n) => [n, JSON.parse(readFileSync(join(FIXTURES, n), "utf8")) as Record<string, unknown>]));

describe("normalizeCursor on the captured fixtures", () => {
  const expected: Record<string, GlanceEvent["kind"]> = {
    "sessionStart.json": "started", "postToolUse.json": "prompted", "sessionEnd.json": "ended",
  };
  for (const [name, kind] of Object.entries(expected)) {
    it(`${name} normalizes to ${kind}, with the session and the first workspace root as its folder`, () => {
      expect(normalizeCursor(fixtures[name], NOW)).toEqual({
        harness: "cursor", sessionId: SESSION_ID, cwd: "<scrubbed>", at: NOW, surface: "desktop", kind,
      });
    });
  }

  it("keeps nothing else: no email address, tool input or output, model or transcript path", () => {
    const e = normalizeCursor(fixtures["postToolUse.json"], NOW)!;
    expect(Object.keys(e).sort()).toEqual(["at", "cwd", "harness", "kind", "sessionId", "surface"]);
  });
});

describe("normalizeCursor on shapes from the documentation", () => {
  // Grok Build's Agents Window documents stop with a status and loop_count; Experiment 6 saw it registered, not sent.
  it("stop ends the turn, and the session then waits for the person", () => {
    const stop = { ...fixtures["sessionStart.json"], hook_event_name: "stop", status: "completed", loop_count: 0 };
    const e = normalizeCursor(stop, NOW)!;
    expect(e.kind).toBe("turn-ended");
    const started = reduce(new Map(), normalizeCursor(fixtures["sessionStart.json"], NOW - 10)!);
    const working = reduce(started, normalizeCursor(fixtures["postToolUse.json"], NOW - 5)!);
    expect(working.get(`cursor:${SESSION_ID}`)!.status).toBe("running");
    expect(reduce(working, e).get(`cursor:${SESSION_ID}`)!.status).toBe("idle");
  });

  it("the terminal app's camelCase fields are read too", () => {
    expect(normalizeCursor({ hookEventName: "SessionStart", sessionId: "s1", cwd: "/w/sub", workspaceRoot: "/w" }, NOW))
      .toEqual({ harness: "cursor", sessionId: "s1", cwd: "/w", at: NOW, surface: "desktop", kind: "started" });
    expect(normalizeCursor({ hookEventName: "Stop", sessionId: "s1", cwd: "/w" }, NOW)?.kind).toBe("turn-ended");
  });

  it("falls back to conversation_id and to a tool's cwd", () => {
    expect(normalizeCursor({ hook_event_name: "postToolUse", conversation_id: "c1", cwd: "/w" }, NOW))
      .toMatchObject({ sessionId: "c1", cwd: "/w" });
  });

  it("drops an event it does not know, and one with no session or no folder", () => {
    expect(normalizeCursor({ ...fixtures["sessionStart.json"], hook_event_name: "afterAgentThought" }, NOW)).toBeNull();
    expect(normalizeCursor({ hook_event_name: "sessionStart", workspace_roots: ["/w"] }, NOW)).toBeNull();
    expect(normalizeCursor({ hook_event_name: "sessionStart", session_id: "s", workspace_roots: [] }, NOW)).toBeNull();
    expect(normalizeCursor({ hook_event_name: "constructor", session_id: "s", cwd: "/w" }, NOW)).toBeNull();
    for (const bad of [null, [], "x", 3]) expect(normalizeCursor(bad, NOW)).toBeNull();
  });
});
