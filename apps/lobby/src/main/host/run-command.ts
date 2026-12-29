// Direct commands (decisions 1, 24 and 27, ADRs 0024 and 0034). A command runs only while the microapp's `commands`
// switch is on, and only after the person said Run once or Always in Lobby's dialog (ask-window.ts): Lobby's own
// sentence, then the microapp's purpose after "It says:", then, only when Always is offered, the program and each
// argument folded under "Show command" (the product owner's decision of 2026-12-09, issue #281, amending ADR 0038).
// A command is started as a program with its arguments, never through a shell, with only the variables named in env, and its
// output and time are capped. Each command is the leader of a process group of its own, so ending it ends what it
// started in the background too. Nothing of its output, and none of its arguments, is written anywhere but
// always-run.json's remembered argv.
// Run once runs in the microapp's own work folder. A command the person chose to always run runs, that first time and
// every time after, in a new, empty folder Lobby makes for that run outside every folder the microapp can write, and
// removes after: nothing the microapp left anywhere can change what the remembered command does (ADR 0034).
// On Windows a command for git or gh is given the installed program's full path before any of this (windows-command.ts,
// ADR 0109).
import { spawn, type ChildProcess } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, normalize, parse, resolve, sep } from "node:path";
import { writePrivate } from "../private-file";
import type { Grants } from "../microapps/grants";
import { isPlainObject } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import { endTree } from "../platform";
import { windowsCommand } from "./windows-command";

export type CommandAnswer = "dont-run" | "run-once" | "always";
export interface RememberedCommand { argv: string[]; cwd: string; since: number }
export type CommandResult = { ok: true; code: number; stdout: string; stderr: string; truncated: boolean } | { ok: false; reason: string };
export interface CommandOpts { timeoutMs?: number; purpose?: string }
export interface DirectCommands {
  run(id: string, argv: string[], opts?: CommandOpts): Promise<CommandResult>;
  remembered(id: string): RememberedCommand[];
  forget(id: string, argv: string[]): Promise<void>;
  forgetAll(id: string): Promise<void>;
  stopAll(id: string): void;
}

const FILE = "always-run.json";

const WINDOWS = process.platform === "win32";

// No reason names the program, an argument, a path or any output. (windows-command.ts has two of its own, which name git
// or gh and nothing the microapp gave.)
const NOT_VALID = "This command is not valid.";
const OFF = "Direct commands are switched off for this microapp.";
const DECLINED = "The person chose not to run this command.";
const NOT_STARTED = "The command could not start.";
const ENDED = "The command was ended before it finished.";
const REMOVING = "This microapp is being removed.";

// At most this many arguments after the program, and this many characters in the program and in each argument.
const MAX_ARGS = 64;
const MAX_ARG_LENGTH = 1000;
// The microapp's words on what a command is for: one line of at most this many characters.
const MAX_PURPOSE_LENGTH = 120;

// A bound on how much a command may be, so the person can still read all of it in the dialog: its text (commandDialog,
// after escaping) is at most this many bytes and this many rows, each line counted as the rows it takes wrapped at
// DIALOG_ROW_CHARS columns. A character below U+0080 is one column and any other two, as wide characters (CJK,
// fullwidth forms, emoji) are: that over-counts accented Latin, which only refuses earlier. A longer command is
// refused before it is asked about. Lobby's dialog scrolls a long command, so this is a limit on length, not on
// what fits on screen.
export const DIALOG_MAX_BYTES = 4 * 1024;
export const DIALOG_MAX_ROWS = 40;
export const DIALOG_ROW_CHARS = 40;

// Each remembered command with the install of the microapp it was remembered for, and the device and inode of
// the program it ran then: a program replaced on disk since is asked about again.
type Stored = RememberedCommand & { install: string; program: string };
type Store = Map<string, Stored[]>;

// One running command, until its run resolves.
type Running = { id: string; stop(): void };

function isArgv(argv: unknown): argv is string[] {
  if (!Array.isArray(argv) || argv.length === 0 || argv.length > MAX_ARGS + 1) return false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg: unknown = argv[i];
    if (typeof arg !== "string" || arg.includes("\0") || arg.length > MAX_ARG_LENGTH) return false;
  }
  return true;
}

function isOpts(opts: unknown): opts is CommandOpts | undefined {
  if (opts === undefined) return true;
  if (!isPlainObject(opts)) return false;
  const { timeoutMs, purpose } = opts;
  const timeOk = timeoutMs === undefined || (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0);
  const purposeOk = purpose === undefined
    || (typeof purpose === "string" && purpose.trim() !== "" && purpose.length <= MAX_PURPOSE_LENGTH && !/[\r\n\u2028\u2029]/u.test(purpose));
  return timeOk && purposeOk;
}

const sameArgv = (a: string[], b: string[]) => a.length === b.length && a.every((arg, i) => arg === b[i]);

// The file's entries, ids not installed included. A file that is missing, cannot be read or is not that shape
// remembers nothing, so every command asks.
function read(dir: string): Store {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dir, FILE), "utf8"));
    if (!isPlainObject(raw)) return new Map();
    const store: Store = new Map();
    for (const [id, list] of Object.entries(raw)) {
      if (!Array.isArray(list)) return new Map();
      const entries: Stored[] = [];
      for (const entry of list) {
        if (!isPlainObject(entry) || !isArgv(entry.argv) || typeof entry.cwd !== "string" || typeof entry.install !== "string"
          || typeof entry.program !== "string" || typeof entry.since !== "number" || !Number.isFinite(entry.since)) return new Map();
        entries.push({ argv: [...entry.argv], cwd: entry.cwd, since: entry.since, install: entry.install, program: entry.program });
      }
      store.set(id, entries);
    }
    return store;
  } catch {
    return new Map();
  }
}

// Only argv, cwd, since, install and program of each remembered command.
function write(dir: string, store: Store): Promise<void> {
  const json = Object.fromEntries([...store].map(([id, list]) => [id, list.map(({ argv, cwd, since, install, program }) => ({ argv, cwd, since, install, program }))]));
  return writePrivate(dir, FILE, `${JSON.stringify(json, null, 2)}\n`);
}

// Ends the command and every process still in its group. A group that is already gone is not an error.
function endGroup(child: ChildProcess): void {
  const { pid } = child;
  if (pid === undefined) return;
  endTree(pid);
}

// Why Always is not offered for a command, or undefined when it is. A remembered command runs in a new, empty folder,
// so what is left to guard is what it reaches by name: Always is offered only for an absolute program reached through
// no folder or link the microapp can write, with no argument that names a folder the microapp can write, and only
// while no folder the microapp can write holds the home folder's settings (its hidden folders and Library), which
// programs read without being told. Asked at every run, so a change after Always was chosen is caught at the next run.
// A shell or an interpreter may be remembered: what it runs is its arguments, which the person read in the dialog.
export const NOT_OFFERED = "this version of Lobby does not offer it";
const NOT_FULL_PATH = "the program is not given by its full path";
const CHANGEABLE = "the program is in a folder the microapp can change";
const NAMES_WRITABLE = "an argument names a folder the microapp can change";
const HOME_WRITABLE = "the microapp can change the settings programs read from your home folder";

// The one switch for Always. On since ADR 0034; tests turn it off to pin the shape without it.
const OFFER_ALWAYS = true;

// A folder the microapp can write that is the home folder, holds it, or lies in one of the home folder's hidden folders
// or its Library: programs read their settings from there without being told. On Windows its AppData takes Library's
// place, and PowerShell reads its profile from a folder of its own in Documents (which may sit in OneDrive).
function holdsSettings(folder: string, home: string): boolean {
  if (folder === home || home.startsWith(folder + sep)) return true;
  if (!folder.startsWith(home + sep)) return false;
  const parts = folder.slice(home.length + 1).split(sep);
  if (parts[0].startsWith(".")) return true;
  if (!WINDOWS) return parts[0] === "Library";
  const names = parts.map((part) => part.toLowerCase());
  return names[0] === "appdata" || names.at(-1) === "documents" || names.includes("powershell") || names.includes("windowspowershell");
}

export function whyNoAlways(argv: string[], cwd: string, writable: string[], offerAlways = OFFER_ALWAYS, home = homedir(),
  path = process.env.PATH ?? ""): string | undefined {
  if (!offerAlways) return NOT_OFFERED;
  const program = argv[0];
  if (!isAbsolute(program)) return NOT_FULL_PATH;
  const folders = [cwd, ...writable];
  const roots = new Set(folders.flatMap((folder) => identityOf(folder) ?? []));
  if (onTheWay(program).some((id) => roots.has(id)) || (links(program) > 1 && !administrators(program))) return CHANGEABLE;
  // A program named without its folder, through env or a shell, is found on PATH (the person's, ADR 0067): a folder
  // the microapp can write on it, or one named from wherever the command runs, could put another in its place.
  if (path !== "" && pathFolders(path).some((dir) => !isAbsolute(dir) || onTheWay(dir).some((id) => roots.has(id)))) return CHANGEABLE;
  const realHome = real(home);
  // The microapp's own data folder, which holds its work folder, sits in Lobby's folder: Lobby's, not a program's settings.
  // Only that data folder and what lies inside it: a granted folder that merely holds it (the home folder, its
  // Library) is still checked.
  const data = dirname(realOrAbove(cwd));
  const own = (folder: string) => { const r = realOrAbove(folder); return r === data || r.startsWith(data + sep); };
  if (writable.some((folder) => !own(folder) && holdsSettings(realOrAbove(folder), realHome))) return HOME_WRITABLE;
  // Each folder by the path it was given and the one it really is, and from the home folder as "~/" and "$HOME/".
  const names = folders.flatMap((folder) => {
    const paths = [...new Set([folder, real(folder)])];
    if (WINDOWS) return paths.flatMap((path) => [path, ...fromVariables(path, home, realHome)]);
    return paths.flatMap((path) => (path.startsWith(realHome + sep) || path.startsWith(home + sep)
      ? [path, `~${path.slice((path.startsWith(realHome + sep) ? realHome : home).length)}`, `$HOME${path.slice((path.startsWith(realHome + sep) ? realHome : home).length)}`]
      : [path]));
  });
  const lower = names.map(folded);
  for (const arg of argv.slice(1)) {
    const text = folded(arg);
    if (lower.some((name) => text.includes(name)) || (WINDOWS && SHORT_NAME.test(arg))) return NAMES_WRITABLE;
  }
  return undefined;
}

// Text as it is compared for a folder's path: in one case and, on Windows, with either slash, once or doubled, the same.
const folded = (text: string) => (WINDOWS ? text.replace(/[\\/]+/g, "/") : text).toLowerCase();

// A full Windows path with a short name in it ("C:/Users/SOMEON~1"). Every folder can have one, which no comparison of
// names would catch, so an argument with one is never remembered.
const SHORT_NAME = /[a-z]:[\\/][^:]*~\d/i;

// The folders of PATH. On Windows one may be in quotes, and an empty one is nothing; elsewhere it is the folder the
// command runs in.
function pathFolders(path: string): string[] {
  const dirs = path.split(delimiter);
  return WINDOWS ? dirs.map((dir) => dir.trim().replace(/^"(.*)"$/, "$1")).filter((dir) => dir !== "") : dirs;
}

// The ways Windows writes a folder of the person's without its path: from the home folder, and from each of its variables,
// as cmd and as PowerShell read them.
function fromVariables(path: string, home: string, realHome: string): string[] {
  const from: [string, string[]][] = [home, realHome].map((at) => [at, ["~", "$HOME", "%USERPROFILE%", "$env:USERPROFILE"]]);
  for (const name of ["APPDATA", "LOCALAPPDATA"]) {
    const at = process.env[name];
    if (at) from.push([normalize(at), [`%${name}%`, `$env:${name}`]]);
  }
  return from.flatMap(([at, ways]) => (path.startsWith(at + sep) ? ways.map((way) => way + path.slice(at.length)) : []));
}

// The device and inode of the file a program path reaches now, links followed, or "" when it reaches none.
export function programIdentity(path: string): string {
  return identityOf(path) ?? "";
}

// Where a path really leads, for one that may not exist yet: its deepest part that exists, links followed, with the
// rest put back on.
function realOrAbove(path: string): string {
  let at = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync.native(at), ...rest.reverse());
    } catch {
      if (dirname(at) === at) return resolve(path);
      rest.push(basename(at));
      at = dirname(at);
    }
  }
}

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

// Every folder and link on the path as it was given, by lstat, each with every folder above where it really leads:
// so neither a folder on the way nor a link on the way can lie in a folder the microapp can write.
function onTheWay(path: string): string[] {
  const ids: string[] = [];
  // (Windows itself takes ".." out of a path before it looks; elsewhere it is followed, through links)
  const whole = WINDOWS ? normalize(path) : path;
  const { root } = parse(whole);
  const parts = whole.slice(root.length).split(sep).filter((part) => part !== "");
  for (let i = 1; i <= parts.length; i += 1) {
    const at = root + parts.slice(0, i).join(sep);
    try {
      const { dev, ino } = lstatSync(at, { bigint: true });
      ids.push(`${dev}:${ino}`);
    } catch {
      break;
    }
    ids.push(...above(at));
  }
  return ids;
}

// Folders are compared by device and inode, never by path, so a path in another case on a volume that ignores case,
// or through a link, is still the same folder. As bigints: an inode can be larger than a number holds exactly.
function identityOf(path: string): string | undefined {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return undefined;
  }
}

// The identities of the path's deepest part that exists, links followed, and of every folder above it.
function above(path: string): string[] {
  let at = resolve(path);
  for (;;) {
    try {
      at = realpathSync.native(at);
      break;
    } catch {
      if (dirname(at) === at) return [];
      at = dirname(at);
    }
  }
  const ids: string[] = [];
  for (let up = at; ; up = dirname(up)) {
    const id = identityOf(up);
    if (id !== undefined) ids.push(id);
    if (dirname(up) === up) return ids;
  }
}

// Windows gives most of its own programs a second name, and Git's installer gives git one. A file in the folders only an
// administrator can write is as closed to the person's account under its other names, wherever they are.
function administrators(program: string): boolean {
  if (!WINDOWS) return false;
  const at = real(program).toLowerCase();
  const { SystemRoot, ProgramFiles, ProgramW6432 } = process.env;
  if (SystemRoot && dirname(at) === join(SystemRoot, "System32").toLowerCase()) return true;
  return [ProgramFiles, ProgramW6432, process.env["ProgramFiles(x86)"]].some((folder) => folder && at.startsWith(normalize(folder).toLowerCase() + sep));
}

// A file with a second name could be changed through a name inside the microapp's folders.
function links(path: string): number {
  try {
    return statSync(path).nlink;
  } catch {
    return 0;
  }
}

// Every character that does not print as itself is shown as \uXXXX: controls, bidi and zero-width marks, line
// and paragraph separators, spaces other than " ", surrogates, private and unassigned code points.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Cs}\p{Co}\p{Cn}]/gu;
export function shown(text: string): string {
  return text.replace(HIDDEN, (ch) => (ch === " " ? ch
    : Array.from({ length: ch.length }, (_, i) => `\\u${ch.charCodeAt(i).toString(16).padStart(4, "0")}`).join("")));
}

// The dialog's sentence, for its details and for the size check alike (the product owner's decision of 2026-12-09,
// issue #281, amending ADR 0038): the sentence is Lobby's, and the microapp's purpose, when it gave one, follows as its
// claim after "It says:". The name and the purpose are escaped.
export function commandWords(name: string, purpose: string | undefined): { title: string; says?: string } {
  const said = purpose?.trim().replace(/[.!\s]+$/u, "");
  return said
    ? { title: `${shown(name)} wants to run a command.`, says: `It says: ${shown(said)}.` }
    : { title: `${shown(name)} wants to run a command on this Mac.` };
}

export interface AskDetails {
  kind: "command";
  title: string;
  says?: string;
  note: string;
  always: boolean;
  command?: [string, string][];
}

// What Lobby's dialog (ask-window.ts) shows for one command: the sentence, the purpose after "It says:" when the
// microapp gave one, and Lobby's line on whose access it runs with. Only when Always is offered, the program and each
// argument, quoted and escaped, for its "Show command" disclosure; when it is not, nothing of the command. Never the
// folder: a remembered command runs in a new, empty folder. Settings lists each remembered command in full.
export function askDetails(name: string, argv: string[], noAlways: string | undefined, purpose: string | undefined): AskDetails {
  const always = noAlways === undefined;
  const details: AskDetails = { kind: "command", ...commandWords(name, purpose), note: "It runs with your account's access.", always };
  if (always) {
    details.command = [["Program", shown(JSON.stringify(argv[0]))], ...argv.slice(1).map((arg): [string, string] => ["Argument", shown(JSON.stringify(arg))])];
  }
  return details;
}

// What the dialog says, as text: the sentence, then the microapp's purpose after "It says:" when it gave one; then the
// program and each argument, quoted, on a line each, then the folder. Last, when Always is offered, what it means;
// when it is not, why not. With Always off in the build neither is said. It is what the size check counts; Lobby's own
// dialog (ask-window.ts) shows the same sentence, with askDetails, in its own layout.
export function commandDialog(name: string, argv: string[], cwd: string, noAlways: string | undefined, purpose?: string): { message: string; detail: string; buttons: string[] } {
  const { title, says } = commandWords(name, purpose);
  const lines = [`Program: ${shown(JSON.stringify(argv[0]))}`, ...argv.slice(1).map((arg) => `Argument: ${shown(JSON.stringify(arg))}`), `Folder: ${shown(cwd)}`];
  if (noAlways === undefined) lines.push("", "Always runs this exact command without asking again. Stop it in Settings.");
  else if (noAlways !== NOT_OFFERED) lines.push("", `"Always run this command" is not offered because ${noAlways}.`);
  return {
    message: says ? `${title}\n${says}` : title,
    detail: lines.join("\n"),
    buttons: noAlways === undefined ? ["Don't run", "Run once", "Always run this command"] : ["Don't run", "Run once"],
  };
}

// Counted by code point, never by UTF-16 unit.
function columns(line: string): number {
  let n = 0;
  for (const ch of line) n += ch.codePointAt(0)! < 0x80 ? 1 : 2;
  return n;
}

// True when the dialog's message and detail together hold at most DIALOG_MAX_BYTES bytes and DIALOG_MAX_ROWS rows.
export function fitsDialog(dialog: { message: string; detail: string }): boolean {
  const text = `${dialog.message}\n${dialog.detail}`;
  const rows = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(columns(line) / DIALOG_ROW_CHARS)), 0);
  return Buffer.byteLength(text) <= DIALOG_MAX_BYTES && rows <= DIALOG_MAX_ROWS;
}

// Cut to at most `bytes` bytes of UTF-8, never inside a character.
function fit(text: string, bytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= bytes) return text;
  let end = bytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString("utf8");
}

export function createDirectCommands(deps: { dir: string; grants: Grants; registry: MicroappRegistry; workDir(id: string): string; env: string[];
  ask(name: string, argv: string[], cwd: string, noAlways: string | undefined, purpose?: string): Promise<CommandAnswer>;  // noAlways: why Always is not offered
  maxOutputBytes: number; maxTimeoutMs: number;
  installOf(id: string): string | undefined;               // which install of the microapp this is; another never matches
  writableFolders(id: string): string[];                   // besides the work folder, every folder the microapp can write
  offerAlways?: boolean;                                   // OFFER_ALWAYS when not given
  home?: string;                                           // the person's home folder; tests give their own
  removing?(id: string): boolean }): DirectCommands {      // the importer's (Task 41): while true, nothing new starts
  const { grants, registry } = deps;
  let store = read(deps.dir);
  const running = new Set<Running>();
  let queue: Promise<unknown> = Promise.resolve();

  // Writes run one at a time, in the order they were called. What is added is kept in memory only once its
  // write succeeded.
  function update(change: (next: Store) => void): Promise<void> {
    const result = queue.then(async () => {
      const next: Store = new Map([...store].map(([id, list]) => [id, [...list]]));
      change(next);
      await write(deps.dir, next);
      store = next;
    });
    queue = result.catch(() => undefined);
    return result;
  }

  const isRemembered = (id: string, install: string, argv: string[], cwd: string) => {
    const program = programIdentity(argv[0]);
    return program !== "" && (store.get(id) ?? []).some((r) => r.install === install && r.cwd === cwd && sameArgv(r.argv, argv) && r.program === program);
  };

  function envOf(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const name of deps.env) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    return env;
  }

  // Called with no await between the caller's last check of the switch and here, and the child is listed as
  // running in the same tick it starts, so a switch-off from now on reaches it through stopAll.
  function launch(id: string, argv: string[], cwd: string, timeoutMs: number): Promise<CommandResult> {
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        // detached: the command leads a process group of its own, which endGroup ends as a whole. Windows has no groups,
        // and there a detached program has no console at all, so each program it starts would open a window of its own.
        child = spawn(argv[0], argv.slice(1), { cwd, env: envOf(), detached: !WINDOWS, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      } catch {
        resolve({ ok: false, reason: NOT_STARTED });
        return;
      }
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let size = 0;
      let truncated = false;
      let ended = false;
      let exited = false;
      let settled = false;

      // Once the command has exited its group is never signalled again, since its id could be reused.
      const cut = () => {
        if (!exited) endGroup(child);
        child.stdout?.destroy();
        child.stderr?.destroy();
      };
      const run: Running = {
        id,
        stop() {
          ended = true;
          cut();
        },
      };
      running.add(run);
      const timer = setTimeout(() => run.stop(), timeoutMs);

      const settle = (result: CommandResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        running.delete(run);
        resolve(result);
      };

      // stdout and stderr together keep at most maxOutputBytes; past that the command is ended.
      const take = (into: Buffer[]) => (chunk: Buffer) => {
        if (truncated) return;
        const room = deps.maxOutputBytes - size;
        if (chunk.length <= room) {
          into.push(chunk);
          size += chunk.length;
          return;
        }
        into.push(chunk.subarray(0, room));
        size += room;
        truncated = true;
        cut();
      };
      child.stdout?.on("data", take(out));
      child.stderr?.on("data", take(err));

      child.on("error", () => {
        if (child.pid === undefined) settle({ ok: false, reason: NOT_STARTED });
      });
      // A process the command left running in its group is ended with it.
      child.on("exit", () => {
        endGroup(child);
        exited = true;
      });
      child.on("close", (code, signal) => {
        if (ended) {
          settle({ ok: false, reason: ENDED });
          return;
        }
        // Bytes that are not UTF-8 grow as text, so the cap is applied again to what is returned.
        const fullOut = Buffer.concat(out).toString("utf8");
        const fullErr = Buffer.concat(err).toString("utf8");
        const stdout = fit(fullOut, deps.maxOutputBytes);
        const stderr = fit(fullErr, deps.maxOutputBytes - Buffer.byteLength(stdout));
        settle({
          ok: true, code: signal !== null || code === null ? -1 : code, stdout, stderr,
          truncated: truncated || stdout !== fullOut || stderr !== fullErr,
        });
      });
    });
  }

  function stopAll(id: string): void {
    for (const run of [...running]) {
      if (run.id === id) run.stop();
    }
  }

  // Forgotten in memory at once, then on disk in turn: a write still queued from before cannot bring it back.
  function forgetAll(id: string): Promise<void> {
    const drop = (from: Store) => {
      from.delete(id);
    };
    drop(store);
    return update(drop);
  }

  // Switching commands off forgets every remembered command of that microapp and ends every running one.
  grants.onChange((id, p, on) => {
    if (p !== "commands" || on) return;
    stopAll(id);
    forgetAll(id).catch(() => undefined);
  });

  return {
    async run(id, argv, opts) {
      const m = registry.get(id);
      const install = deps.installOf(id);
      if (m === undefined || install === undefined || !isArgv(argv) || !isOpts(opts)) return { ok: false, reason: NOT_VALID };
      if (!grants.has(id, "commands")) return { ok: false, reason: OFF };
      if (deps.removing?.(id) === true) return { ok: false, reason: REMOVING };
      let args = [...argv];
      if (WINDOWS) {
        const found = await windowsCommand(args, process.env);
        if ("missing" in found) return { ok: false, reason: found.missing };
        args = found.argv;
      }
      const cwd = deps.workDir(id);
      const timeoutMs = Math.min(opts?.timeoutMs ?? deps.maxTimeoutMs, deps.maxTimeoutMs);
      const purpose = opts?.purpose;
      const noAlways = whyNoAlways(args, cwd, deps.writableFolders(id), deps.offerAlways ?? OFFER_ALWAYS, deps.home, envOf().PATH ?? "");
      const always = noAlways === undefined;
      // A command the dialog could not show whole is never asked about.
      if (!fitsDialog(commandDialog(m.name, args, cwd, noAlways, purpose))) return { ok: false, reason: NOT_VALID };

      // Remembered, or chosen Always now: either way it runs in a new, empty folder.
      let alone = always && isRemembered(id, install, args, cwd);
      if (!alone) {
        let answer: unknown;
        try {
          answer = await deps.ask(m.name, [...args], cwd, noAlways, purpose);
        } catch {
          answer = "dont-run";
        }
        // Always is an answer only when it was offered.
        if (answer !== "run-once" && !(answer === "always" && always)) return { ok: false, reason: DECLINED };
        // Asked again after the dialog, so a switch-off or a removal while it was open remembers and starts nothing.
        if (!grants.has(id, "commands")) return { ok: false, reason: OFF };
        if (deps.removing?.(id) === true) return { ok: false, reason: REMOVING };
        if (answer === "always") {
          alone = true;
          try {
            await update((next) => {
              const list = next.get(id) ?? [];
              // One that was remembered for a program since replaced gives way to this one.
              const others = list.filter((r) => !(r.install === install && r.cwd === cwd && sameArgv(r.argv, args)));
              next.set(id, [...others, { argv: args, cwd, since: Date.now(), install, program: programIdentity(args[0]) }]);
            });
          } catch {
            return { ok: false, reason: NOT_STARTED };
          }
        }
      }

      // Run once: the work folder. Always: a new, empty folder in the system's temporary folder, which no folder the
      // microapp can write holds, removed once the command is done.
      let runIn: string;
      try {
        if (alone) runIn = await mkdtemp(join(tmpdir(), "lobby-run-"));
        else {
          await mkdir(cwd, { recursive: true, mode: 0o700 });
          runIn = cwd;
        }
      } catch {
        return { ok: false, reason: NOT_STARTED };
      }
      const cleanUp = () => (alone ? rm(runIn, { recursive: true, force: true }).catch(() => undefined) : Promise.resolve());
      // The last checks, with no await between them and the start.
      if (!grants.has(id, "commands")) {
        await cleanUp();
        return { ok: false, reason: OFF };
      }
      if (deps.removing?.(id) === true) {
        await cleanUp();
        return { ok: false, reason: REMOVING };
      }
      const result = await launch(id, args, runIn, timeoutMs);
      await cleanUp();
      return result;
    },

    // Only those of the microapp's present install: one remembered for another never runs.
    remembered(id) {
      const install = deps.installOf(id);
      return (store.get(id) ?? []).filter((r) => r.install === install).map(({ argv, cwd, since }) => ({ argv: [...argv], cwd, since }));
    },

    forget(id, argv) {
      const drop = (from: Store) => {
        const kept = (from.get(id) ?? []).filter((r) => !sameArgv(r.argv, argv));
        if (kept.length > 0) from.set(id, kept);
        else from.delete(id);
      };
      drop(store);
      return update(drop);
    },

    forgetAll,
    stopAll,
  };
}

// The end-to-end tests' stand-in for the dialog. A packaged app never has it, whatever its environment holds.
export function testCommandAnswer(isPackaged: boolean, env: NodeJS.ProcessEnv): { answer: CommandAnswer; askedFile?: string } | undefined {
  if (isPackaged) return undefined;
  const answer = env.LOBBY_TEST_COMMAND_ANSWER;
  if (answer !== "dont-run" && answer !== "run-once" && answer !== "always") return undefined;
  const askedFile = env.LOBBY_TEST_COMMAND_ASKED;
  return askedFile ? { answer, askedFile } : { answer };
}
