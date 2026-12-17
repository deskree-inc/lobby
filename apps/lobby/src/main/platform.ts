// What differs between macOS, Linux and Windows for starting and ending programs, in one place.
import { execFile } from "node:child_process";

// The environment a command Lobby runs for a microapp keeps, by name. Windows programs also need the system's own
// folders and the list of program extensions, or many of them do not start at all.
export function commandEnvNames(platform: NodeJS.Platform = process.platform): string[] {
  const names = ["HOME", "PATH", "USER", "LANG"];
  return platform === "win32" ? [...names, "USERPROFILE", "USERNAME", "SystemRoot", "SystemDrive", "WINDIR", "PATHEXT", "TEMP", "TMP",
    "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles", "COMSPEC"] : names;
}

// Ends a process started with detached: true and everything it started. On macOS and Linux that is its process
// group; Windows has no groups, so taskkill ends the tree by its parent links. Never throws: a tree already gone is
// not an error.
export function endTree(pid: number, platform: NodeJS.Platform = process.platform,
  kill: (pid: number, signal: NodeJS.Signals) => void = (p, s) => process.kill(p, s),
  run: (file: string, args: string[]) => void = (file, args) => { execFile(file, args, { windowsHide: true }, () => {}); }): void {
  if (pid <= 1) return;
  if (platform === "win32") {
    run("taskkill", ["/pid", String(pid), "/T", "/F"]);
    return;
  }
  try {
    kill(-pid, "SIGKILL");
  } catch {
    // Nothing of the group is left.
  }
}
