const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("lobby", {
  sessions: { onChange: (cb) => ipcRenderer.on("sessions", (_e, rows) => cb(rows)) },
});
