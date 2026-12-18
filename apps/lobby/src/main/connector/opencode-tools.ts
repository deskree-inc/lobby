// OpenCode's settings file is JSONC and may hold the person's comments, so Lobby never edits it (ADR 0084). Its MCP
// server comes from a plugin file of Lobby's own instead, lobby-tools.js in OpenCode's plugins folder, whose config hook
// adds the server as OpenCode reads its settings (OpenCode 1.19.6 then lists `lobby connected`). It is a file apart
// from the hooks' lobby.js (ADR 0076), because seeing sessions and being operated are agreed to apart (ADR 0021).
// Nothing here logs, and no error carries a file's contents.
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { writeAtomic } from "../harness-file";
import type { AgentInstaller } from "./installer";

// The first line of Lobby's tools plugin. A lobby-tools.js without it is the person's, and Lobby never writes over or
// removes it.
export const OPENCODE_TOOLS_MARKER = "// Lobby's OpenCode tools plugin (ADR 0084). Lobby writes and removes this file; edits are lost.";

// A server named lobby in the person's own settings is left as it is.
export function opencodeToolsPlugin(bridgePath: string): string {
  return `${OPENCODE_TOOLS_MARKER}
// Adds one MCP server, lobby, to OpenCode's list as it starts. It runs Lobby's bridge script, which reads Lobby's address
// at each call.
const BRIDGE = ${JSON.stringify(bridgePath)};

export const LobbyTools = async () => ({
  config: async (config) => {
    if (config.mcp && config.mcp.lobby !== undefined) return;
    config.mcp = { ...(config.mcp ?? {}), lobby: { type: "local", command: [BRIDGE] } };
  },
});
`;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

// configDir: OpenCode's own folder, ~/.config/opencode or $XDG_CONFIG_HOME/opencode.
export function opencodeToolsInstaller(opts: { configDir: string; bridgePath: string }): AgentInstaller {
  const folder = join(opts.configDir, "plugins");
  const file = join(folder, "lobby-tools.js");

  // undefined for no file; false for a file that is not Lobby's.
  async function ours(): Promise<boolean | undefined> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return undefined;
      throw new Error(`Could not read OpenCode's plugin file: ${file}`);
    }
    return text.startsWith(`${OPENCODE_TOOLS_MARKER}\n`);
  }

  return {
    byHand: `Lobby could not take its plugin out of OpenCode. To take it out yourself, delete ${file}`,

    async isInstalled() {
      return (await ours()) === true;
    },

    async plan() {
      return [
        `Lobby will add one file, its tools plugin, in ${folder}:`,
        "  lobby-tools.js",
        "OpenCode loads it at its next start. It adds an MCP server named lobby to OpenCode's list, unless your settings",
        "already have one, which runs only Lobby's bridge script:",
        `  ${opts.bridgePath}`,
        "No address, port or secret is in it. No file of yours is changed. Turning the switch off deletes lobby-tools.js.",
      ].join("\n");
    },

    async install() {
      const state = await ours();
      if (state === false) throw new Error(`OpenCode already has a plugin named lobby-tools.js that is not Lobby's, so Lobby left it as it is: ${file}`);
      const text = opencodeToolsPlugin(opts.bridgePath);
      if (state === true && (await readFile(file, "utf8")) === text) return;
      await mkdir(folder, { recursive: true });
      await writeAtomic(file, text, 0o600);
    },

    async remove() {
      if ((await ours()) !== true) return;
      await rm(file, { force: true });
    },
  };
}
