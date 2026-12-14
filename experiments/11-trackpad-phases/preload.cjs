const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("probe", {
  onSeen(fn) { ipcRenderer.on("seen", (_event, message) => fn(message)); },
  save(rows) { ipcRenderer.send("save", rows); },
});
