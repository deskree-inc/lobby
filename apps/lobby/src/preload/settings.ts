// The settings view's preload, run in that view's page only. It gives window.lobbySettings and nothing else;
// the main process checks that every call comes from the settings view's own frame. A sandboxed preload
// cannot import src/shared/ipc.ts, so the channel names are repeated here as literals.
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";

const NOT_A_FOLDER = "Lobby could not tell where that folder is. Choose it instead.";
const NOT_A_FILE = "Lobby could not tell where that file is. Choose it instead.";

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
  agentStatus: (id: unknown) => ipcRenderer.invoke("agent:status", id),
  agentPlan: (id: unknown) => ipcRenderer.invoke("agent:plan", id),
  agentConnect: (id: unknown) => ipcRenderer.invoke("agent:connect", id),
  agentDisconnect: (id: unknown) => ipcRenderer.invoke("agent:disconnect", id),
  taskModel: () => ipcRenderer.invoke("config:task-model"),
  setTaskModel: (model: unknown) => ipcRenderer.invoke("config:set-task-model", model),
  taskAgent: () => ipcRenderer.invoke("config:task-agent"),
  setTaskAgent: (id: unknown) => ipcRenderer.invoke("config:set-task-agent", id),
  taskChoices: (id: unknown) => ipcRenderer.invoke("config:task-choices", id),
  openAgentPage: (id: unknown) => ipcRenderer.invoke("settings:agent-page", id),
  setTaskChoice: (id: unknown, choice: unknown) => ipcRenderer.invoke("config:set-task-choice", id, choice),
  openedDays: () => ipcRenderer.invoke("config:opened-days"),
  general: () => ipcRenderer.invoke("settings:general"),
  setGeneral: (patch: unknown) => ipcRenderer.invoke("settings:set-general", patch),
  microapps: () => ipcRenderer.invoke("settings:microapps"),
  setPermission: (id: unknown, key: unknown, on: unknown) => ipcRenderer.invoke("settings:set-permission", id, key, on),
  setCap: (id: unknown, cap: unknown) => ipcRenderer.invoke("settings:set-cap", id, cap),
  usage: () => ipcRenderer.invoke("settings:usage"),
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
  chooseArtifact: () => ipcRenderer.invoke("settings:choose-artifact"),
  importArtifactLink: (url: unknown, claude: unknown) => ipcRenderer.invoke("settings:import-artifact-link", url, claude),
  stopArtifactLink: () => ipcRenderer.invoke("settings:stop-artifact-link"),
  importDroppedArtifact(file: File): Promise<unknown> {
    let path: string;
    try {
      path = webUtils.getPathForFile(file);
    } catch {
      path = "";
    }
    if (path === "") return Promise.reject(new Error(NOT_A_FILE));
    return ipcRenderer.invoke("settings:import-dropped-artifact", path);
  },
  importGit: (url: unknown, subfolder?: unknown) => ipcRenderer.invoke("settings:import-git", url, subfolder),
  openCommunity: (view?: string | null) => void ipcRenderer.invoke("settings:open-community", view).catch(() => undefined),
  communityApp: (id: string) => ipcRenderer.invoke("settings:community-app", id),
  // An app made in Community (ADR 0104): its review, and its name and icon while that is made ready.
  stageMaking: (id: unknown) => ipcRenderer.invoke("settings:stage-making", id),
  makingApp: (id: unknown) => ipcRenderer.invoke("settings:making-app", id),
  communityPlace: () => ipcRenderer.invoke("settings:community-place"),
  openDocs: () => void ipcRenderer.invoke("settings:open-docs").catch(() => undefined),
  docsPlace: () => ipcRenderer.invoke("settings:docs-place"),
  closeDocs: () => void ipcRenderer.invoke("settings:close-docs").catch(() => undefined),
  home: () => void ipcRenderer.invoke("settings:home").catch(() => undefined),
  approveImport: (token: unknown, on: unknown) => ipcRenderer.invoke("settings:approve-import", token, on),
  discardImport: (token: unknown) => ipcRenderer.invoke("settings:discard-import", token),
  checkForUpdate: (id: unknown) => ipcRenderer.invoke("settings:check-for-update", id),
  updateAll: () => ipcRenderer.invoke("settings:update-all"),
  updateAllState: () => ipcRenderer.invoke("settings:update-all-state"),
  removeMicroapp: (id: unknown) => ipcRenderer.invoke("settings:remove-microapp", id),
  launcherStatus: () => ipcRenderer.invoke("settings:launcher-status"),
  installLauncher: () => ipcRenderer.invoke("settings:install-launcher"),
  removeLauncher: () => ipcRenderer.invoke("settings:remove-launcher"),
  // Shared sessions (stage 4 Task 93). copyInvitation resolves to nothing: the main process writes the clipboard.
  sessions: {
    settings: () => ipcRenderer.invoke("settings:sessions-settings"),
    setSettings: (patch: unknown) => ipcRenderer.invoke("settings:sessions-set-settings", patch),
    readInvitation: (text: unknown) => ipcRenderer.invoke("settings:sessions-read-invitation", text),
    // The invitation a lobby: link brought, as readInvitation gives it with a token for joinPending, or undefined (Tasks 108
    // and 101).
    pendingInvitation: () => ipcRenderer.invoke("settings:sessions-pending-invitation"),
    join: (text: unknown, name: unknown) => ipcRenderer.invoke("settings:sessions-join", text, name),
    // join for the invitation a link brought, whose text stays in the main process, given the token pendingInvitation gave
    // with the summary the person saw (Task 101).
    joinPending: (name: unknown, token: unknown) => ipcRenderer.invoke("settings:sessions-join-pending", name, token),
    list: () => ipcRenderer.invoke("settings:sessions-list"),
    copyInvitation: (microapp: unknown) => ipcRenderer.invoke("settings:sessions-copy-invitation", microapp),
    remove: (microapp: unknown, participant: unknown) => ipcRenderer.invoke("settings:sessions-remove", microapp, participant),
    leave: (microapp: unknown) => ipcRenderer.invoke("settings:sessions-leave", microapp),
    // One ping to the relay in settings, only when the person clicks Check again (Task 115).
    checkRelay: () => ipcRenderer.invoke("settings:sessions-check-relay"),
  },
  // The Privacy page (widget board plan Task 113). No call passes anything: what is cleared or shown is the main process's.
  privacy: {
    clearSessions: () => ipcRenderer.invoke("settings:privacy-clear-sessions"),
    clearOpens: () => ipcRenderer.invoke("settings:privacy-clear-opens"),
    backups: () => ipcRenderer.invoke("settings:privacy-backups"),
    showBackups: () => ipcRenderer.invoke("settings:privacy-show-backups"),
    showFolder: () => ipcRenderer.invoke("settings:privacy-show-folder"),
  },
  // Settings › Components (ADR 0091). The ids are checked in the main process.
  components: {
    list: () => ipcRenderer.invoke("settings:components"),
    remove: (id: unknown) => ipcRenderer.invoke("settings:components-remove", id),
    showFolder: () => ipcRenderer.invoke("settings:components-show-folder"),
    onChange(cb: () => void): () => void {
      const listener = () => cb();
      ipcRenderer.on("settings:components-changed", listener);
      return () => {
        ipcRenderer.removeListener("settings:components-changed", listener);
      };
    },
  },
  // Lobby's own updates (ADR 0071). Nothing passes anything but the automatic-checks switch.
  updates: {
    state: () => ipcRenderer.invoke("settings:updates"),
    check: () => ipcRenderer.invoke("settings:updates-check"),
    install: () => ipcRenderer.invoke("settings:updates-install"),
    setAutomatic: (on: unknown) => ipcRenderer.invoke("settings:updates-set-automatic", on),
    openReleases: () => ipcRenderer.invoke("settings:updates-releases"),
  },
  onUpdatesChange(cb: () => void): () => void {
    const listener = () => cb();
    ipcRenderer.on("settings:updates-changed", listener);
    return () => {
      ipcRenderer.removeListener("settings:updates-changed", listener);
    };
  },
  onMicroappsChange(cb: () => void): () => void {
    const listener = () => cb();
    ipcRenderer.on("settings:microapps-changed", listener);
    return () => {
      ipcRenderer.removeListener("settings:microapps-changed", listener);
    };
  },
  chrome: () => ipcRenderer.invoke("settings:chrome"),
  setPanelWidth: (width: number) => void ipcRenderer.invoke("settings:panel-width", width).catch(() => undefined),
  // The side panels' width dragged on Home while this view was made ahead and not yet shown.
  onPanelWidth(cb: (width: number) => void): () => void {
    const listener = (_event: IpcRendererEvent, width: unknown) => { if (typeof width === "number") cb(width); };
    ipcRenderer.on("settings:panel-width-changed", listener);
    return () => {
      ipcRenderer.removeListener("settings:panel-width-changed", listener);
    };
  },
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
  // Install in the Community tab while settings was open: the page opens that app's review (ADR 0056).
  onCommunityAdd(cb: (id: string) => void): () => void {
    const listener = (_event: unknown, id: unknown) => { if (typeof id === "string") cb(id); };
    ipcRenderer.on("settings:community-add", listener);
    return () => {
      ipcRenderer.removeListener("settings:community-add", listener);
    };
  },
  // Review and add on an app made in Community, while settings was open (ADR 0104).
  onMakingAdd(cb: (id: string) => void): () => void {
    const listener = (_event: unknown, id: unknown) => { if (typeof id === "string") cb(id); };
    ipcRenderer.on("settings:making-add", listener);
    return () => {
      ipcRenderer.removeListener("settings:making-add", listener);
    };
  },
  // A lobby: link came while settings was open: the page shows the join step again (Task 101).
  onJoinStep(cb: () => void): () => void {
    const listener = () => cb();
    ipcRenderer.on("settings:join-step", listener);
    return () => {
      ipcRenderer.removeListener("settings:join-step", listener);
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
