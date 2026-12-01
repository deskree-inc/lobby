// What the page gets from main: where macOS put the traffic lights, and whether the window is full screen.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shell', {
  chrome: ipcRenderer.sendSync('window-chrome'),
  fullScreen: ipcRenderer.sendSync('window-full'),
  onFullScreen: fn => ipcRenderer.on('full-screen', (_e, on) => fn(on)),
});
