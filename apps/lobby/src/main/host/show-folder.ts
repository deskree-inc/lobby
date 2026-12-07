// window.lobby.showFolder(path): opens a folder in a Finder window, and nothing else. It needs no permission and no
// dialog because it can only show: a path that is not a folder is refused, so no file is ever opened, and a folder
// macOS treats as a package (an app, a bundle) is only selected in its parent folder, never opened, so nothing is
// ever launched. The preload sends the call only right after the person clicked or pressed a key in the frame.
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, normalize } from "node:path";

const MAX_PATH = 4096;

// Folders macOS opens as a program or a document rather than as a folder.
const PACKAGES = new Set([
  ".app", ".appex", ".bundle", ".component", ".framework", ".kext", ".mdimporter", ".mpkg", ".pkg", ".plugin",
  ".prefpane", ".qlgenerator", ".saver", ".service", ".systemextension", ".wdgt", ".workflow", ".action", ".xpc",
]);

// The absolute folder a microapp's path names: "~" and "~/..." are the person's home folder, since a microapp never
// learns it; anything else must already be absolute. Undefined when the path is not one Lobby takes.
export function folderPath(path: unknown, home = homedir()): string | undefined {
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_PATH || path.includes("\0")) return undefined;
  const expanded = path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;
  return isAbsolute(expanded) ? normalize(expanded) : undefined;
}

const isPackage = async (folder: string): Promise<boolean> =>
  PACKAGES.has(extname(basename(folder)).toLowerCase())
  || (await stat(join(folder, "Contents", "Info.plist")).then((s) => s.isFile(), () => false));

// True when a Finder window was asked for. The shell is passed in so this file needs no Electron to read.
export async function showFolder(path: unknown, shell: { openPath(path: string): Promise<string>; showItemInFolder(path: string): void }): Promise<boolean> {
  const folder = folderPath(path);
  if (folder === undefined) return false;
  const isFolder = await stat(folder).then((s) => s.isDirectory(), () => false);
  if (!isFolder) return false;
  if (await isPackage(folder)) {
    shell.showItemInFolder(folder);
    return true;
  }
  return (await shell.openPath(folder)) === "";
}
