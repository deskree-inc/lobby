// The settings view's preload, run in that view's page only. It gives window.lobbySettings and nothing else;
// the main process checks that every call comes from the settings view's own frame. A sandboxed preload
// cannot import src/shared/ipc.ts, so the channel names are repeated here as literals.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

contextBridge.exposeInMainWorld("lobbySettings", {
  harnessStatus: () => ipcRenderer.invoke("harness:status"),
  onHarnessStatus(cb: (all: unknown) => void): () => void {
    const listener = (_event: IpcRendererEvent, all: unknown) => cb(all);
    ipcRenderer.on("harness:status-changed", listener);
    return () => {
      ipcRenderer.removeListener("harness:status-changed", listener);
    };
  },
  harnessPlan: (id: unknown) => ipcRenderer.invoke("harness:plan", id),
  harnessConnect: (id: unknown) => ipcRenderer.invoke("harness:connect", id),
  harnessDisconnect: (id: unknown) => ipcRenderer.invoke("harness:disconnect", id),
  taskModel: () => ipcRenderer.invoke("config:task-model"),
  setTaskModel: (model: unknown) => ipcRenderer.invoke("config:set-task-model", model),
  openedDays: () => ipcRenderer.invoke("config:opened-days"),
  microapps: () => ipcRenderer.invoke("settings:microapps"),
  setPermission: (id: unknown, name: unknown, on: unknown) => ipcRenderer.invoke("settings:set-permission", id, name, on),
  close(): void {
    ipcRenderer.invoke("settings:close").catch(() => undefined);
  },
});
