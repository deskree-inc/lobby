// Throwaway spike: what does a live widget cost, hosted three ways?
// SPIKE_VARIANT = none | view | frame | frame0, SPIKE_COUNT = number of widgets.
//   view   : each widget is its own WebContentsView over the shell page
//   frame  : shell page + one board view holding a sandboxed iframe per widget
//   frame0 : the window's own page is the board (no separate shell page)
const { app, BrowserWindow, WebContentsView, protocol, ipcMain } = require("electron");
const path = require("node:path");

const variant = process.env.SPIKE_VARIANT || "none";
const count = Number(process.env.SPIKE_COUNT || 0);
if (process.env.SPIKE_USER_DATA) app.setPath("userData", process.env.SPIKE_USER_DATA);

protocol.registerSchemesAsPrivileged([{ scheme: "lobby-app", privileges: { standard: true, secure: true } }]);

const HEADER = 40, W = 260, H = 150, HANDLE = 26, GAP = 12;
const slot = (i) => ({
  x: GAP + (i % 3) * (W + GAP),
  y: HEADER + GAP + Math.floor(i / 3) * (H + HANDLE + GAP),
});

const css = `body{margin:0;font:13px -apple-system,sans-serif;background:#f6f6f4;color:#1d1d1b}
header{height:${HEADER}px;display:flex;align-items:center;justify-content:center;font-weight:600;color:#666;border-bottom:1px solid #ddd}
.card{position:absolute;width:${W}px;background:#fff;border:1px solid #ddd;border-radius:8px;overflow:hidden}
.handle{height:${HANDLE}px;line-height:${HANDLE}px;padding:0 10px;font-size:11px;color:#666;cursor:grab;background:#eee;user-select:none}
.body{height:${H}px}iframe{border:0;width:100%;height:${H}px;display:block}`;

const widgetPage = (i) => `<!doctype html><meta charset=utf-8><style>
body{margin:0;font:13px -apple-system,sans-serif;padding:10px;background:#fff}
h3{margin:0 0 6px;font-size:11px;text-transform:uppercase;color:#666}
.r{display:flex;justify-content:space-between;padding:4px 0;border-top:1px solid #eee}
.b{font-size:11px;padding:1px 6px;border-radius:9px;background:#fdf3e4;color:#b45309}</style>
<h3>Needs you</h3><div id=l>waiting for data</div>
<script>window.lobby.sessions.onChange(function(rows){document.getElementById('l').innerHTML=rows.map(function(r){
return '<div class=r><span>'+r.title+'</span><span class=b>'+r.status+'</span></div>'}).join('')})</script>`;

// Cards the page itself can drag. `frames` true: each card holds the widget as an iframe.
// `frames` false: the card body is empty and a native view is laid over it by the main process.
const cardsPage = (n, frames) => `<!doctype html><meta charset=utf-8><style>${css}</style>
<header>Lobby (${variant}, ${n})</header>
${Array.from({ length: n }, (_, i) => {
  const p = slot(i);
  return `<div class=card data-i=${i} style="left:${p.x}px;top:${p.y}px"><div class=handle>widget ${i + 1}</div>${
    frames ? `<iframe sandbox="allow-scripts" src="${variant.endsWith("s") ? `lobby-app://widgets/w${i}` : `lobby-app://w${i}/`}"></iframe>` : `<div class=body></div>`
  }</div>`;
}).join("")}
<script>
let drag=null;
addEventListener('pointerdown',e=>{const h=e.target.closest('.handle');if(!h)return;const c=h.parentElement;
  drag={c,dx:e.clientX-c.offsetLeft,dy:e.clientY-c.offsetTop};h.setPointerCapture(e.pointerId);
  document.querySelectorAll('iframe').forEach(f=>f.style.pointerEvents='none')});
addEventListener('pointermove',e=>{if(!drag)return;const x=e.clientX-drag.dx,y=e.clientY-drag.dy;
  drag.c.style.left=x+'px';drag.c.style.top=y+'px';
  if(window.shell)window.shell.move(Number(drag.c.dataset.i),x,y)});
addEventListener('pointerup',()=>{drag=null;document.querySelectorAll('iframe').forEach(f=>f.style.pointerEvents='')});
</script>`;

const secure = { sandbox: true, contextIsolation: true, nodeIntegration: false };
const widgetPreload = path.join(__dirname, "preload-widget.cjs");

app.whenReady().then(() => {
  protocol.handle("lobby-app", (request) => {
    const host = new URL(request.url).host;
    let html;
    if (host === "shell") html = cardsPage(variant === "view" ? count : 0, false);
    else if (host === "board") html = cardsPage(count, true);
    else html = widgetPage(Number(host.slice(1)));
    return new Response(html, {
      headers: { "content-type": "text/html", "content-security-policy": "connect-src 'none'" },
    });
  });

  const boardInWindow = variant.startsWith("frame0");
  const win = new BrowserWindow({
    width: 860, height: 620, show: false,
    webPreferences: boardInWindow
      ? { ...secure, nodeIntegrationInSubFrames: true, preload: widgetPreload }
      : { ...secure, preload: path.join(__dirname, "preload-shell.cjs") },
  });
  win.once("ready-to-show", () => {
    win.showInactive();
    console.log("first-paint");
  });
  win.loadURL(boardInWindow ? "lobby-app://board/" : "lobby-app://shell/");

  const views = [];
  let board = null;
  if (variant === "view") {
    for (let i = 0; i < count; i++) {
      const view = new WebContentsView({ webPreferences: { ...secure, preload: widgetPreload } });
      const p = slot(i);
      view.setBounds({ x: p.x + 1, y: p.y + HANDLE + 1, width: W - 2, height: H });
      win.contentView.addChildView(view);
      view.webContents.loadURL(`lobby-app://w${i}/`);
      views.push(view);
    }
    ipcMain.on("move", (_e, i, x, y) => {
      views[i]?.setBounds({ x: Math.round(x) + 1, y: Math.round(y) + HANDLE + 1, width: W - 2, height: H });
    });
  } else if (variant === "frame") {
    board = new WebContentsView({
      webPreferences: { ...secure, nodeIntegrationInSubFrames: true, preload: widgetPreload },
    });
    const fit = () => {
      const [w, h] = win.getContentSize();
      board.setBounds({ x: 0, y: 0, width: w, height: h });
    };
    fit();
    win.on("resize", fit);
    win.contentView.addChildView(board);
    board.webContents.loadURL("lobby-app://board/");
  }

  // The session feed: every 5 s each widget gets three rows, as the glance widget would.
  let tick = 0;
  const feed = () => {
    tick++;
    const rows = [
      { title: "repo-a", status: tick % 2 ? "waiting" : "running" },
      { title: "repo-b", status: "idle" },
      { title: "repo-c", status: "finished" },
    ];
    for (const view of views) view.webContents.send("sessions", rows);
    const holder = board ? board.webContents : boardInWindow ? win.webContents : null;
    if (holder) for (const frame of holder.mainFrame.frames) frame.send("sessions", rows);
  };
  setTimeout(feed, 1500);
  setInterval(feed, 5000);

  // SPIKE_CHECK=1: print what each widget shows after 4 s, then quit.
  if (process.env.SPIKE_CHECK) {
    setTimeout(async () => {
      const read = "document.getElementById('l').textContent + ' | origin ' + origin + ' | fetch ' + await fetch('https://example.com').then(()=>'ok',()=>'blocked')";
      const js = `(async()=>${read})()`;
      const holder = board ? board.webContents : boardInWindow ? win.webContents : null;
      const targets = holder ? holder.mainFrame.frames : views.map((v) => v.webContents.mainFrame);
      for (const t of targets) console.log("check", t.url, "pid", t.processId, await t.executeJavaScript(js));
      app.quit();
    }, 4000);
  }

  // Per-process memory, as Electron sees it, for the write-up.
  setTimeout(() => {
    const metrics = app.getAppMetrics().map((m) => ({ type: m.type, mb: Math.round(m.memory.workingSetSize / 102.4) / 10 }));
    console.error("metrics " + JSON.stringify(metrics));
  }, 45000);
});

app.on("window-all-closed", () => app.quit());
