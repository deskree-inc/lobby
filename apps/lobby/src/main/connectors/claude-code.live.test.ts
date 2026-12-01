// Opt-in live test: it starts the real, installed `claude` program and spends plan allowance.
// Run it only on purpose, with LOBBY_LIVE=1 pnpm --filter lobby test claude-code.live
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PermissionBroker } from "../permissions/broker";
import { startPermissionEndpoint } from "../permissions/mcp-endpoint";
import { claudeCodeConnector } from "./claude-code";
import type { ConnectorSession, TaskEvent } from "./types";

async function turn(session: ConnectorSession, text: string): Promise<TaskEvent[]> {
  const events: TaskEvent[] = [];
  const handle = session.prompt(text, {
    onEvent: (e) => events.push(e),
    onPermission: async () => ({ allow: false }),
  });
  await handle.done;
  return events;
}

describe.skipIf(process.env.LOBBY_LIVE !== "1")("Claude Code, live", () => {
  it("a read-only session in a temp folder answers two prompts, each ending done completed", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "lobby-live-"));
    const endpoint = await startPermissionEndpoint(new PermissionBroker());
    const session = claudeCodeConnector({ endpoint, model: () => "sonnet" }).openSession({ cwd, mode: "read-only" });
    try {
      const first = await turn(session, "Reply with the single word: ready");
      expect(first.at(-1)).toEqual({ type: "done", outcome: "completed" });
      const second = await turn(session, "Reply with the single word: again");
      expect(second.at(-1)).toEqual({ type: "done", outcome: "completed" });
    } finally {
      await session.close();
      await endpoint.close();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 300_000);
});
