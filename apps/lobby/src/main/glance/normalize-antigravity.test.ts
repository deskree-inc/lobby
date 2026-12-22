import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizeAntigravity } from "./normalize-antigravity";
import { reduce } from "./state";

// Captured from agy 1.6.2 on a stand-in model (scrubbed).
const FIXTURES = fileURLToPath(new URL("../../../test/fixtures/antigravity/hooks/", import.meta.url));
// The same fields with made-up values, to change one at a time.
const NOW = 9_000;
const ID = "11111111-1111-4111-8111-111111111111";
const BASE = {
  conversationId: ID, rootConversationId: ID, workspacePaths: ["/w", "/other"], cwd: "/w/sub", modelName: "a-model",
  transcriptPath: "/t", artifactDirectoryPath: "/a", lastUserInput: "secret",
};

describe("normalizeAntigravity on the captured fixtures", () => {
  const expected: Record<string, string> = { "PreInvocation.json": "prompted", "SessionStart.json": "started", "Stop.json": "turn-ended" };

  it("the folder holds one payload for each event Lobby listens to", () => {
    expect(readdirSync(FIXTURES).sort()).toEqual(Object.keys(expected));
  });

  for (const [name, kind] of Object.entries(expected)) {
    it(`${name} normalizes to ${kind}, with the conversation, its folder and nothing else`, () => {
      expect(normalizeAntigravity(JSON.parse(readFileSync(join(FIXTURES, name), "utf8")), NOW)).toEqual({
        harness: "antigravity", sessionId: "00000000-0000-4000-8000-000000000001", cwd: "<scrubbed>", at: NOW, surface: "desktop", kind,
      });
    });
  }
});

describe("normalizeAntigravity", () => {
  it("maps each event Lobby listens to, and keeps only the session, its folder and the kind", () => {
    for (const [hookEventName, kind] of Object.entries({ SessionStart: "started", PreInvocation: "prompted", Stop: "turn-ended" })) {
      expect(normalizeAntigravity({ ...BASE, hookEventName }, NOW))
        .toEqual({ harness: "antigravity", sessionId: ID, cwd: "/w", at: NOW, surface: "desktop", kind });
    }
  });

  it("a model call shows the session at work, and its stop shows it waiting for the person", () => {
    const key = `antigravity:${ID}`;
    let state = reduce(new Map(), normalizeAntigravity({ ...BASE, hookEventName: "SessionStart" }, 1)!);
    expect(state.get(key)!.status).toBe("idle");
    state = reduce(state, normalizeAntigravity({ ...BASE, hookEventName: "PreInvocation", invocationNum: 0 }, 2)!);
    expect(state.get(key)!.status).toBe("running");
    state = reduce(state, normalizeAntigravity({ ...BASE, hookEventName: "Stop", fullyIdle: true }, 3)!);
    expect(state.get(key)!.status).toBe("idle");
  });

  it("a stop with a command still running in the background, such as a dev server, waits for the person too", () => {
    expect(normalizeAntigravity({ ...BASE, hookEventName: "Stop", fullyIdle: false }, NOW)).toMatchObject({ kind: "turn-ended" });
  });

  it("a subagent's conversation is not a session of its own", () => {
    expect(normalizeAntigravity({ ...BASE, conversationId: "child", hookEventName: "Stop" }, NOW)).toBeNull();
  });

  it("falls back to cwd without a workspace, and reads a payload with no root conversation", () => {
    const { rootConversationId: _root, ...rest } = BASE;
    expect(normalizeAntigravity({ ...rest, workspacePaths: [], hookEventName: "Stop" }, NOW)).toMatchObject({ cwd: "/w/sub" });
  });

  it("a version that does not send the event's name is read by the fields only that event has", () => {
    expect(normalizeAntigravity({ ...BASE, invocationNum: 0, initialNumSteps: 1 }, NOW)).toMatchObject({ kind: "prompted" });
    expect(normalizeAntigravity({ ...BASE, executionNum: 0, terminationReason: "NO_TOOL_CALL" }, NOW)).toMatchObject({ kind: "turn-ended" });
    expect(normalizeAntigravity(BASE, NOW)).toBeNull();
  });

  it("drops what it does not know or cannot place", () => {
    for (const change of [
      { hookEventName: "PreToolUse" }, { hookEventName: "constructor" }, { hookEventName: undefined },
      { hookEventName: "Stop", conversationId: "" }, { hookEventName: "Stop", workspacePaths: [], cwd: "" },
    ]) expect(normalizeAntigravity({ ...BASE, ...change }, NOW)).toBeNull();
    for (const bad of [null, [], "x"]) expect(normalizeAntigravity(bad, NOW)).toBeNull();
  });
});
