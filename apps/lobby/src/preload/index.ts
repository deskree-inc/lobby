// The window's preload. It exposes one function for the walking skeleton, `window.lobbySkeleton.onEvent`,
// which Task 11 removes; the real bridge, `window.lobby`, arrives in later tasks.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

// Matches SKELETON_EVENT in src/main/skeleton.ts.
const SKELETON_EVENT = "skeleton:event";

contextBridge.exposeInMainWorld("lobbySkeleton", {
  onEvent(listener: (e: { hookEventName: string; sessionId: string }) => void): () => void {
    const handler = (_event: IpcRendererEvent, e: { hookEventName: string; sessionId: string }) =>
      listener({ hookEventName: String(e.hookEventName), sessionId: String(e.sessionId) });
    ipcRenderer.on(SKELETON_EVENT, handler);
    return () => {
      ipcRenderer.removeListener(SKELETON_EVENT, handler);
    };
  },
});
