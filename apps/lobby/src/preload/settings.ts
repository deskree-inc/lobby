// The settings view's preload, run in that view's page only. It gives window.lobbySettings and nothing else;
// the main process checks that every call comes from the settings view's own frame. A sandboxed preload
// cannot import src/shared/ipc.ts, so the channel names are repeated here as literals.
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";

const NOT_A_FOLDER = "Lobby could not tell where that folder is. Choose it instead.";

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
  setPermission: (id: unknown, key: unknown, on: unknown) => ipcRenderer.invoke("settings:set-permission", id, key, on),
  setCap: (id: unknown, cap: unknown) => ipcRenderer.invoke("settings:set-cap", id, cap),
  chooseFolderFor: (id: unknown, index: unknown) => ipcRenderer.invoke("settings:choose-folder-for", id, index),
  forgetAlwaysRun: (id: unknown, argv: unknown) => ipcRenderer.invoke("settings:forget-always-run", id, argv),
  chooseFolderToImport: () => ipcRenderer.invoke("settings:choose-folder-to-import"),
  // The dropped file's path is taken here, the only place that can: the main process gets the path, never the file.
  importDroppedFolder(file: File): Promise<unknown> {
    let path: string;
    try {
      path = webUtils.getPathForFile(file);
    } catch {
      path = "";
    }
    if (path === "") return Promise.reject(new Error(NOT_A_FOLDER));
    return ipcRenderer.invoke("settings:import-dropped-folder", path);
  },
  importGit: (url: unknown, subfolder?: unknown) => ipcRenderer.invoke("settings:import-git", url, subfolder),
  approveImport: (token: unknown, on: unknown) => ipcRenderer.invoke("settings:approve-import", token, on),
  discardImport: (token: unknown) => ipcRenderer.invoke("settings:discard-import", token),
  checkForUpdate: (id: unknown) => ipcRenderer.invoke("settings:check-for-update", id),
  removeMicroapp: (id: unknown) => ipcRenderer.invoke("settings:remove-microapp", id),
  startDraft: (description: unknown) => ipcRenderer.invoke("settings:start-draft", description),
  stageDraft: (draft: unknown) => ipcRenderer.invoke("settings:stage-draft", draft),
  launcherStatus: () => ipcRenderer.invoke("settings:launcher-status"),
  installLauncher: () => ipcRenderer.invoke("settings:install-launcher"),
  removeLauncher: () => ipcRenderer.invoke("settings:remove-launcher"),
  onMicroappsChange(cb: () => void): () => void {
    const listener = () => cb();
    ipcRenderer.on("settings:microapps-changed", listener);
    return () => {
      ipcRenderer.removeListener("settings:microapps-changed", listener);
    };
  },
  chrome: () => ipcRenderer.invoke("settings:chrome"),
  tabs: () => ipcRenderer.invoke("settings:tabs"),
  onTabs(cb: () => void): () => void {
    const listener = () => cb();
    ipcRenderer.on("settings:tabs-changed", listener);
    return () => {
      ipcRenderer.removeListener("settings:tabs-changed", listener);
    };
  },
  openTab(id: unknown): void {
    ipcRenderer.invoke("settings:open-tab", id).catch(() => undefined);
  },
  separate(id: unknown): void {
    ipcRenderer.invoke("settings:separate", id).catch(() => undefined);
  },
  closeTab(id: unknown): void {
    ipcRenderer.invoke("settings:close-tab", id).catch(() => undefined);
  },
  ready(): void {
    ipcRenderer.invoke("settings:ready").catch(() => undefined);
  },
  onShown(cb: () => void): () => void {
    const listener = () => cb();
    ipcRenderer.on("settings:shown", listener);
    return () => {
      ipcRenderer.removeListener("settings:shown", listener);
    };
  },
  onFullScreen(cb: (full: boolean) => void): () => void {
    const listener = (_event: IpcRendererEvent, full: boolean) => cb(full === true);
    ipcRenderer.on("settings:full-screen", listener);
    return () => {
      ipcRenderer.removeListener("settings:full-screen", listener);
    };
  },
  close(): void {
    ipcRenderer.invoke("settings:close").catch(() => undefined);
  },
});
