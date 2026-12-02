// Experiment 2: does a tool call supplied by Lobby work inside a sandboxed microapp page?
// Usage: electron main.mjs view|frame
// Prints TOOLS, INVOKE and RESULT lines, then quits on its own.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, protocol, session } from "electron";

const variant = process.argv[2];
if (variant !== "view" && variant !== "frame") {
  console.error("usage: electron main.mjs view|frame");
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, "preload.cjs");
const SCHEME = "lobby-app";
// One origin per microapp; the frame variant's host page has its own.
const APP_HOST = "exp02";
const SHELL_HOST = "shell";
const APP_ORIGIN = `${SCHEME}://${APP_HOST}`;
const SHELL_ORIGIN = `${SCHEME}://${SHELL_HOST}`;
const PAGE_URL = `${APP_ORIGIN}/index.html`;
const CSP = "connect-src 'none'";
const SHELL_HTML = `<!doctype html><meta charset="utf-8"><title>Lobby host</title>
<iframe sandbox="allow-scripts" src="${PAGE_URL}" width="760" height="520"></iframe>`;
const STEP_MS = 3000;
const LOAD_MS = 5000;
const OUTCOMES_MS = 8000;
const WATCHDOG_MS = 30000;

// An unpackaged Electron keeps its profile in the home directory; use a fresh temp folder.
// Chromium writes the profile during its own shutdown, after the last JavaScript runs,
// so a detached shell waits for this process to end and then removes the folder.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "lobby-exp02-"));
app.setPath("userData", userData);
spawn("/bin/sh", ["-c", 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; rm -rf -- "$2"', "sh", String(process.pid), userData], {
  detached: true,
  stdio: "ignore",
}).unref();

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);

let step = "app ready";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const within = (ms, promise, fallback) => Promise.race([promise, delay(ms).then(() => fallback)]);

// The shim's replies, matched to requests by id.
let nextId = 0;
const waiting = new Map();
ipcMain.on("lobby:reply", (_event, id, reply) => {
  waiting.get(id)?.(reply);
  waiting.delete(id);
});
function ask(frame, channel, ...args) {
  const id = ++nextId;
  const reply = new Promise((resolve) => waiting.set(id, resolve));
  frame.send(channel, id, ...args);
  return within(STEP_MS, reply, { ok: false, error: `no reply on ${channel} within ${STEP_MS} ms` });
}

// The page's shim announces itself; other frames' copies (the host page's) are ignored.
let shimFrame = null;
let modelContextInDocumentBefore = null;
const notes = [];
const shimReady = new Promise((resolve) => {
  ipcMain.on("lobby:shim-ready", (event, ready) => {
    if (event.senderFrame?.url !== PAGE_URL) return;
    shimFrame = event.senderFrame;
    modelContextInDocumentBefore = ready.modelContextInDocumentBefore;
    if (ready.installError) notes.push(`shim install error: ${ready.installError}`);
    resolve(true);
  });
});

async function readOutcomes(frame) {
  const read = () =>
    frame.executeJavaScript(
      `Object.fromEntries(["registration", "fetch", "require", "csp"].map((id) => [id, document.getElementById(id + "-outcome").textContent]))`,
    );
  const deadline = Date.now() + OUTCOMES_MS;
  let outcomes = await read();
  while (outcomes.fetch === "pending" && Date.now() < deadline) {
    await delay(100);
    outcomes = await read();
  }
  // A violation report may arrive just after the fetch settles.
  await delay(500);
  return read();
}

async function run() {
  const watchdog = setTimeout(() => {
    console.log(`TIMEOUT ${step}`);
    app.exit(1);
  }, WATCHDOG_MS);

  let fetchRequestSeen = false;
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (new URL(details.url).hostname === "example.com") fetchRequestSeen = true;
    callback({});
  });

  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url);
    const headers = { "Content-Security-Policy": CSP, "Content-Type": "text/html; charset=utf-8" };
    // Node's URL gives a custom scheme no origin, so match on the host.
    if (url.host === APP_HOST && url.pathname === "/index.html") {
      return new Response(fs.readFileSync(path.join(here, "page", "index.html")), { headers });
    }
    if (variant === "frame" && url.host === SHELL_HOST &&url.pathname === "/") {
      return new Response(SHELL_HTML, { headers });
    }
    return new Response("not found", { status: 404, headers });
  });

  let contents;
  if (variant === "view") {
    const win = new BaseWindow({ show: false, width: 800, height: 600 });
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: PRELOAD },
    });
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    contents = view.webContents;
  } else {
    const win = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      // nodeIntegrationInSubFrames only makes the sandboxed preload run in the iframe too.
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: true,
        preload: PRELOAD,
      },
    });
    contents = win.webContents;
  }

  step = "page load";
  const loaded = await within(
    LOAD_MS,
    contents.loadURL(variant === "view" ? PAGE_URL : `${SHELL_ORIGIN}/`).then(
      () => true,
      (error) => `load failed: ${error.code ?? error.name}`,
    ),
    `load did not finish within ${LOAD_MS} ms`,
  );
  if (loaded !== true) notes.push(loaded);

  step = "shim ready";
  if (!(await within(STEP_MS, shimReady, false))) notes.push(`shim did not reach the page within ${STEP_MS} ms`);
  const pageFrame = shimFrame ?? contents.mainFrame.framesInSubtree.find((frame) => frame.url === PAGE_URL) ?? null;

  step = "list tools";
  const listed = shimFrame ? await ask(shimFrame, "lobby:list-tools") : { ok: false, error: "no shim in the page" };
  const tools = listed.ok ? listed.value : [];
  if (!listed.ok) notes.push(`list: ${listed.error}`);
  console.log(`TOOLS ${JSON.stringify(tools)}`);

  step = "invoke add";
  const input = { a: 2, b: 3 };
  const invoked = shimFrame
    ? await ask(shimFrame, "lobby:invoke-tool", "add", input)
    : { ok: false, error: "no shim in the page" };
  const invokeResult = invoked.ok ? (invoked.value ?? null) : `error: ${invoked.error}`;
  console.log(`INVOKE add ${JSON.stringify(input)} -> ${invoked.ok ? JSON.stringify(invokeResult) : invokeResult}`);

  step = "page outcomes";
  const outcomes = pageFrame
    ? await readOutcomes(pageFrame).catch((error) => {
        notes.push(`outcomes: ${error?.message ?? error}`);
        return null;
      })
    : null;
  const unread = "unread";
  const fetchPageOutcome = outcomes?.fetch ?? unread;
  const cspViolation = outcomes && outcomes.csp !== "none" ? outcomes.csp.split(" ")[0] : null;
  const fetchRejected = fetchPageOutcome.startsWith("rejected");
  let fetchBlocked;
  if (fetchRequestSeen || fetchPageOutcome.startsWith("resolved")) fetchBlocked = false;
  else if (fetchRejected && cspViolation === "connect-src") fetchBlocked = true;
  else fetchBlocked = "unexplained";

  for (const note of notes) console.log(`NOTE ${note}`);
  const result = {
    variant,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    modelContextInDocumentBefore,
    registered: outcomes?.registration === "ok",
    listedAdd: tools.some((tool) => tool.name === "add"),
    invokeResult,
    fetchRequestSeen,
    cspViolation,
    fetchPageOutcome,
    fetchBlocked,
    typeofRequire: outcomes?.require ?? unread,
    loosened: [],
  };
  console.log(`RESULT ${JSON.stringify(result)}`);

  clearTimeout(watchdog);
  app.quit();
}

app.whenReady().then(run);
