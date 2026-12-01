// The one preload, run in the window's page and in every frame inside it. The board's own page gets
// window.lobbyBoard and every other frame gets window.lobby. That split is a convenience: the main process
// checks the sending frame of every call. A sandboxed preload cannot import src/shared/ipc.ts, so the channel
// names are repeated here as literals.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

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
  });
} else {
  contextBridge.exposeInMainWorld("lobby", {
    sessions: {
      read: () => ipcRenderer.invoke("lobby:sessions-read"),
      onChange(cb: (feed: unknown) => void): () => void {
        const listener = (_event: IpcRendererEvent, feed: unknown) => cb(feed);
        ipcRenderer.on("lobby:sessions-changed", listener);
        return () => {
          ipcRenderer.removeListener("lobby:sessions-changed", listener);
        };
      },
      copyResumeCommand: (key: unknown) => ipcRenderer.invoke("lobby:copy-resume", key),
    },
    openSettings: () => ipcRenderer.invoke("lobby:open-settings"),
  });
}
