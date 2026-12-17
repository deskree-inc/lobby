// Adds Lobby's hooks to a harness's settings file and takes them out again. Each hook runs the forwarding
// script with only the harness's id on its command line, so the harness file holds no address of Lobby's.
// Nothing here logs, and no error carries a file's contents.
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, win32 } from "node:path";
import type { HookTarget } from "./targets";

export interface HookInstaller {
  isInstalled(): Promise<boolean>;
  plan(): Promise<string>;      // human-readable text of exactly what will be added, shown before the person agrees
  install(): Promise<void>;     // idempotent
  remove(): Promise<void>;      // idempotent
}

// Byte for byte resources/hook-forward.sh, which the script tests run. Embedded because a path relative to
// this module does not survive bundling into out/main/.
const SCRIPT = [
  "#!/bin/sh",
  'CONF="$(dirname "$0")/ingest-$1.conf"',
  '[ -r "$CONF" ] || exit 0',
  "curl -q -s -m 1 --noproxy '*' -K \"$CONF\" -X POST -H 'content-type: application/json' --data-binary @- >/dev/null 2>&1",
  "exit 0",
].join("\n") + "\n";

// Byte for byte resources/hook-forward.ps1, the forwarder on Windows, where there is no /bin/sh to count on: Claude Code
// runs a hook's command in Git Bash, or in PowerShell when Git Bash is missing, and both start powershell.exe.
const SCRIPT_WINDOWS = [
  "# Lobby's hook forwarder for Windows, the twin of hook-forward.sh. It sends the hook's standard input, as bytes, to",
  "# the address in ingest-<harness>.conf beside it, with no proxy and a 1 second limit, and always exits 0.",
  "param([string]$Harness)",
  "try {",
  "  if ($Harness -cnotmatch '^[a-z0-9-]+$') { exit 0 }",
  "  $conf = Join-Path $PSScriptRoot \"ingest-$Harness.conf\"",
  "  if (-not (Test-Path -LiteralPath $conf -PathType Leaf)) { exit 0 }",
  "  $line = [System.IO.File]::ReadAllLines($conf)[0]",
  "  if ($line -cnotmatch '^url = \"(http://127\\.0\\.0\\.1:[0-9]{1,5}/[A-Za-z0-9/_-]+)\"$') { exit 0 }",
  "  $url = $Matches[1]",
  "  $body = New-Object System.IO.MemoryStream",
  "  [Console]::OpenStandardInput().CopyTo($body)",
  "  $bytes = $body.ToArray()",
  "  $request = [System.Net.HttpWebRequest]::Create($url)",
  "  $request.Method = 'POST'",
  "  $request.ContentType = 'application/json'",
  "  $request.Proxy = $null",
  "  $request.Timeout = 1000",
  "  $request.ReadWriteTimeout = 1000",
  "  $request.ContentLength = $bytes.Length",
  "  $stream = $request.GetRequestStream()",
  "  $stream.Write($bytes, 0, $bytes.Length)",
  "  $stream.Close()",
  "  $request.GetResponse().Close()",
  "} catch {",
  "}",
  "exit 0",
].join("\n") + "\n";

// The folder is pasted inside double quotes in a command /bin/sh runs: these would end the quotes or expand.
const UNSAFE_IN_QUOTES = /["`$\\\u0000-\u001f]/;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

// The forwarder and the command a hook runs, for a platform. On Windows the folder is written with forward slashes,
// which PowerShell takes and which Git Bash leaves as they are (it would eat backslashes), and the command names
// powershell.exe, which both shells find on the PATH.
export function forwarderFor(supportDir: string, harness: string, platform: NodeJS.Platform = process.platform): { name: string; text: string; folder: string; command: string } {
  if (platform !== "win32") {
    return { name: "hook-forward.sh", text: SCRIPT, folder: supportDir, command: `/bin/sh "${posix.join(supportDir, "hook-forward.sh")}" ${harness}` };
  }
  const folder = supportDir.replaceAll("\\", "/");
  return {
    name: "hook-forward.ps1", text: SCRIPT_WINDOWS, folder,
    command: `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${folder}/hook-forward.ps1" ${harness}`,
  };
}

export function hookInstaller(opts: { target: HookTarget; supportDir: string; platform?: NodeJS.Platform }): HookInstaller {
  const { target, supportDir } = opts;
  const platform = opts.platform ?? process.platform;
  const file = target.filePath;
  const backup = `${file}.lobby-backup`;
  const forwarder = forwarderFor(supportDir, target.harness, platform);
  const script = join(supportDir, forwarder.name);
  const command = forwarder.command;
  // Either forwarder's entry is Lobby's, so a settings file carried from one platform to another is still cleaned up.
  const suffixes = [`hook-forward.sh" ${target.harness}`, `hook-forward.ps1" ${target.harness}`];
  // Cursor's file lists handlers straight under each event, with "version": 1 beside "hooks".
  const flat = target.format === "flat";

  function checkSupportDir(): void {
    const absolute = platform === "win32" ? win32.isAbsolute(supportDir) : isAbsolute(supportDir);
    if (!absolute) throw new Error(`Lobby's support folder is not an absolute path: ${supportDir}`);
    if (UNSAFE_IN_QUOTES.test(forwarder.folder)) {
      throw new Error("Lobby's support folder holds a quote, backquote, dollar sign, backslash or control character");
    }
  }

  // An entry is Lobby's by its command's ending alone, whatever its type or folder.
  function isLobbys(handler: unknown): boolean {
    if (!isObject(handler) || !Object.hasOwn(handler, "command")) return false;
    return typeof handler.command === "string" && suffixes.some((suffix) => (handler.command as string).endsWith(suffix));
  }

  function holdsLobbys(groups: unknown): boolean {
    if (flat) return Array.isArray(groups) && groups.some(isLobbys);
    return Array.isArray(groups) && groups.some((group) =>
      isObject(group) && Object.hasOwn(group, "hooks") && Array.isArray(group.hooks) && group.hooks.some(isLobbys));
  }

  function lobbyGroup(event: HookTarget["events"][number]): Json {
    // Cursor runs every hook of an event and waits for none it need not; it has no async field.
    if (flat) return { command, timeout: 2 };
    const handler = { type: "command", command, timeout: 2, async: true };
    return event.matcher === undefined ? { hooks: [handler] } : { matcher: event.matcher, hooks: [handler] };
  }

  // undefined for a missing file. The bytes are kept for the backup.
  async function read(): Promise<{ bytes: Buffer; root: Json } | undefined> {
    let bytes: Buffer;
    try {
      bytes = await readFile(file);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return undefined;
      throw new Error(`Could not read the hook settings file: ${file}`);
    }
    const invalid = () => new Error(`The hook settings file is not a valid JSON object: ${file}`);
    let root: unknown;
    try {
      root = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw invalid();
    }
    if (!isObject(root)) throw invalid();
    return { bytes, root };
  }

  // What the backup says about keys that were there before Lobby's first change; nothing if it is unreadable.
  async function readBackup(): Promise<Json | undefined> {
    try {
      const root: unknown = JSON.parse(await readFile(backup, "utf8"));
      return isObject(root) ? root : undefined;
    } catch {
      return undefined;
    }
  }

  // Through a new temp file in the same folder and a rename, so a crash never leaves a half-written file.
  async function write(path: string, content: string, mode: number): Promise<void> {
    const temp = join(dirname(path), `.${basename(path)}.${randomBytes(8).toString("hex")}.tmp`);
    const handle = await open(temp, "wx", mode);
    try {
      await handle.writeFile(content, "utf8");
      await handle.chmod(mode);
      await handle.sync();
    } catch (error) {
      await handle.close();
      await rm(temp, { force: true });
      throw error;
    }
    await handle.close();
    try {
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  // A symlinked file is rewritten where it points, so the link stays a link.
  async function writeSettings(root: Json, existed: boolean): Promise<void> {
    const text = `${JSON.stringify(root, null, 2)}\n`;
    if (!existed) return write(file, text, 0o600);
    const real = await realpath(file);
    return write(real, text, (await stat(real)).mode & 0o777);
  }

  // First time only: an existing backup is the file as it was before Lobby ever changed it.
  async function writeBackup(bytes: Buffer): Promise<void> {
    let handle;
    try {
      handle = await open(backup, "wx", 0o600);
    } catch (error) {
      if (errorCode(error) === "EEXIST") return;
      throw error;
    }
    try {
      await handle.writeFile(bytes);
      await handle.chmod(0o600);
      await handle.sync();
    } catch (error) {
      await handle.close();
      await rm(backup, { force: true });
      throw error;
    }
    await handle.close();
  }

  return {
    async isInstalled() {
      const current = await read();
      if (current === undefined) return false;
      const hooks = current.root.hooks;
      if (!Object.hasOwn(current.root, "hooks") || !isObject(hooks)) return false;
      return target.events.every((event) => Object.hasOwn(hooks, event.name) && holdsLobbys(hooks[event.name]));
    },

    async plan() {
      checkSupportDir();
      const events = target.events.map((event) =>
        event.matcher === undefined ? `  ${event.name}` : `  ${event.name} (matcher: ${event.matcher})`);
      return [
        `Lobby will add one hook to each of these events in ${file}:`,
        ...events,
        `Each hook runs: ${command}`,
        flat ? "with a timeout of 2 seconds." : "with a timeout of 2 seconds, in the background (async).",
        `The forwarding script is copied to ${script}.`,
        `Before the file's first change, a copy is saved as ${backup}.`,
        "Existing hooks are kept as they are, and nothing else in the file changes.",
      ].join("\n");
    },

    async install() {
      checkSupportDir();
      const current = await read();
      const root = current?.root ?? (flat ? { version: 1 } : {});
      if (flat && Object.hasOwn(root, "version") && root.version !== 1) {
        throw new Error(`The hook settings file has a version Lobby does not know: ${file}`);
      }
      const hasHooks = Object.hasOwn(root, "hooks");
      if (hasHooks && !isObject(root.hooks)) throw new Error(`The hooks in the settings file are not an object: ${file}`);
      for (const event of target.events) {
        if (hasHooks && Object.hasOwn(root.hooks as Json, event.name) && !Array.isArray((root.hooks as Json)[event.name])) {
          throw new Error(`The ${event.name} hooks in the settings file are not a list: ${file}`);
        }
      }
      if (current === undefined) {
        const parent = await stat(dirname(file)).catch(() => undefined);
        if (!parent?.isDirectory()) throw new Error(`The folder for the hook settings file does not exist: ${file}`);
      }

      await mkdir(supportDir, { recursive: true });
      await write(script, forwarder.text, 0o700);

      if (!hasHooks) root.hooks = {};
      const hooks = root.hooks as Json;
      let added = false;
      for (const event of target.events) {
        const has = Object.hasOwn(hooks, event.name);
        if (has && holdsLobbys(hooks[event.name])) continue;
        if (!has) hooks[event.name] = [];
        (hooks[event.name] as unknown[]).push(lobbyGroup(event));
        added = true;
      }
      if (!added) return;
      // A file Cursor already reads without "version" is left without it, so remove gives it back as it was.

      if (current !== undefined) await writeBackup(current.bytes);
      await writeSettings(root, current !== undefined);
    },

    async remove() {
      const current = await read();
      if (current === undefined) return;
      const { root } = current;
      const hooks = root.hooks;
      if (!Object.hasOwn(root, "hooks") || !isObject(hooks)) return;

      let changed = false;
      let removedKey = false;
      let before: Json | undefined | null = null;
      for (const name of Object.keys(hooks)) {
        const groups = hooks[name];
        if (!Array.isArray(groups)) continue;
        let removedGroup = false;
        for (let i = groups.length - 1; i >= 0; i--) {
          const group: unknown = groups[i];
          if (flat) {
            if (!isLobbys(group)) continue;
            changed = true;
            groups.splice(i, 1);
            removedGroup = true;
            continue;
          }
          if (!isObject(group) || !Object.hasOwn(group, "hooks") || !Array.isArray(group.hooks)) continue;
          const kept = group.hooks.filter((handler) => !isLobbys(handler));
          if (kept.length === group.hooks.length) continue;
          changed = true;
          if (kept.length > 0) {
            group.hooks = kept;
          } else {
            groups.splice(i, 1);
            removedGroup = true;
          }
        }
        if (!removedGroup || groups.length > 0) continue;
        // An array this call emptied goes, unless it was already there, empty or not, before Lobby's first change.
        if (before === null) before = await readBackup();
        const keep = before !== undefined && isObject(before.hooks) && Object.hasOwn(before.hooks, name);
        if (!keep) {
          delete hooks[name];
          removedKey = true;
        }
      }
      if (!changed) return;
      if (removedKey && Object.keys(hooks).length === 0) {
        if (before === null) before = await readBackup();
        if (!(before !== undefined && Object.hasOwn(before, "hooks"))) delete root.hooks;
      }
      await writeSettings(root, true);
    },
  };
}
