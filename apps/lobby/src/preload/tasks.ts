// The task view's preload, run in that view's page only. It gives window.lobbyTasks and nothing else; the main
// process checks that every call comes from the task view's own frame. A sandboxed preload cannot import
// src/shared/ipc.ts, so the channel names are repeated here as literals.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

contextBridge.exposeInMainWorld("lobbyTasks", {
  // The asks pending now, asked for once, then every change as it is pushed. A push that arrives first wins: the
  // answer to the first ask is older than it.
  onPermissions(cb: (pending: unknown) => void): () => void {
    let live = true;
    let pushed = false;
    const listener = (_event: IpcRendererEvent, pending: unknown) => {
      pushed = true;
      cb(pending);
    };
    ipcRenderer.on("permission:request", listener);
    ipcRenderer.invoke("permission:pending").then((pending) => {
      if (live && !pushed) cb(pending);
    }, () => undefined);
    return () => {
      live = false;
      ipcRenderer.removeListener("permission:request", listener);
    };
  },
  answerPermission: (id: unknown, allow: unknown) => ipcRenderer.invoke("permission:answer", id, allow),
  close(): void {
    ipcRenderer.invoke("tasks:close").catch(() => undefined);
  },
});
