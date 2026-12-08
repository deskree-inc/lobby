// The task view's preload, run in that view's page only. It gives window.lobbyTasks and nothing else; the main
// process checks that every call comes from the task view's own frame. A sandboxed preload cannot import
// src/shared/ipc.ts, so the channel names are repeated here as literals.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

contextBridge.exposeInMainWorld("lobbyTasks", {
  openSession: (harness: unknown, req: unknown) => ipcRenderer.invoke("session:open", harness, req),
  prompt: (session: unknown, text: unknown) => ipcRenderer.invoke("task:start", session, text),
  onTaskEvent(cb: (taskId: unknown, e: unknown) => void): () => void {
    const listener = (_event: IpcRendererEvent, taskId: unknown, e: unknown) => cb(taskId, e);
    ipcRenderer.on("task:event", listener);
    return () => {
      ipcRenderer.removeListener("task:event", listener);
    };
  },
  cancelTask: (taskId: unknown) => ipcRenderer.invoke("task:cancel", taskId),
  closeSession: (session: unknown) => ipcRenderer.invoke("session:close", session),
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
  chooseFolder: () => ipcRenderer.invoke("tasks:choose-folder"),
  close(): void {
    ipcRenderer.invoke("tasks:close").catch(() => undefined);
  },
});
