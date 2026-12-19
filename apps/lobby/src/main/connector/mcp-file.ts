// Adds Lobby's entry to a harness's own JSON file of MCP servers, {"mcpServers": {"<name>": {...}}}, and takes it out
// again, for a harness with no command that adds one (ADR 0084): Grok Build's ~/.cursor/mcp.json, read by its desktop
// app and its terminal agent, and Antigravity's ~/.gemini/config/mcp_config.json, read by its agent app, its editor and
// agy. Neither asks the person to approve a server in that file. The file may hold comments and trailing commas
// (JSONC), so Lobby puts in and takes out only the text of its own member, and every other byte stays as it was. The
// file is written as the hook settings are (harness-file.ts): a backup before Lobby's first change, a temp file and a
// rename, a symlink kept a link. A file that is not UTF-8, starts with a byte order mark, is not valid JSONC, or names
// mcpServers or lobby twice is never written. A file of only white space, none at all included, counts as {} and gets
// its own bytes back when remove leaves nothing but {}; a file Lobby made is left as {}. An entry is Lobby's when it
// is named lobby and its command is the bridge's path; any other lobby is left as it is.
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isObject, type Json, readBackup, readBytes, writeBackupOnce, writeText } from "../harness-file";
import type { AgentInstaller } from "./installer";
import { insertMember, type JsoncMember, type JsoncObject, parseJsonc, removeMember } from "./jsonc";

const NAME = "lobby";
const SERVERS = "mcpServers";

const blank = (text: string) => text.trim() === "";

// name: the harness as the person knows it. entry: Lobby's server as that harness writes one.
export function mcpFileInstaller(opts: { name: string; file: string; entry: Json & { command: string } }): AgentInstaller {
  const { name, file, entry } = opts;
  const backup = `${file}.lobby-backup`;
  const member = `"${NAME}": ${JSON.stringify(entry)}`;
  const invalid = `${name}'s MCP file is not valid JSON, so Lobby left it as it is: ${file}`;

  // root: undefined when the file is empty. servers: its mcpServers member, inside root, and the lobby member in that.
  async function read(): Promise<{
    bytes: Buffer;
    text: string;
    value: Json;
    root?: JsoncObject;
    servers?: { root: JsoncObject; member: JsoncMember; object: JsoncObject; lobby?: JsoncMember };
  } | undefined> {
    const bytes = await readBytes(file, `Could not read ${name}'s MCP file: ${file}`);
    if (bytes === undefined) return undefined;
    const text = bytes.toString("utf8");
    // Decoding replaces each byte that is not UTF-8, so writing the text back would change it.
    if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error(`${name}'s MCP file is not UTF-8 text, so Lobby left it as it is: ${file}`);
    if (text.startsWith("\uFEFF")) throw new Error(`${name}'s MCP file starts with a byte order mark, so Lobby left it as it is: ${file}`);
    // A file of nothing but white space is an empty one: Antigravity makes its file with no bytes in it.
    if (blank(text)) return { bytes, text, value: {} };
    let parsed: ReturnType<typeof parseJsonc>;
    try {
      parsed = parseJsonc(text);
    } catch {
      throw new Error(invalid);
    }
    const { value, root } = parsed;
    if (!isObject(value) || root === undefined) throw new Error(invalid);
    const servers = only(root, SERVERS);
    if (servers === undefined) return { bytes, text, value, root };
    if (servers.object === undefined) {
      throw new Error(`The MCP servers in ${name}'s MCP file are not an object, so Lobby left it as it is: ${file}`);
    }
    return { bytes, text, value, root, servers: { root, member: servers, object: servers.object, lobby: only(servers.object, NAME) } };
  }

  function only(object: JsoncObject, key: string): JsoncMember | undefined {
    const found = object.members.filter((m) => m.key === key);
    if (found.length > 1) throw new Error(`${name}'s MCP file names ${key} twice, so Lobby left it as it is: ${file}`);
    return found[0];
  }

  const isLobbys = (value: Json) => {
    const found = value[SERVERS];
    return isObject(found) && isObject(found[NAME]) && found[NAME].command === entry.command;
  };

  // The text about to be written must read back as `expected`, or nothing is written.
  function checked(text: string, expected: Json): string {
    let value: unknown;
    try {
      value = parseJsonc(text).value;
    } catch {
      value = undefined;
    }
    if (!isDeepStrictEqual(value, expected)) {
      throw new Error(`Lobby could not change only its own entry in ${name}'s MCP file, so it left it as it is: ${file}`);
    }
    return text;
  }

  return {
    byHand: `Lobby could not take its entry out of ${name}. To take it out yourself, delete the server named lobby from ${file}`,

    async plan() {
      return [
        `Lobby will add one MCP server, named lobby, in ${file}:`,
        "",
        `  ${member}`,
        "",
        "The entry holds only the path of Lobby's bridge script. No address, port or secret is in it.",
        `Before the file's first change, a copy is saved as ${backup}.`,
        "Your other MCP servers are kept as they are, and nothing else in the file changes.",
      ].join("\n");
    },

    async install() {
      const current = await read();
      if (current !== undefined && isLobbys(current.value)) return;
      if (current?.servers?.lobby !== undefined) {
        throw new Error(`${name} already has an MCP server named lobby that is not Lobby's, so Lobby left it as it is.`);
      }
      let text: string;
      if (current?.root === undefined) text = `{\n  "${SERVERS}": {\n    ${member}\n  }\n}\n`;
      else if (current.servers !== undefined) text = insertMember(current.text, current.servers.object, member);
      else text = insertMember(current.text, current.root, `"${SERVERS}": {${member}}`);
      const value = current?.value ?? {};
      checked(text, { ...value, [SERVERS]: { ...(value[SERVERS] as Json | undefined), [NAME]: JSON.parse(JSON.stringify(entry)) } });
      if (current === undefined) {
        await mkdir(dirname(file), { recursive: true });
      } else {
        await writeBackupOnce(backup, current.bytes);
      }
      await writeText(file, text, current !== undefined);
    },

    async remove() {
      const current = await read();
      const servers = current?.servers;
      const lobby = servers?.lobby;
      if (current === undefined || servers === undefined || lobby === undefined || !isLobbys(current.value)) return;
      const { text, value } = current;
      const { object } = servers;
      const kept = { ...(value[SERVERS] as Json) };
      delete kept[NAME];
      const expected: Json = { ...value, [SERVERS]: kept };
      // A list this call empties goes, unless it was already there, empty or not, before Lobby's first change. One that
      // still holds a comment of the person's stays.
      const after = lobby.comma === undefined ? lobby.end : lobby.comma + 1;
      const emptied = object.members.length === 1 && (text.slice(object.open + 1, lobby.start) + text.slice(after, object.close)).trim() === "";
      if (emptied) {
        const before = await readBackup(backup, (t) => parseJsonc(t).value);
        if (!(before !== undefined && Object.hasOwn(before, SERVERS))) {
          delete expected[SERVERS];
          const removed = checked(removeMember(text, servers.root, servers.member), expected);
          if (removed.replace(/\s/g, "") === "{}") {
            const original = await readFile(backup, "utf8").catch(() => undefined);
            if (original !== undefined && blank(original)) return writeText(file, original, true);
          }
          return writeText(file, removed, true);
        }
      }
      await writeText(file, checked(removeMember(text, object, lobby), expected), true);
    },
  };
}
