// Opt-in live test: it runs the real, installed `claude` program's `mcp` commands, and spends no model run.
// Run it only on purpose, with LOBBY_LIVE=1 pnpm --filter lobby test installer.live
// It never touches the person's own configuration: CLAUDE_CONFIG_DIR and HOME are new temp folders, checked to
// be inside the system's temp folder, and the program is shown to read that folder before anything is added.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveProgram } from "../connectors/resolve-program";
import { writeBridge } from "./bridge";
import { claudeCodeAgentInstaller } from "./installer";
import { connectorTools } from "./tools";

const live = process.env.LOBBY_LIVE === "1";

function run(program: string, args: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(program, args, { env, cwd, timeout: 10_000 }, (error, stdout) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout: String(stdout) });
    }).stdin?.end();
  });
}

// Only the named entry's command, never the whole file: the program writes more than mcpServers into it.
async function mcpCommand(file: string, name: string): Promise<unknown> {
  const root = JSON.parse(await readFile(file, "utf8")) as { mcpServers?: Record<string, { command?: unknown }> };
  return root.mcpServers?.[name]?.command;
}

describe.skipIf(!live)("Claude Code's own mcp commands, live, in a temp configuration", () => {
  it("install adds Lobby's entry at user scope in the temp folder, and remove takes it out", async () => {
    const root = await mkdtemp(join(tmpdir(), "lobby-live-mcp-"));
    try {
      const config = join(root, "config");
      const home = join(root, "home");
      const support = join(root, "support dir");
      await mkdir(config);
      await mkdir(home);
      await mkdir(support);
      const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: config, HOME: home };

      // The guard: both folders are inside the system's temp folder, or the test fails here.
      const temp = (await realpath(tmpdir())) + sep;
      const configReal = await realpath(env.CLAUDE_CONFIG_DIR!);
      const homeReal = await realpath(env.HOME!);
      if (!configReal.startsWith(temp) || !homeReal.startsWith(temp)) {
        throw new Error("CLAUDE_CONFIG_DIR or HOME is not inside the system's temp folder");
      }

      const program = await resolveProgram("claude", env);
      if (program === null) throw new Error("The claude program was not found");

      // The program reads the temp folder: a probe written there by hand is reported at user scope. Nothing is
      // added before this holds.
      const claudeJson = join(config, ".claude.json");
      await writeFile(claudeJson, JSON.stringify({ mcpServers: { "lobby-live-probe": { type: "stdio", command: "/usr/bin/true" } } }), { mode: 0o600 });
      const probe = await run(program, ["mcp", "get", "lobby-live-probe"], env, support);
      const probeLines = probe.stdout.split("\n").map((line) => line.trim());
      if (probe.code !== 0 || !probeLines.some((line) => line.startsWith("Scope: User config"))
        || !probeLines.includes("Command: /usr/bin/true")) {
        throw new Error("The claude program did not report the temp folder's probe entry at user scope");
      }

      const bridgePath = await writeBridge(support, connectorTools());
      const installer = claudeCodeAgentInstaller({ program: async () => program, env, bridgePath });
      console.log(`plan:\n${(await installer.plan()).replaceAll(root, "<temp>").replaceAll(program, "<claude>")}`);

      await installer.install();
      expect(await installer.isInstalled()).toBe(true);
      expect(await mcpCommand(claudeJson, "lobby")).toBe(bridgePath);
      console.log("after install: isInstalled true, mcpServers.lobby.command is the bridge's path");

      await installer.remove();
      expect(await installer.isInstalled()).toBe(false);
      expect(await mcpCommand(claudeJson, "lobby")).toBeUndefined();
      expect(await mcpCommand(claudeJson, "lobby-live-probe")).toBe("/usr/bin/true");
      console.log("after remove: isInstalled false, lobby-live-probe still there");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
