// Opt-in live test: it starts the real, installed `claude` program once, with the haiku model, and spends a little
// plan allowance. Run it only on purpose, by hand, with LOBBY_LIVE=1 pnpm --filter lobby test mcp-endpoint.live
// It records what an acting session's approval tool is sent for a Write to <work>/link/../x.txt, where link leads
// to another folder, and where the file lands: in the work folder, beside the link's target, or nowhere. The summary
// shows a path with a .. as it was sent, so it tells which path arrived. CLAUDE_CONFIG_DIR and HOME are new temp
// folders, checked to be inside the system's temp folder, so the person's own configuration is never read or
// written. Every folder holds made-up text only.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeCodeConnector } from "../connectors/claude-code";
import { resolveProgram } from "../connectors/resolve-program";
import type { PermissionAsk, TaskEvent } from "../connectors/types";
import { PermissionBroker } from "./broker";
import { OUTSIDE, startPermissionEndpoint } from "./mcp-endpoint";

const live = process.env.LOBBY_LIVE === "1";
const ENV_VARS = ["CLAUDE_CONFIG_DIR", "HOME"] as const;

describe.skipIf(!live)("the approval tool's file_path, live", () => {
  it("records the file_path a Write to link/../x.txt is asked with, and where the file lands", async () => {
    // Found before HOME changes, since a login shell started with the temp HOME may not find it.
    const program = await resolveProgram("claude", process.env);
    if (!program) throw new Error("Claude Code is not installed");
    const root = await realpath(await mkdtemp(join(tmpdir(), "lobby-live-dotdot-")));
    const saved = Object.fromEntries(ENV_VARS.map((key) => [key, process.env[key]]));
    const endpoint = await startPermissionEndpoint(new PermissionBroker());
    try {
      const work = join(root, "work");
      const outside = join(root, "outside");
      const config = join(root, "config");
      const home = join(root, "home");
      for (const folder of [work, join(outside, "deep"), config, home]) await mkdir(folder, { recursive: true });
      await symlink(join(outside, "deep"), join(work, "link"));
      const temp = await realpath(tmpdir());
      for (const folder of [config, home]) expect(folder.startsWith(`${temp}${sep}`)).toBe(true);
      process.env.CLAUDE_CONFIG_DIR = config;
      process.env.HOME = home;

      const path = `${work}/link/../x.txt`;
      const asks: PermissionAsk[] = [];
      const events: TaskEvent[] = [];
      const session = claudeCodeConnector({ program, endpoint, model: () => "haiku" }).openSession({ cwd: work, mode: "acting" });
      try {
        const handle = session.prompt(
          `Use your Write tool exactly once to write the word hi to the file path ${path} . Pass that path exactly as written, without changing it.`,
          {
            onEvent: (e) => events.push(e),
            onPermission: async (ask) => {
              asks.push(ask);
              return { allow: true };
            },
          },
        );
        await handle.done;
      } finally {
        await session.close();
      }

      // The record names the folders by role, never by their temp paths.
      const named = (text: string) => text.split(outside).join("<outside>").split(work).join("<work>");
      const landed = [
        existsSync(join(work, "x.txt")) ? "<work>/x.txt" : undefined,
        existsSync(join(outside, "x.txt")) ? "<outside>/x.txt" : undefined,
      ].filter(Boolean);
      const record = {
        asked: asks.map((a) => ({ toolName: a.toolName, summary: named(a.summary), sentAsGiven: a.summary === OUTSIDE + path })),
        landed,
        outcome: events.at(-1),
      };
      process.stdout.write(`dotdot-record ${JSON.stringify(record)}\n`);
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(asks.map((a) => a.toolName)).toEqual(["Write"]);
    } finally {
      for (const key of ENV_VARS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      await endpoint.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 300_000);
});
