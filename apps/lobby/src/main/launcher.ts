import { constants, existsSync, lstatSync, readFileSync, unlinkSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { writePrivate } from "./private-file";

// note: what the person should know, in words. line: the one line that puts the folder on their PATH, shown as code.
export interface LauncherStatus { installed: boolean; path: string; onPath: boolean; note?: string; line?: string }
export interface Launcher {
  status(): Promise<LauncherStatus>; install(): Promise<LauncherStatus>; remove(): Promise<LauncherStatus>;
  refresh(): Promise<void>;
}

// program: the packaged Lobby's own executable, which runs the tool (ADR 0100); left out when Lobby runs from the
// repository, where `node` from the PATH does. inPackage: the Debian package Lobby came in put a lobby command of its own
// on every PATH, so a terminal finds one whatever this folder's place on it.
export interface LauncherDeps {
  home: string; pathVar: string; target: string; program?: string; inPackage?: boolean; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv;
}

// The line that marks a script as Lobby's: written into each, and the only thing that lets Lobby replace or remove it.
const WORDS = "Written by Lobby: the lobby command. Lobby removes this file only while this line is here.";
export const MARKER = `# ${WORDS}`;
export const CMD_MARKER = `rem ${WORDS}`;

const FOREIGN = "A lobby command that Lobby did not write is already in .local/bin. Lobby left it as it is.";
// The literal $HOME, which a shell and PowerShell both know, so neither line holds the person's home path. Lobby never
// changes a profile or a PATH itself.
const PROFILE_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
const NOT_ON_PATH = "The folder .local/bin is not on your PATH, so a terminal will not find lobby yet. Add this line to your shell profile, then open a new terminal:";
const POWERSHELL_LINE = `[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";$HOME\\.local\\bin", "User")`;
const NOT_ON_PATH_WINDOWS = "The folder .local\\bin is not on your PATH, so a terminal will not find lobby yet. Run this line once in PowerShell, then open a new terminal:";
// What the command says when the Lobby it runs was moved or removed. Opening Lobby once puts it right (refresh).
const GONE = "lobby: Lobby is not where this command last found it. Open Lobby once, then try again.";

// Single quotes for POSIX sh, with each ' written as '\'' so a path holding a space or a quote is still one argument.
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

// From the repository: `node` from the PATH when the script runs. `--` ends node's options, so a target that starts
// with - is always run as a file.
const nodeScript = (target: string) => `#!/bin/sh\n${MARKER}\nexec node -- ${quote(target)} "$@"\n`;

// Packaged: Lobby's own executable, told to be Node alone, so nobody needs Node installed and no window opens. On Linux
// `lobby` alone, with a lobby: link or with a switch goes on opening Lobby, as the Debian package's always has.
function programScript(program: string, target: string, platform: NodeJS.Platform): string {
  return [
    "#!/bin/sh",
    MARKER,
    `program=${quote(program)}`,
    `tool=${quote(target)}`,
    'if [ ! -x "$program" ] || [ ! -f "$tool" ]; then',
    `  echo ${quote(GONE)} >&2`,
    "  exit 1",
    "fi",
    ...(platform === "linux" ? ['case "${1-}" in', "  -h|--help) ;;", '  ""|-*|lobby:*) exec "$program" "$@" ;;', "esac"] : []),
    "export ELECTRON_RUN_AS_NODE=1",
    'exec "$program" "$tool" "$@"',
    "",
  ].join("\n");
}

// The same for the Command Prompt and PowerShell. cmd reads the file in the machine's old code page, so the person's
// folders are named by their variables: an account name with an accent would not survive as text. A % in a path is
// doubled, as cmd asks.
function cmdScript(program: string | undefined, target: string, env: NodeJS.ProcessEnv): string {
  const spelled = (path: string) => {
    for (const name of ["LOCALAPPDATA", "USERPROFILE"]) {
      const folder = env[name];
      if (folder && path.toLowerCase().startsWith(`${folder.toLowerCase()}\\`)) return `%${name}%${path.slice(folder.length).replaceAll("%", "%%")}`;
    }
    return path.replaceAll("%", "%%");
  };
  const lines = ["@echo off", CMD_MARKER, "setlocal"];
  if (program === undefined) {
    lines.push(`node -- "${spelled(target)}" %*`);
  } else {
    lines.push(
      `set "LOBBY_PROGRAM=${spelled(program)}"`,
      `set "LOBBY_TOOL=${spelled(target)}"`,
      'if not exist "%LOBBY_PROGRAM%" goto gone',
      'if not exist "%LOBBY_TOOL%" goto gone',
      'set "ELECTRON_RUN_AS_NODE=1"',
      '"%LOBBY_PROGRAM%" "%LOBBY_TOOL%" %*',
      "exit /b %ERRORLEVEL%",
      ":gone",
      `echo ${GONE} 1>&2`,
      "exit /b 1",
    );
  }
  return [...lines, ""].join("\r\n");
}

// Lobby's only when it is a regular file (never a symlink or a folder), it can be read, and one line is the marker.
function whatIsThere(path: string): { kind: "none" | "lobby" | "foreign"; text?: string } {
  let info;
  try {
    info = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none" };
    throw error;
  }
  if (!info.isFile()) return { kind: "foreign" };
  let text: string;
  try {
    // (Windows has no O_NOFOLLOW)
    text = readFileSync(path, { encoding: "utf8", flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) });
  } catch {
    return { kind: "foreign" };
  }
  const lines = text.split(/\r?\n/);
  return lines.includes(MARKER) || lines.includes(CMD_MARKER) ? { kind: "lobby", text } : { kind: "foreign" };
}

// The lobby.mjs a script of Lobby's runs, or undefined.
function toolIn(text: string): string | undefined {
  const quoted = /(?:^tool=|^exec node -- )('(?:[^']|'\\'')*')/m.exec(text)?.[1];
  return quoted?.slice(1, -1).replaceAll("'\\''", "'");
}

// Installs, reports and removes Lobby's scripts in `<home>/.local/bin`: `lobby`, and on Windows `lobby.cmd` too, for the
// Command Prompt and PowerShell, where `lobby` serves Git Bash. home, pathVar, target and program always come from the
// caller; it runs no program, so never sudo, and writes nowhere but that folder. A linked .local or .local/bin is
// followed, as people link their bin folder on purpose; a script itself is never written or removed through a link.
export function launcher(deps: LauncherDeps): Launcher {
  const platform = deps.platform ?? process.platform;
  const windows = platform === "win32";
  const bin = join(deps.home, ".local", "bin");
  // Forward slashes for Git Bash, whose [ and exec take C:/… as it is.
  const forSh = (path: string) => (windows ? path.replaceAll("\\", "/") : path);
  const sh = { name: "lobby", content: deps.program === undefined ? nodeScript(forSh(deps.target)) : programScript(forSh(deps.program), forSh(deps.target), platform) };
  // The first is the one a person is shown.
  const files = windows ? [{ name: "lobby.cmd", content: cmdScript(deps.program, deps.target, deps.env ?? process.env) }, sh] : [sh];
  const path = join(bin, files[0]!.name);
  const same = (a: string, b: string) => (windows ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));
  const onPath = deps.inPackage === true || deps.pathVar.split(windows ? ";" : ":").some((entry) => entry !== "" && same(entry, bin));

  const result = (installed: boolean, foreign = false): LauncherStatus => {
    const status = { installed, path, onPath };
    if (foreign) return { ...status, note: FOREIGN };
    if (!installed || onPath) return status;
    return windows ? { ...status, note: NOT_ON_PATH_WINDOWS, line: POWERSHELL_LINE } : { ...status, note: NOT_ON_PATH, line: PROFILE_LINE };
  };
  const there = () => files.map(({ name }) => whatIsThere(join(bin, name)));
  const write = async () => {
    await mkdir(bin, { recursive: true });
    // 0755 exactly, set on the open temp file before the rename, never on the path after it.
    for (const { name, content } of files) await writePrivate(bin, name, content, 0o755, { exactMode: true });
  };

  return {
    async status() {
      const found = there();
      return result(found.every((f) => f.kind === "lobby"), found.some((f) => f.kind === "foreign"));
    },
    async install() {
      if (there().some((f) => f.kind === "foreign")) return result(false, true);
      await write();
      return result(true);
    },
    async remove() {
      const found = there();
      files.forEach(({ name }, i) => { if (found[i]!.kind === "lobby") unlinkSync(join(bin, name)); });
      return result(false, found.some((f) => f.kind === "foreign"));
    },
    // At start, a packaged Lobby puts an installed command right again: the one it wrote before, after an update moved
    // Lobby or changed the script, and one whose Lobby is gone. One that runs another Lobby still there is left alone,
    // and a command that is not installed is never installed here.
    async refresh() {
      if (deps.program === undefined) return;
      const found = there();
      if (!found.every((f) => f.kind === "lobby")) return;
      if (found.every((f, i) => f.text === files[i]!.content)) return;
      const tool = toolIn(found.at(-1)!.text!);
      if (tool === undefined || (existsSync(tool) && !same(tool, deps.target) && !sameInstall(tool, deps.target))) return;
      await write();
    },
  };
}

// Whether two paths are in two versions of the Lobby one Windows installer put in place: …\Lobby\app-<version>\….
function sameInstall(a: string, b: string): boolean {
  const parts = (path: string) => /^(.*)[\\/]app-\d[^\\/]*[\\/](.*)$/.exec(path.replaceAll("\\", "/").toLowerCase());
  const [x, y] = [parts(a), parts(b)];
  return x !== null && y !== null && x[1] === y[1] && x[2] === y[2];
}

// The Windows uninstaller's step (ADR 0079), which has to be over before Lobby exits: takes the scripts away when the
// tool they run is under `root`, the folder that is being removed.
export function forgetCommand(home: string, root: string): void {
  const paths = ["lobby.cmd", "lobby"].map((name) => join(home, ".local", "bin", name));
  const found = paths.map(whatIsThere);
  if (!found.every((f) => f.kind === "lobby")) return;
  const plain = (path: string) => path.replaceAll("\\", "/").toLowerCase();
  if (plain(toolIn(found[1]!.text!) ?? "").startsWith(`${plain(root)}/`)) for (const path of paths) unlinkSync(path);
}
