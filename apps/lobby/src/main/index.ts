import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import { SKELETON_EVENT, startSkeleton } from "./skeleton";

// Tests and measurements keep the profile in a temp folder of their own.
if (process.env.LOBBY_USER_DATA) {
  app.setPath("userData", process.env.LOBBY_USER_DATA);
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // Electron grants every web permission by default; refuse them all before any page loads.
  const { session } = mainWindow.webContents;
  session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);

  // The footprint script times the start up to this line; it is the only standard output.
  mainWindow.on("ready-to-show", () => {
    process.stdout.write("first-paint\n");
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  // electron-vite dev serves the renderer with hot reload; a build loads the local file.
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

app.whenReady().then(() => {
  createWindow();

  // The walking skeleton until Task 11 replaces it. A failure to start leaves the window working.
  startSkeleton({
    dir: app.getPath("userData"),
    scriptPath: join(__dirname, "../../../../experiments/03-hooks/hook-forward.sh"),
    onEvent: (e) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(SKELETON_EVENT, e);
      }
    },
  }).then(
    (skeleton) => app.on("will-quit", () => void skeleton.close()),
    () => process.stderr.write("lobby: the walking skeleton did not start\n"),
  );

  app.on("activate", () => {
    // On macOS the app stays open with no windows; clicking the dock icon opens one again.
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Quit when all windows are closed, except on macOS, where apps stay open until Cmd + Q.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
