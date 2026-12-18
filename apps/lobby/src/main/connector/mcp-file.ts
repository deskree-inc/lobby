// Adds Lobby's entry to a harness's own JSON file of MCP servers, {"mcpServers": {"<name>": {...}}}, and takes it out
// again, for a harness with no command that adds one (ADR 0084): Grok Build's ~/.cursor/mcp.json, read by its desktop
// app and its terminal agent, and Antigravity's ~/.gemini/config/mcp_config.json, read by its agent app, its editor and
// agy. Neither asks the person to approve a server in that file. The file is changed as the hook settings are
// (harness-file.ts): a backup before Lobby's first change, a temp file and a rename, a symlink kept a link. A file that
// is not plain JSON, as one with comments, is never written. An entry is Lobby's when it is named lobby and its command
// is the bridge's path; any other lobby is left as it is.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { isObject, type Json, readBackup, readJsonObject, writeBackupOnce, writeJsonObject } from "../harness-file";
import type { AgentInstaller } from "./installer";

const NAME = "lobby";
const SERVERS = "mcpServers";

// name: the harness as the person knows it. entry: Lobby's server as that harness writes one.
export function mcpFileInstaller(opts: { name: string; file: string; entry: Json & { command: string } }): AgentInstaller {
  const { name, file, entry } = opts;
  const backup = `${file}.lobby-backup`;

  // A file of nothing but white space is an empty one: Antigravity makes its file with no bytes in it.
  const read = () => readJsonObject(file, {
    unreadable: `Could not read ${name}'s MCP file: ${file}`,
    invalid: `${name}'s MCP file holds comments or is not valid JSON, so Lobby left it as it is: ${file}`,
  }, true);

  function servers(root: Json): Json | undefined {
    if (!Object.hasOwn(root, SERVERS)) return undefined;
    if (!isObject(root[SERVERS])) throw new Error(`The MCP servers in ${name}'s MCP file are not an object, so Lobby left it as it is: ${file}`);
    return root[SERVERS];
  }

  const isLobbys = (found: Json | undefined) =>
    found !== undefined && Object.hasOwn(found, NAME) && isObject(found[NAME]) && found[NAME].command === entry.command;

  return {
    byHand: `Lobby could not take its entry out of ${name}. To take it out yourself, delete the server named lobby from ${file}`,

    async isInstalled() {
      const current = await read();
      return current !== undefined && isLobbys(servers(current.root));
    },

    async plan() {
      return [
        `Lobby will add one MCP server, named lobby, in ${file}:`,
        "",
        `  "${NAME}": ${JSON.stringify(entry)}`,
        "",
        "The entry holds only the path of Lobby's bridge script. No address, port or secret is in it.",
        `Before the file's first change, a copy is saved as ${backup}.`,
        "Your other MCP servers are kept as they are, and nothing else in the file changes.",
      ].join("\n");
    },

    async install() {
      const current = await read();
      const root = current?.root ?? {};
      const found = servers(root);
      if (isLobbys(found)) return;
      if (found !== undefined && Object.hasOwn(found, NAME)) {
        throw new Error(`${name} already has an MCP server named lobby that is not Lobby's, so Lobby left it as it is.`);
      }
      root[SERVERS] = { ...found, [NAME]: entry };
      if (current === undefined) {
        await mkdir(dirname(file), { recursive: true });
      } else {
        await writeBackupOnce(backup, current.bytes);
      }
      await writeJsonObject(file, root, current !== undefined);
    },

    async remove() {
      const current = await read();
      if (current === undefined) return;
      const { root } = current;
      const found = servers(root);
      if (found === undefined || !isLobbys(found)) return;
      delete found[NAME];
      // A list this call emptied goes, unless it was already there, empty or not, before Lobby's first change.
      if (Object.keys(found).length === 0) {
        const before = await readBackup(backup);
        if (!(before !== undefined && Object.hasOwn(before, SERVERS))) delete root[SERVERS];
      }
      await writeJsonObject(file, root, true);
    },
  };
}
