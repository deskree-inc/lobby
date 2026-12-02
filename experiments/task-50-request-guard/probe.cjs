// Throwaway probe for Task 50: does session.webRequest.onBeforeRequest give a frame, for each kind of request a
// granted domain opens (fetch, WebSocket, image, font, media) from a sandboxed widget frame and from a sandboxed
// full page, that can be named by its place and token as recorded at its first commit? It also tries to start a
// worker from each page, and reports how that went. The target is a made-up name and every request to it is cancelled in the callback, so nothing leaves
// the machine. Run from the repo: apps/lobby/node_modules/.bin/electron experiments/task-50-request-guard/probe.cjs
const { app, BrowserWindow, WebContentsView, protocol, session, webFrameMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const TARGET = "probe.example.com";
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "lobby-guard-probe-")));
protocol.registerSchemesAsPrivileged([
  { scheme: "lobby-app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// The microapp's policy as Task 50 builds it for one granted domain, the target: a request the policy refuses
// never reaches onBeforeRequest.
const policy = (host) =>
  `default-src 'none'; worker-src lobby-app://${host}; script-src lobby-app://${host}; style-src lobby-app://${host}; img-src lobby-app://${host} https://${TARGET}; ` +
  `font-src lobby-app://${host} https://${TARGET}; connect-src lobby-app://${host} https://${TARGET} wss://${TARGET}; ` +
  `media-src https://${TARGET}; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts`;

const page = `<!doctype html><meta charset=utf-8><script src="main.js"></script>`;
// Waits for the main process to have recorded the frame, then asks the target once for each kind, each path naming
// the kind and its own site.
const KINDS = ["fetch", "websocket", "image", "font", "media"];
const script = `setTimeout(() => {
  const at = (kind) => "${TARGET}/" + kind + "-from-" + location.host;
  fetch("https://" + at("fetch")).catch(() => {});
  try { new WebSocket("wss://" + at("websocket")).onerror = () => {}; } catch {}
  new Image().src = "https://" + at("image");
  new FontFace("probe", "url(https://" + at("font") + ")").load().catch(() => {});
  const media = document.createElement("audio"); media.src = "https://" + at("media"); media.load();
  try {
    new Worker("worker.js").onerror = () => fetch("https://" + at("workererror")).catch(() => {});
  } catch (e) {
    fetch("https://" + at("worker" + e.name.toLowerCase())).catch(() => {});
  }
}, 800);`;
// A worker, if one starts, asks the target from inside it.
const workerScript = `fetch("https://${TARGET}/workerran-from-" + location.host).catch(() => {});`;

const recorded = {};                  // "widget" or "page" to the place and token at first commit
const seen = { widget: {}, page: {} }; // what onBeforeRequest gave for each kind of request

app.whenReady().then(() => {
  protocol.handle("lobby-app", (request) => {
    const url = new URL(request.url);
    if (url.host === "board") {
      return new Response(`<!doctype html><iframe sandbox="allow-scripts" src="lobby-app://m-widget/"></iframe>`, {
        headers: { "content-type": "text/html", "content-security-policy": "default-src 'none'; frame-src lobby-app://m-widget" },
      });
    }
    const body = url.pathname === "/" ? page : url.pathname === "/main.js" ? script : url.pathname === "/worker.js" ? workerScript : undefined;
    if (body === undefined) return new Response("", { status: 404 });
    const type = url.pathname === "/" ? "text/html" : "text/javascript";
    return new Response(body, { headers: { "content-type": type, "content-security-policy": policy(url.host) } });
  });

  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    let host;
    try {
      host = new URL(details.url).host;
    } catch {
      host = "";
    }
    if (host !== TARGET) return callback({});
    const match = /\/([a-z]+)-from-m-(widget|page)$/.exec(details.url);
    const frame = details.frame;
    const entry = { resourceType: details.resourceType, hasFrameKey: "frame" in details, frame: frame === undefined ? "undefined" : frame === null ? "null" : "WebFrameMain" };
    if (frame) {
      try {
        entry.node = frame.frameTreeNodeId;
        entry.token = frame.frameToken;
      } catch (e) {
        entry.error = String(e);
      }
    }
    if (match && !seen[match[2]][match[1]]) seen[match[2]][match[1]] = entry;
    callback({ cancel: true });
  });

  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true },
  });
  win.webContents.on("did-frame-navigate", (_event, url, _code, _status, isMainFrame, processId, routingId) => {
    if (isMainFrame || recorded.widget) return;
    const frame = webFrameMain.fromId(processId, routingId);
    if (frame && url.startsWith("lobby-app://m-widget/")) recorded.widget = { node: frame.frameTreeNodeId, token: frame.frameToken };
  });
  win.loadURL("lobby-app://board/");

  // A full page, the shape surfaces.ts uses: a WebContentsView in the window, its policy carrying the sandbox.
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.contentView.addChildView(view);
  view.webContents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame) => {
    if (!isMainFrame || recorded.page) return;
    const frame = view.webContents.mainFrame;
    recorded.page = { node: frame.frameTreeNodeId, token: frame.frameToken };
  });
  view.webContents.loadURL("lobby-app://m-page/");

  setTimeout(() => {
    const verdict = (who, kind) => {
      const r = recorded[who];
      if (!r) return "not recorded";
      const e = seen[who][kind];
      if (!e) return "callback never fired";
      if (e.frame !== "WebFrameMain") return `frame ${e.frame}`;
      return e.node === r.node && e.token === r.token ? "named" : "place or token differ";
    };
    const result = { electron: process.versions.electron };
    for (const who of ["widget", "page"]) {
      result[who] = { recorded: recorded[who], seen: seen[who], verdict: Object.fromEntries(KINDS.map((k) => [k, verdict(who, k)])),
        worker: Object.keys(seen[who]).filter((k) => k.startsWith("worker")) };
    }
    result.result = ["widget", "page"].every((who) => KINDS.every((k) => result[who].verdict[k] === "named")) ? "PASS" : "FAIL";
    console.log("RESULT " + JSON.stringify(result));
    app.quit();
  }, 3000);
});
