import { constants } from "node:fs";
import { lstat, mkdir, readFile, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { writePrivate } from "./private-file";

// available: false when the build has no command-line tool to point at, as a packaged one has none (decision 18).
export interface LauncherStatus { installed: boolean; path: string; onPath: boolean; note?: string; available?: false }
export interface Launcher { status(): Promise<LauncherStatus>; install(): Promise<LauncherStatus>; remove(): Promise<LauncherStatus> }

// The line that marks the script as Lobby's: written into it, and the only thing that lets Lobby replace or remove it.
export const MARKER = "# Written by Lobby: the lobby command. Lobby removes this file only while this line is here.";

const FOREIGN = "A lobby command that Lobby did not write is already in .local/bin. Lobby left it as it is.";
// The literal $HOME, so the note never holds the person's home path. Lobby never edits the profile itself.
const PROFILE_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
const NOT_ON_PATH = `The folder .local/bin is not on your PATH, so a terminal will not find lobby yet. Add this line to your shell profile, then open a new terminal: ${PROFILE_LINE}`;

// Single quotes for POSIX sh, with each ' written as '\'' so a path holding a space or a quote is still one argument.
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

// `node` from the PATH when the script runs, never process.execPath: from the main process that is Electron's binary.
// `--` ends node's options, so a target that starts with - is always run as a file.
const script = (target: string) => `#!/bin/sh\n${MARKER}\nexec node -- ${quote(target)} "$@"\n`;

// Lobby's only when it is a regular file (never a symlink or a folder), it can be read, and one line is the marker.
async function whatIsThere(path: string): Promise<"none" | "lobby" | "foreign"> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none";
    throw error;
  }
  if (!info.isFile()) return "foreign";
  let text: string;
  try {
    text = await readFile(path, { encoding: "utf8", flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  } catch {
    return "foreign";
  }
  return text.split("\n").includes(MARKER) ? "lobby" : "foreign";
}

// Installs, reports and removes `<home>/.local/bin/lobby`. home, pathVar and target always come from the caller; it runs
// no program, so never sudo, and writes nowhere but that folder. A linked .local or .local/bin is followed, as people
// link their bin folder on purpose; the file itself is never written or removed through a link.
export function launcher(deps: { home: string; pathVar: string; target: string; available?: boolean }): Launcher {
  const bin = join(deps.home, ".local", "bin");
  const path = join(bin, "lobby");
  const onPath = deps.pathVar.split(":").some((entry) => entry !== "" && resolve(entry) === resolve(bin));

  const result = (installed: boolean, foreign = false): LauncherStatus => {
    const note = foreign ? FOREIGN : installed && !onPath ? NOT_ON_PATH : undefined;
    return note === undefined ? { installed, path, onPath } : { installed, path, onPath, note };
  };

  return {
    async status() {
      const there = await whatIsThere(path);
      const s = result(there === "lobby", there === "foreign");
      return deps.available === false ? { ...s, available: false } : s;
    },
    async install() {
      if (await whatIsThere(path) === "foreign") return result(false, true);
      // Nothing to point the command at: nothing is written.
      if (deps.available === false) return { ...result(false), available: false };
      await mkdir(bin, { recursive: true });
      // 0755 exactly, set on the open temp file before the rename, never on the path after it.
      await writePrivate(bin, "lobby", script(deps.target), 0o755, { exactMode: true });
      return result(true);
    },
    async remove() {
      const there = await whatIsThere(path);
      if (there === "foreign") return result(false, true);
      if (there === "lobby") await unlink(path);
      return result(false);
    },
  };
}
