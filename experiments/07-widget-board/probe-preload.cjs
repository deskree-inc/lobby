const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("lobby", { report: (r) => ipcRenderer.send("report", r) });
