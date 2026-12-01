// Throwaway probe: can an open microapp page be moved from Lobby's window into a window of its own, and back, keeping its state?
const { app, BaseWindow, BrowserWindow, WebContentsView } = require("electron");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "lobby-popout-probe-")));
app.whenReady().then(async () => {
  const lobby = new BrowserWindow({ show: false, width: 800, height: 600 });
  await lobby.loadURL("data:text/html,<p>board</p>");
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
  view.setBounds({ x: 0, y: 40, width: 800, height: 560 });
  lobby.contentView.addChildView(view);
  await view.webContents.loadURL("data:text/html,<input id=i><script>window.n=0</script>");
  // State that only this loaded page holds: a variable and what was typed into a field.
  await view.webContents.executeJavaScript("window.n = 41; document.getElementById('i').value = 'typed'; 0");
  const read = () => view.webContents.executeJavaScript("window.n + ':' + document.getElementById('i').value");
  const pid = () => view.webContents.getOSProcessId();
  await new Promise((r) => setTimeout(r, 500));
  const before = { n: await read(), pid: pid() };
  const own = new BaseWindow({ show: false, width: 800, height: 600 });
  lobby.contentView.removeChildView(view);
  own.contentView.addChildView(view);
  await new Promise((r) => setTimeout(r, 500));
  const out = { n: await read(), pid: pid() };
  own.contentView.removeChildView(view);
  lobby.contentView.addChildView(view);
  own.close();
  await new Promise((r) => setTimeout(r, 500));
  const back = { n: await read(), pid: pid(), destroyed: view.webContents.isDestroyed() };
  console.log("POPOUT " + JSON.stringify({ before, out, back, samePage: before.pid === out.pid && out.pid === back.pid && before.n === "41:typed" && out.n === before.n && back.n === before.n }));
  app.quit();
});
