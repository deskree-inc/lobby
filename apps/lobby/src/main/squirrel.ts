// Lobby installed on Windows by its Squirrel.Windows installer (ADR 0079). Nothing here imports Electron: index.ts
// reads the command line and the running program's path, and does what these functions say.
//
// The installer puts Lobby in %LOCALAPPDATA%\Lobby\app-<version>\Lobby.exe, with Squirrel's Update.exe one folder up,
// and starts Lobby.exe with one of the --squirrel- switches at each step of its life. Lobby must then do its part and
// quit within a few seconds, before it does anything else: it never shows a window or takes the single-instance lock.
import { win32 } from "node:path";

export const EXE_NAME = "Lobby.exe";

export type SquirrelStep =
  // Installed or updated: make (or refresh) the Start menu and desktop shortcuts, then quit.
  | { kind: "shortcuts" }
  // About to be removed: take away the shortcuts, the lobby: link and the login item, then quit.
  | { kind: "uninstall" }
  // An older copy, left after an update, was started: quit.
  | { kind: "quit" };

// The step the command line asks for, or undefined for an ordinary start (--squirrel-firstrun, the first start after
// installing, is ordinary). Squirrel puts its switch first.
export function squirrelStep(argv: readonly string[]): SquirrelStep | undefined {
  const flag = argv.slice(1).find((a) => a.startsWith("--squirrel-"));
  switch (flag) {
    case "--squirrel-install":
    case "--squirrel-updated":
      return { kind: "shortcuts" };
    case "--squirrel-uninstall":
      return { kind: "uninstall" };
    case "--squirrel-obsolete":
      return { kind: "quit" };
    default:
      return undefined;
  }
}

// Squirrel's Update.exe for a Lobby the installer put in place, or undefined for any other copy (one unzipped by hand,
// or run from source). `exists` is given so the tests need no disk.
export function updateExeOf(execPath: string, exists: (path: string) => boolean): string | undefined {
  const folder = win32.dirname(execPath);
  if (win32.basename(execPath).toLowerCase() !== EXE_NAME.toLowerCase()) return undefined;
  if (!/^app-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/i.test(win32.basename(folder))) return undefined;
  const updateExe = win32.join(win32.dirname(folder), "Update.exe");
  return exists(updateExe) ? updateExe : undefined;
}

// What Update.exe is given to make or take away the shortcuts.
export const shortcutArgs = (step: "shortcuts" | "uninstall") =>
  [step === "shortcuts" ? `--createShortcut=${EXE_NAME}` : `--removeShortcut=${EXE_NAME}`];

// The login item of an installed Lobby starts Update.exe, which starts the newest Lobby.exe: the app-<version> folder
// changes at each update, Update.exe never moves.
export const loginItemArgs = () => ["--processStart", `"${EXE_NAME}"`];
