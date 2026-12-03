// The transport page's preload, run in Lobby's own page for direct connections only. It gives window.lobbyTransport
// and nothing else: the four calls the main process makes to the page, the page's three events and its word that it
// is ready. The main process answers only the transport page's own frame and checks every argument. A sandboxed
// preload cannot import src/shared/ipc.ts, so the channel names are literals.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

const on = (channel: string, cb: (...args: unknown[]) => void) => {
  ipcRenderer.on(channel, (_event: IpcRendererEvent, ...args: unknown[]) => cb(...args));
};
const tell = (channel: string, ...args: unknown[]) => {
  ipcRenderer.invoke(channel, ...args).catch(() => undefined);
};

contextBridge.exposeInMainWorld("lobbyTransport", {
  onConnect: (cb: (...args: unknown[]) => void) => on("transport:connect", cb),
  onSignal: (cb: (...args: unknown[]) => void) => on("transport:signal", cb),
  onSend: (cb: (...args: unknown[]) => void) => on("transport:send", cb),
  onClose: (cb: (...args: unknown[]) => void) => on("transport:close", cb),
  ready: () => tell("transport:ready"),
  signal: (session: unknown, peer: unknown, s: unknown) => tell("transport:on-signal", session, peer, s),
  // Answered once the main process has taken the bytes, so the page can count what still waits on it.
  data: (session: unknown, peer: unknown, kind: unknown, sealed: unknown) => ipcRenderer.invoke("transport:on-data", session, peer, kind, sealed),
  state: (session: unknown, peer: unknown, s: unknown) => tell("transport:on-state", session, peer, s),
});
