// Throwaway: what Electron's main process sees of a trackpad gesture that the page cannot.
// A page that handles the wheel itself (as a map does) is sent steps only: never "fingers lifted". This records, side
// by side, the page's wheel events and the main process's input events, each stamped as it reaches the page, into
// captured/trackpad.json. Run: electron experiments/11-trackpad-phases/main.cjs
const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const out = path.join(__dirname, "captured", "trackpad.json");

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 900,
    height: 640,
    title: "Trackpad test",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.on("input-event", (_event, input) => {
    if (input.type !== "mouseWheel" && !input.type.startsWith("gesture")) return;
    win.webContents.send("seen", { type: input.type, dx: input.deltaX, dy: input.deltaY, at: performance.timeOrigin + performance.now() });
  });
  ipcMain.on("save", (_event, rows) => {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(rows));
  });
  win.loadFile(path.join(__dirname, "page.html"));
});
app.on("window-all-closed", () => app.quit());
