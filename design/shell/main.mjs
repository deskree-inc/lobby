// A bare Electron window for the design system page, built like the IDE prototype's window.
// Throwaway: the real shell is built in apps/lobby by the stage 1-2 plan.
//
// native/window-style (copied from the IDE) gives the window Safari's window type: macOS draws its own
// corners and places the traffic lights. The page sizes its title bar from where the lights landed.
import { app, BrowserWindow, dialog, ipcMain, Menu, session } from 'electron';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { start } from '../serve.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const WIDTH = 1440, HEIGHT = 900;

const windowStyle = (() => {
  if (process.platform !== 'darwin') return null;
  try {
    return createRequire(import.meta.url)(join(here, 'native/window-style/build/Release/window_style.node'));
  } catch {
    console.info('Plain title bar: the native window style is not built (pnpm build:native).');
    return null;
  }
})();

let win = null, chrome = null;
ipcMain.on('window-chrome', e => { e.returnValue = chrome; });
ipcMain.on('window-full', e => { e.returnValue = !!win?.isFullScreen(); });

app.setName('Lobby Design System');

async function open() {
  const origin = await start();

  // Electron approves every web permission by default. Refuse them all.
  session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  win = new BrowserWindow({
    width: WIDTH, height: HEIGHT, minWidth: 960, minHeight: 600,
    show: false,
    backgroundColor: '#0b0b0b', titleBarStyle: 'hidden', acceptFirstMouse: true,
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  chrome = windowStyle?.useToolbarWindow(win.getNativeWindowHandle()) ?? null;
  if (chrome) { win.setWindowButtonPosition({ x: Math.round(chrome.lightsLeft), y: Math.round(chrome.lightsTop) }); win.setSize(WIDTH, HEIGHT); }
  if (process.env.SHELL_DEBUG) console.info('traffic lights', chrome);

  // Full screen: the lights are gone, so the page slides its title bar content to where they were.
  const full = () => { if (win && !win.isDestroyed()) win.webContents.send('full-screen', win.isFullScreen()); };
  win.on('enter-full-screen', full);
  win.on('leave-full-screen', full);

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // (the same origin exactly: a prefix match would let http://localhost:43101 or http://localhost:4310@elsewhere through)
  win.webContents.on('will-navigate', (e, url) => { if (URL.parse(url)?.origin !== origin) e.preventDefault(); });
  // The page blocks unload when there are unsaved changes. Ask instead of silently refusing to close.
  win.webContents.on('will-prevent-unload', e => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['Close without saving', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'You have unsaved changes.', detail: 'Save with ⌘S first to keep them in tokens.json.',
    });
    if (choice === 0) e.preventDefault();
  });
  win.on('closed', () => { win = null; });

  win.once('ready-to-show', () => win?.show());
  await win.loadURL(`${origin}/`);
}

app.whenReady().then(() => {
  if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]));
  return open();
}).catch((err) => {
  // nothing to show without the page: say why, and quit instead of lingering with no window
  dialog.showErrorBox('Lobby Design System could not start', String(err?.message || err));
  app.quit();
});
app.on('window-all-closed', () => app.quit());
