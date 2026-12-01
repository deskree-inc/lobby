import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { kindFor, normalizeClaude } from "./normalize-claude";
import { reduce, type GlanceEvent } from "./state";

const FIXTURES = fileURLToPath(new URL("../../../test/fixtures/claude-code/hooks/", import.meta.url));
const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const NOW = 5_000;
const EVENT_KEYS = ["harness", "sessionId", "cwd", "title", "at", "surface", "kind", "toolName"];

// Read from disk, not imported, so a fixture added or removed changes what runs.
const fixtures = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => ({ name, payload: JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as Record<string, unknown> }));

const EXPECTED_KIND: Record<string, GlanceEvent["kind"]> = {
  "Notification.json": "permission-asked",
  "PermissionRequest.json": "permission-asked",
  "PostToolUse.json": "permission-settled",
  "SessionEnd.json": "ended",
  "SessionStart.json": "started",
  "Stop.json": "turn-ended",
  "UserPromptSubmit.json": "prompted",
};

function withTitle(payload: Record<string, unknown>): Record<string, unknown> {
  return { ...payload, session_title: "<scrubbed>" };
}

describe("normalizeClaude on the captured fixtures", () => {
  it("the fixture folder holds exactly seven .json files", () => {
    expect(fixtures).toHaveLength(7);
    expect(fixtures.map((f) => f.name)).toEqual(Object.keys(EXPECTED_KIND).sort());
  });

  for (const { name, payload } of fixtures) {
    it(`${name} normalizes with its kind, session, cwd and surface terminal`, () => {
      const e = normalizeClaude(payload, NOW);
      expect(e?.kind).toBe(EXPECTED_KIND[name]);
      expect(e?.sessionId).toBe(SESSION_ID);
      expect(e?.cwd).toBe("<scrubbed>");
      expect(e?.surface).toBe("terminal");
      expect(e?.harness).toBe("claude-code");
      expect(e?.at).toBe(NOW);
    });
  }

  it("the PermissionRequest fixture carries its tool name", () => {
    const payload = fixtures.find((f) => f.name === "PermissionRequest.json")!.payload;
    expect(normalizeClaude(payload, NOW)).toMatchObject({ kind: "permission-asked", toolName: "Write" });
  });

  it("a fixture with a session_title key added normalizes with surface desktop", () => {
    for (const { name, payload } of fixtures) {
      const e = normalizeClaude(withTitle(payload), NOW);
      expect(e?.kind, name).toBe(EXPECTED_KIND[name]);
      expect(e?.surface, name).toBe("desktop");
      expect(e?.title, name).toBe("<scrubbed>");
    }
  });

  it("the Stop fixture with session_title added, run through reduce, leaves the session idle", () => {
    const stop = fixtures.find((f) => f.name === "Stop.json")!.payload;
    const e = normalizeClaude(withTitle(stop), NOW);
    expect(e).not.toBeNull();
    const state = reduce(new Map(), e!);
    expect(state.get(`claude-code:${SESSION_ID}`)?.status).toBe("idle");
  });

  it("normalized events carry no prompt, tool_input or last_assistant_message", () => {
    for (const { name, payload } of fixtures) {
      for (const p of [payload, withTitle(payload)]) {
        const e = normalizeClaude(p, NOW);
        expect(e, name).not.toBeNull();
        for (const key of Object.keys(e!)) expect(EVENT_KEYS, `${name}: ${key}`).toContain(key);
        for (const value of Object.values(e!)) expect(value, name).not.toBeUndefined();
      }
    }
  });

  it("normalizeClaude returns null for an unknown event and for a non-object", () => {
    const base = fixtures.find((f) => f.name === "SessionStart.json")!.payload;
    expect(normalizeClaude({ ...base, hook_event_name: "SomethingNew" }, NOW)).toBeNull();
    expect(normalizeClaude({ ...base, hook_event_name: 7 }, NOW)).toBeNull();
    for (const value of [null, undefined, "SessionStart", 42, true, [base]]) {
      expect(normalizeClaude(value, NOW)).toBeNull();
    }
    const { session_id: _id, ...noSession } = base;
    const { cwd: _cwd, ...noCwd } = base;
    expect(normalizeClaude(noSession, NOW)).toBeNull();
    expect(normalizeClaude(noCwd, NOW)).toBeNull();
  });
});

describe("kindFor", () => {
  it("maps every row of the event table, and returns null for anything else", () => {
    const rows: [string, string | undefined, GlanceEvent["kind"] | null][] = [
      ["SessionStart", undefined, "started"],
      ["UserPromptSubmit", undefined, "prompted"],
      ["PermissionRequest", undefined, "permission-asked"],
      ["Notification", "permission_prompt", "permission-asked"],
      ["Notification", "idle_prompt", "idle"],
      ["PostToolUse", undefined, "permission-settled"],
      ["PostToolUseFailure", undefined, "permission-settled"],
      ["PermissionDenied", undefined, "permission-settled"],
      ["Stop", undefined, "turn-ended"],
      ["StopFailure", undefined, "turn-ended"],
      ["SessionEnd", undefined, "ended"],
      ["SomethingNew", undefined, null],
      ["Notification", undefined, null],
      ["Notification", "auth_success", null],
    ];
    expect(rows).toHaveLength(14);
    for (const [name, type, kind] of rows) expect(kindFor(name, type), `${name} ${type}`).toBe(kind);
  });
});
