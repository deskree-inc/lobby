// A preview window for a program on this Mac (ADR 0068): window.lobby.preview.open(port, path) shows
// http://127.0.0.1:<port><path> in a window of Lobby's own, for a port the microapp declares in "local" and the person
// switched on. The microapp never sees into it: the window has no preload, runs sandboxed in a session of its own
// that keeps nothing on disk, stays on that one address (any other navigation is refused and no new window opens),
// and is asked for no permission. It is opened only right after the person's click, at most 4 at a time per microapp.
import type { BrowserWindow } from "electron";
import { localPath } from "./local-port";

export const PREVIEW_MAX = 4;

export type PreviewResult = { ok: true } | { ok: false; reason: string };

const OFF = "Talking to programs on this Mac is switched off for this microapp, or that port is not in its lobby.json.";
const BAD_PATH = "That path isn't one Lobby opens.";
const TOO_MANY = "This microapp already has 4 preview windows open.";

export interface Previews { open(id: string, port: unknown, path: unknown): PreviewResult; closeAll(id: string): void }

export function createPreviews(deps: {
  allowed(id: string, port: number): boolean;             // the port is in "local" and the local switch is on
  nameOf(id: string): string;
  makeWindow(opts: { title: string; partition: string }): BrowserWindow;
}): Previews {
  const open = new Map<string, Set<BrowserWindow>>();

  return {
    open(id, port, path) {
      if (typeof port !== "number" || !deps.allowed(id, port)) return { ok: false, reason: OFF };
      const at = path === undefined ? "/" : localPath(path);
      if (at === undefined) return { ok: false, reason: BAD_PATH };
      const windows = open.get(id) ?? new Set<BrowserWindow>();
      if (windows.size >= PREVIEW_MAX) return { ok: false, reason: TOO_MANY };
      const origin = `http://127.0.0.1:${port}`;
      const window = deps.makeWindow({ title: `${deps.nameOf(id)} · preview of port ${port}`, partition: `preview-${id}` });
      windows.add(window);
      open.set(id, windows);
      window.on("closed", () => {
        windows.delete(window);
        if (windows.size === 0 && open.get(id) === windows) open.delete(id);
      });
      // The page's own title never replaces Lobby's, so the window always says whose preview it is.
      window.on("page-title-updated", (event) => event.preventDefault());
      const contents = window.webContents;
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      // Every navigation, of the window or a frame in it, stays on this one address.
      contents.on("will-frame-navigate", (event) => {
        try {
          if (new URL(event.url).origin !== origin) event.preventDefault();
        } catch {
          event.preventDefault();
        }
      });
      contents.session.setPermissionRequestHandler((_c, _p, callback) => callback(false));
      contents.loadURL(`${origin}${at}`).catch(() => undefined);
      return { ok: true };
    },

    closeAll(id) {
      for (const window of [...(open.get(id) ?? [])]) if (!window.isDestroyed()) window.close();
      open.delete(id);
    },
  };
}
