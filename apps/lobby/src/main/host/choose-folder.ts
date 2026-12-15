// window.lobby.chooseFolder(): the system's folder dialog, opened by Lobby on the person's click. The microapp names no
// folder and sees none but the one the person picked: nothing comes back when they cancel. A folder inside the home
// folder comes back as "~/...", as showFolder takes it, so the page never learns the person's home path. The preload
// sends the call only right after the person clicked or pressed a key in the frame.
import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";

// The path a microapp is given: "~" or "~/..." inside the home folder, the absolute path anywhere else.
export function shownPath(folder: string, home = homedir()): string {
  if (folder === home) return "~";
  const inside = relative(home, folder);
  const outside = inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
  return inside !== "" && !outside ? `~/${inside.split(sep).join("/")}` : folder;
}

// The dialog is passed in so this file needs no Electron to read. Null when the person cancels.
export async function chooseFolder(open: () => Promise<{ canceled: boolean; filePaths: string[] }>, home = homedir()): Promise<string | null> {
  const { canceled, filePaths } = await open();
  const folder = canceled ? undefined : filePaths[0];
  return folder === undefined ? null : shownPath(folder, home);
}
