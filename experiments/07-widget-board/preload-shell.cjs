const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("shell", { move: (i, x, y) => ipcRenderer.send("move", i, x, y) });
