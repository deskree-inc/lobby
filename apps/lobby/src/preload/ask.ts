// The preload of Lobby's own dialog for a direct command, run in that dialog's window only. It gives window.lobbyAsk
// and nothing else: what to show, the person's answer, and the page's height so the window fits it. The main process
// answers only this dialog's own window and checks every argument. A sandboxed preload cannot import src/shared, so
// the channel names are literals.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("lobbyAsk", {
  details: () => ipcRenderer.invoke("ask:details"),
  answer: (choice: unknown) => ipcRenderer.invoke("ask:answer", choice).catch(() => undefined),
  fit: (height: unknown) => ipcRenderer.invoke("ask:fit", height).catch(() => undefined),
});
