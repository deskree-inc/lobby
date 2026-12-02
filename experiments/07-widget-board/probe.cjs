// Throwaway probe: can a sandboxed, opaque-origin widget load its own files, and is everything else stopped?
// PROBE_CORS=1 adds `access-control-allow-origin: *` to every response.
// PROBE_TOP=1 loads the microapp as a top-level page with `sandbox allow-scripts` in its policy (the full-page case).
const { app, BrowserWindow, protocol, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const cors = process.env.PROBE_CORS === "1";
const top = process.env.PROBE_TOP === "1";
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "lobby-widget-probe-")));
const priv = process.env.PROBE_PRIV === "1"; // also supportFetchAPI and corsEnabled
protocol.registerSchemesAsPrivileged([{
  scheme: "lobby-app",
  privileges: priv ? { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } : { standard: true, secure: true },
}]);

const tickets = new Set(["once"]);
const policy = (host) =>
  `default-src 'none'; script-src lobby-app://${host}; style-src lobby-app://${host}; img-src lobby-app://${host}; ` +
  `connect-src lobby-app://${host}; frame-src 'none'; form-action 'none'; base-uri 'none'` +
  (top ? "; sandbox allow-scripts" : "");

const files = {
  "/": ["text/html", `<!doctype html><meta charset=utf-8><link rel=stylesheet href="style.css">
<img id=img src="pic.svg"><script src="lobby-app://w1/x.js"></script>
<script type=module src="main.js"></script><script src="classic.js"></script>`],
  "/style.css": ["text/css", "body{--probe:applied}"],
  "/pic.svg": ["image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>`],
  "/dep.js": ["text/javascript", "export const dep = 'imported';"],
  "/main.js": ["text/javascript", "import { dep } from './dep.js'; window.moduleRan = dep;"],
  "/data.json": ["application/json", `{"ok":true}`],
  "/x.js": ["text/javascript", "window.leak = true;"],
  "/classic.js": ["text/javascript", `
const violations = [];
addEventListener('securitypolicyviolation', (e) => violations.push(e.violatedDirective + ' ' + e.blockedURI));
const settle = (p) => p.then(() => 'ok', (e) => 'failed ' + e.name);
setTimeout(async () => {
  const img = document.getElementById('img');
  const nested = document.createElement('iframe'); nested.srcdoc = '<p>x</p>'; document.body.append(nested);
  const report = {
    origin, typeofRequire: typeof require,
    css: getComputedStyle(document.body).getPropertyValue('--probe').trim() || 'not applied',
    image: img.naturalWidth > 0 ? 'loaded' : 'not loaded',
    moduleRan: window.moduleRan || 'no',
    otherMicroappScriptRan: window.leak === true,
    fetchOwnFile: await settle(fetch('data.json')),
    fetchOtherMicroapp: await settle(fetch('lobby-app://w1/x.js')),
    fetchOutside: await settle(fetch('https://example.com')),
    storage: (() => { try { localStorage.setItem('a', '1'); return 'available'; } catch (e) { return 'refused ' + e.name; } })(),
  };
  await new Promise((r) => setTimeout(r, 300));
  report.violations = violations;
  window.lobby.report(report);
  setTimeout(() => { location.href = (window.__second ? 'lobby-app://w1/' : 'lobby-app://w1/?t=once'); }, 300);
}, 800);`],
};

app.whenReady().then(() => {
  protocol.handle("lobby-app", (request) => {
    const url = new URL(request.url);
    if (url.host === "board") {
      return new Response(`<!doctype html><iframe sandbox="allow-scripts" src="lobby-app://w0/${process.env.PROBE_TICKET === "1" ? "?t=once" : ""}"></iframe>`, {
        headers: { "content-type": "text/html", "content-security-policy": "default-src 'none'; frame-src " + (process.env.PROBE_LOOSE_BOARD === "1" ? "lobby-app:" : "lobby-app://w0") },
      });
    }
    const file = files[url.pathname];
    if (!file) return new Response("", { status: 404 });
    // PROBE_TICKET=1: a document is served only for a one-time ticket that Lobby issued.
    if (process.env.PROBE_TICKET === "1" && file[0] === "text/html") {
      const ticket = url.searchParams.get("t");
      console.log("DOC " + url.host + " ticket=" + ticket + " dest=" + request.headers.get("sec-fetch-dest"));
      if (!tickets.delete(ticket)) return new Response("", { status: 403 });
    }
    const headers = { "content-type": file[0], "content-security-policy": policy(url.host) };
    if (cors) headers["access-control-allow-origin"] = "*";
    return new Response(file[1], { headers });
  });

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true,
      preload: path.join(__dirname, "probe-preload.cjs"),
    },
  });
  let navigationStopped = false;
  if (process.env.PROBE_WEBREQ === "1") {
    win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const stop = details.resourceType === "subFrame" && new URL(details.url).host === "w1";
      if (details.url.includes("w1/")) console.log("WEBREQ " + details.resourceType + " " + details.url + " cancel=" + stop);
      callback({ cancel: stop });
    });
  }
  const guard = (event) => {
    if (new URL(event.url).host !== "w0") { navigationStopped = true; event.preventDefault(); }
  };
  win.webContents.on("will-frame-navigate", guard);
  for (const name of ["will-frame-navigate", "will-navigate", "did-start-navigation", "did-frame-navigate"]) {
    win.webContents.on(name, (event, ...rest) => {
      const url = typeof rest[0] === "string" ? rest[0] : event.url;
      if (url && url.includes("w1")) console.log("EVENT " + name + " " + url + " isMainFrame=" + (event.isMainFrame ?? rest[2]));
    });
  }
  // Identity: what does the main process see for the widget's frame before and after a blocked navigation?
  const seen = [];
  const note = (when) => {
    for (const f of win.webContents.mainFrame.framesInSubtree.slice(1))
      seen.push({ when, node: f.frameTreeNodeId, token: f.frameToken?.slice(0, 6), pid: f.processId, routing: f.routingId, url: f.url, origin: f.origin });
  };
  win.webContents.on("did-start-navigation", (details) => {
    if (!details.isMainFrame) seen.push({ when: "did-start-navigation", node: details.frame?.frameTreeNodeId, url: details.url });
  });
  setTimeout(() => note("after first load"), 600);
  setTimeout(() => { note("after blocked navigation"); console.log("IDENTITY " + JSON.stringify(seen)); }, 3000);
  ipcMain.on("report", (event, report) => {
    console.log("REPORT " + JSON.stringify({ cors, top, priv, frame: event.senderFrame.url, pid: event.senderFrame.processId, ...report }));
  });
  win.loadURL(top ? "lobby-app://w0/" : "lobby-app://board/");
  setTimeout(async () => {
    const all = win.webContents.mainFrame.framesInSubtree;
    const frames = all.map((f) => f.url);
    const bodies = await Promise.all(all.slice(1).map((f) => f.executeJavaScript("document.documentElement.outerHTML.length + ' chars, lobby=' + typeof window.lobby").catch((e) => "no script: " + e.message)));
    console.log("AFTER " + JSON.stringify({ navigationStopped, frames, bodies }));
    app.quit();
  }, 3500);
});
