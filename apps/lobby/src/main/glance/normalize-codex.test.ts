import { describe, expect, it } from "vitest";
import { normalizeCodex } from "./normalize-codex";
import { reduce } from "./state";

// Codex has not been run on the build machine (ADR 0042), so these payloads follow its hooks documentation: every
// event carries session_id, transcript_path, cwd, hook_event_name and model (ADR 0075). Made-up values only.
const NOW = 9_000;
const BASE = { session_id: "11111111-1111-4111-8111-111111111111", transcript_path: "/t", cwd: "/w", model: "a-model" };

describe("normalizeCodex", () => {
  it("maps each event Lobby listens to, and keeps only the session, folder, kind and a waiting tool's name", () => {
    const kinds = {
      SessionStart: "started", UserPromptSubmit: "prompted", PermissionRequest: "permission-asked",
      PostToolUse: "permission-settled", Stop: "turn-ended", SessionEnd: "ended",
    };
    for (const [name, kind] of Object.entries(kinds)) {
      const e = normalizeCodex({ ...BASE, hook_event_name: name, prompt: "secret", tool_name: "Bash", tool_input: { command: "x" } }, NOW)!;
      expect(e).toMatchObject({ harness: "codex", sessionId: BASE.session_id, cwd: "/w", at: NOW, surface: "terminal", kind });
      expect(Object.keys(e).sort()).toEqual(kind === "permission-asked"
        ? ["at", "cwd", "harness", "kind", "sessionId", "surface", "toolName"]
        : ["at", "cwd", "harness", "kind", "sessionId", "surface"]);
    }
  });

  it("a permission request makes the session wait, and its end finishes the turn", () => {
    const key = `codex:${BASE.session_id}`;
    let state = reduce(new Map(), normalizeCodex({ ...BASE, hook_event_name: "UserPromptSubmit" }, 1)!);
    state = reduce(state, normalizeCodex({ ...BASE, hook_event_name: "PermissionRequest", tool_name: "Bash" }, 2)!);
    expect(state.get(key)).toMatchObject({ status: "waiting", waitingTool: "Bash" });
    state = reduce(state, normalizeCodex({ ...BASE, hook_event_name: "PostToolUse" }, 3)!);
    state = reduce(state, normalizeCodex({ ...BASE, hook_event_name: "Stop" }, 4)!);
    expect(state.get(key)!.status).toBe("finished");
  });

  it("drops what it does not know or cannot place", () => {
    expect(normalizeCodex({ ...BASE, hook_event_name: "PreCompact" }, NOW)).toBeNull();
    expect(normalizeCodex({ ...BASE, hook_event_name: "Notification", notification_type: "idle_prompt" }, NOW)).toBeNull();
    expect(normalizeCodex({ ...BASE, session_id: undefined, hook_event_name: "Stop" }, NOW)).toBeNull();
    expect(normalizeCodex({ ...BASE, cwd: "", hook_event_name: "Stop" }, NOW)).toBeNull();
    for (const bad of [null, [], "x"]) expect(normalizeCodex(bad, NOW)).toBeNull();
  });
});
