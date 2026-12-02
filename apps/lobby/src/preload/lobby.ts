// The one preload, run in the window's page and in every frame inside it. The board's own page gets
// window.lobbyBoard and every other frame gets window.lobby. That split is a convenience: the main process
// checks the sending frame of every call. A sandboxed preload cannot import src/shared/ipc.ts, so the channel
// names are repeated here as literals. The shared/library import is type-only, so the build erases it.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { LobbyLibrary, SessionsFeed } from "../shared/library";

const onBoard = window.top === window && location.href.startsWith("lobby-app://board/");

if (onBoard) {
  contextBridge.exposeInMainWorld("lobbyBoard", {
    run: (name: unknown, input?: unknown) => ipcRenderer.invoke("board:run", name, input),
    onBoard(cb: (layout: unknown) => void): () => void {
      const listener = (_event: IpcRendererEvent, layout: unknown) => cb(layout);
      ipcRenderer.on("board:changed", listener);
      return () => {
        ipcRenderer.removeListener("board:changed", listener);
      };
    },
    microapps: () => ipcRenderer.invoke("board:microapps"),
    openSettings(): void {
      ipcRenderer.invoke("board:open-settings").catch(() => undefined);
    },
    onSurface(cb: (open: { id: string; name: string } | null) => void): () => void {
      const listener = (_event: IpcRendererEvent, open: { id: string; name: string } | null) => cb(open);
      ipcRenderer.on("board:surface", listener);
      return () => {
        ipcRenderer.removeListener("board:surface", listener);
      };
    },
    surfaceMenu(): void {
      ipcRenderer.invoke("board:surface-menu").catch(() => undefined);
    },
    usage: () => ipcRenderer.invoke("board:usage"),
  });
} else {
  contextBridge.exposeInMainWorld("lobby", {
    sessions: {
      read: () => ipcRenderer.invoke("lobby:sessions-read"),
      onChange(cb: (feed: SessionsFeed) => void): () => void {
        const listener = (_event: IpcRendererEvent, feed: SessionsFeed) => cb(feed);
        ipcRenderer.on("lobby:sessions-changed", listener);
        return () => {
          ipcRenderer.removeListener("lobby:sessions-changed", listener);
        };
      },
      copyResumeCommand: (key: unknown) => ipcRenderer.invoke("lobby:copy-resume", key),
    },
    openSettings: () => ipcRenderer.invoke("lobby:open-settings"),
  } satisfies LobbyLibrary);
}
