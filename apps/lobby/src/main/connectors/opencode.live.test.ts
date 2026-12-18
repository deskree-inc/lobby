// Opt-in live test: it starts the real, installed `opencode acp`, on whatever model the OpenCode settings it finds name.
// Run it only on purpose, with LOBBY_LIVE_OPENCODE=1 pnpm --filter lobby test opencode.live. ADR 0083 records a run
// against a stand-in model that asks for one bash call on every prompt, served on the loopback address.
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acpConnector } from "./acp";
import { acpChoices } from "./acp-choices";
import { opencodeAgent } from "./acp-agents";
import type { PermissionAsk, SessionRequest, TaskEvent } from "./types";

async function once(req: SessionRequest, allow: boolean, choice = {}): Promise<{ events: TaskEvent[]; asks: PermissionAsk[] }> {
  const session = acpConnector(opencodeAgent, { choice: () => choice }).openSession(req);
  const events: TaskEvent[] = [];
  const asks: PermissionAsk[] = [];
  try {
    await session.prompt("Make a file called made.txt with a shell command.", {
      onEvent: (e) => events.push(e),
      onPermission: async (ask) => {
        asks.push(ask);
        return { allow };
      },
    }).done;
  } finally {
    await session.close();
  }
  return { events, asks };
}

describe.skipIf(process.env.LOBBY_LIVE_OPENCODE !== "1")("OpenCode, live", () => {
  it("an acting task asks before its command, and a denied command never runs", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "lobby-live-"));
    try {
      const { events, asks } = await once({ cwd, mode: "acting" }, false);
      expect(asks.length).toBe(1);
      expect(asks[0]!.summary).toContain("made.txt");
      expect(existsSync(join(cwd, "made.txt"))).toBe(false);
      expect(events.at(-1)).toMatchObject({ type: "done", outcome: "completed" });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  it("an allowed command runs", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "lobby-live-"));
    try {
      const { asks } = await once({ cwd, mode: "acting" }, true);
      expect(asks.length).toBe(1);
      expect(existsSync(join(cwd, "made.txt"))).toBe(true);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  it("a read-only task runs in plan mode and its command is refused without asking", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "lobby-live-"));
    try {
      const { asks } = await once({ cwd, mode: "read-only" }, true);
      expect(asks).toEqual([]);
      expect(existsSync(join(cwd, "made.txt"))).toBe(false);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  it("Settings' menu lists its models and default, and a chosen model is selected for the task", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "lobby-live-"));
    try {
      const offered = await acpChoices(opencodeAgent, cwd);
      expect(offered.error).toBeUndefined();
      expect(offered.models.length).toBeGreaterThan(0);
      expect(offered.models.some((m) => m.value === offered.defaultModel)).toBe(true);
      const { events } = await once({ cwd, mode: "acting" }, false, { model: offered.defaultModel });
      expect(events.at(-1)).toMatchObject({ type: "done", outcome: "completed" });
      const bad = await once({ cwd, mode: "acting" }, false, { model: "nobody/no-model" });
      expect(bad.events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 180_000);
});
