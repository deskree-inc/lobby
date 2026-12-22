// Adds Lobby's hook to Antigravity's ~/.gemini/config/hooks.json, which its agent app, its editor and agy share, and
// takes it out again (ADR 0085). The file maps a hook's name to its events, so Lobby's is one member of its own, named
// lobby, and only that member's text is put in or taken out: the file may hold comments and trailing commas, and every
// other byte stays as it was. A hook named lobby that does not run Lobby's forwarder is someone else's and is left.
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { insertMember, removeMember } from "../connector/jsonc";
import {
  blank, checkedJsonc, isObject, type Json, onlyMember, readJsoncObject, writeAtomic, writeBackupOnce, writeText,
} from "../harness-file";
import { checkForwarderFolder, forwarderFor, type HookInstaller } from "./installer";

const NAME = "lobby";
const WHAT = "Antigravity's hooks file";
// None of the tool events: PreToolUse's answer says whether a tool runs, and PostToolUse's can change its result.
const EVENTS = ["SessionStart", "PreInvocation", "Stop"];
// Either forwarder's hook is Lobby's, so a file carried from one platform to another is still cleaned up.
const SUFFIXES = ['hook-forward.sh" antigravity', 'hook-forward.ps1" antigravity'];

export function antigravityInstaller(opts: { file: string; supportDir: string; platform?: NodeJS.Platform }): HookInstaller {
  const { file, supportDir } = opts;
  const platform = opts.platform ?? process.platform;
  const backup = `${file}.lobby-backup`;
  const forwarder = forwarderFor(supportDir, "antigravity", platform);
  const script = join(supportDir, forwarder.name);
  const hook: Json = Object.fromEntries(EVENTS.map((event) => [event, [{ type: "command", command: forwarder.command, timeout: 2 }]]));
  const member = `"${NAME}": ${JSON.stringify(hook)}`;

  const checked = (text: string, expected: Json) => checkedJsonc(text, expected, file, WHAT);

  async function read() {
    const current = await readJsoncObject(file, WHAT);
    if (current === undefined) return undefined;
    return { ...current, lobby: current.root && onlyMember(current.root, NAME, file, WHAT) };
  }

  // Lobby's by a command's ending alone, whatever else the hook holds: Antigravity's own /hooks may have changed it.
  function isLobbys(value: Json): boolean {
    const found = value[NAME];
    return isObject(found) && Object.values(found).some((handlers) => Array.isArray(handlers) && handlers.some((handler) =>
      isObject(handler) && typeof handler.command === "string" && SUFFIXES.some((suffix) => (handler.command as string).endsWith(suffix))));
  }

  function without(value: Json): Json {
    const kept = { ...value };
    delete kept[NAME];
    return kept;
  }

  return {
    async isInstalled() {
      const current = await read();
      if (current === undefined || !isLobbys(current.value)) return false;
      const found = current.value[NAME] as Json;
      return found.enabled !== false && EVENTS.every((event) => isLobbys({ [NAME]: { [event]: found[event] } }));
    },

    async plan() {
      checkForwarderFolder(supportDir, forwarder.folder, platform);
      return [
        `Lobby will add one hook, named lobby, in ${file}:`,
        ...EVENTS.map((event) => `  ${event}`),
        `On each of these events it runs: ${forwarder.command}`,
        "with a timeout of 2 seconds.",
        `The forwarding script is copied to ${script}.`,
        `Before the file's first change, a copy is saved as ${backup}.`,
        "Existing hooks are kept as they are, and nothing else in the file changes.",
      ].join("\n");
    },

    async install() {
      checkForwarderFolder(supportDir, forwarder.folder, platform);
      const current = await read();
      if (current?.lobby !== undefined && !isLobbys(current.value)) {
        throw new Error(`Antigravity already has a hook named lobby that is not Lobby's, so Lobby left it as it is: ${file}`);
      }
      await mkdir(supportDir, { recursive: true });
      await writeAtomic(script, forwarder.text, 0o700);
      if (current !== undefined && isDeepStrictEqual(current.value[NAME], hook)) return;

      const value = { ...current?.value, [NAME]: hook };
      let text: string;
      if (current?.root === undefined) text = `{\n  ${member}\n}\n`;
      else if (current.lobby !== undefined) text = current.text.slice(0, current.lobby.start) + member + current.text.slice(current.lobby.end);
      else text = insertMember(current.text, current.root, member);
      checked(text, value);
      if (current === undefined) await mkdir(dirname(file), { recursive: true });
      else await writeBackupOnce(backup, current.bytes);
      await writeText(file, text, current !== undefined);
    },

    async remove() {
      const current = await read();
      if (current?.root === undefined || current.lobby === undefined || !isLobbys(current.value)) return;
      const text = checked(removeMember(current.text, current.root, current.lobby), without(current.value));
      // A file that held nothing before Lobby's first change gets its own bytes back.
      if (text.replace(/\s/g, "") === "{}") {
        const original = await readFile(backup, "utf8").catch(() => undefined);
        if (original !== undefined && blank(original)) return writeText(file, original, true);
      }
      await writeText(file, text, true);
    },
  };
}
