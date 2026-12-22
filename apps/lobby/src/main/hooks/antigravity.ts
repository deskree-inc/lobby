// Adds Lobby's hook to Antigravity's ~/.gemini/config/hooks.json, which its agent app, its editor and agy share, and
// takes it out again (ADR 0085). The file maps a hook's name to its events, so Lobby's is one member of its own, named
// lobby, and only that member's text is put in or taken out: the file may hold comments and trailing commas, and every
// other byte stays as it was. A hook named lobby that does not run Lobby's forwarder is someone else's and is left.
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { insertMember, type JsoncMember, removeMember } from "../connector/jsonc";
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

  // A handler is Lobby's by its command's ending alone, and the hook named lobby is when it holds one.
  const runsForwarder = (handler: unknown) => isObject(handler) && typeof handler.command === "string"
    && SUFFIXES.some((suffix) => (handler.command as string).endsWith(suffix));

  function isLobbys(value: Json): boolean {
    const found = value[NAME];
    return isObject(found) && Object.values(found).some((handlers) => Array.isArray(handlers) && handlers.some(runsForwarder));
  }

  const isWhole = (found: Json) => found.enabled !== false && EVENTS.every((event) => isLobbys({ [NAME]: { [event]: found[event] } }));

  // What the person put inside Lobby's hook: everything but Lobby's handlers. undefined when that is nothing.
  function theirs(found: Json): Json | undefined {
    const kept = Object.entries(found).flatMap(([key, value]): [string, unknown][] => {
      if (!Array.isArray(value) || !value.some(runsForwarder)) return [[key, value]];
      const rest = value.filter((handler) => !runsForwarder(handler));
      return rest.length > 0 ? [[key, rest]] : [];
    });
    return kept.some(([key]) => key !== "enabled") ? Object.fromEntries(kept) : undefined;
  }

  const replaceLobby = (text: string, at: JsoncMember, found: Json) =>
    `${text.slice(0, at.start)}"${NAME}": ${JSON.stringify(found)}${text.slice(at.end)}`;

  function without(value: Json): Json {
    const kept = { ...value };
    delete kept[NAME];
    return kept;
  }

  return {
    async isInstalled() {
      const current = await read();
      if (current === undefined || !isLobbys(current.value)) return false;
      return isWhole(current.value[NAME] as Json);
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
      const found = current?.lobby === undefined ? undefined : current.value[NAME] as Json;
      const mixed = found !== undefined && theirs(found) !== undefined;
      if (mixed && !isWhole(found)) {
        throw new Error(`The hook named lobby holds hooks of your own beside Lobby's, so Lobby left it as it is. Move yours to a hook with another name, then connect again: ${file}`);
      }
      await mkdir(supportDir, { recursive: true });
      await writeAtomic(script, forwarder.text, 0o700);
      if (mixed || isDeepStrictEqual(found, hook)) return;

      const value = { ...current?.value, [NAME]: hook };
      let text: string;
      if (current?.root === undefined) text = `{\n  ${member}\n}\n`;
      else if (current.lobby !== undefined) text = replaceLobby(current.text, current.lobby, hook);
      else text = insertMember(current.text, current.root, member);
      checked(text, value);
      if (current === undefined) await mkdir(dirname(file), { recursive: true });
      else await writeBackupOnce(backup, current.bytes);
      await writeText(file, text, current !== undefined);
    },

    async remove() {
      const current = await read();
      if (current?.root === undefined || current.lobby === undefined || !isLobbys(current.value)) return;
      const rest = theirs(current.value[NAME] as Json);
      if (rest !== undefined) {
        return writeText(file, checked(replaceLobby(current.text, current.lobby, rest), { ...current.value, [NAME]: rest }), true);
      }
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
