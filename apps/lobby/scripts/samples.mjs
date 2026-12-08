// Runs Lobby on the sample microapps, so Home has something on it: `pnpm --filter lobby samples`.
// The profile lives in apps/lobby/.samples-profile (ignored by git) and keeps what you change between runs.
// `--fresh` throws it away and starts again from samples/board.json and samples/grants.json.
// The samples themselves are kept on your own machine, never in git: apps/lobby/samples holds board.json, grants.json
// and a microapps folder of your own.
// Connect writes to a stand-in settings file inside that profile, never to Claude Code's own.
// Lobby's own shipped microapps are there too: each run copies them, then the samples over them (a sample in a
// folder of the same name wins), into one folder inside the profile, since Lobby reads its microapps from one folder.
// `--watch` rebuilds on every save. A change to the settings page only closes and reopens settings, on the same
// section; any other change restarts Lobby. Settings is reopened through the board rather than reloaded, because the
// main process trusts only the first document each page loaded. It drives the pages through Chromium's debugging
// port, on 127.0.0.1 and only in this mode.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, watch } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const samples = join(app, "samples");
const profile = join(app, ".samples-profile");
const shipped = join(app, "../../microapps");
const inUse = join(profile, "microapps-in-use");

if (!existsSync(join(samples, "board.json")) || !existsSync(join(samples, "microapps"))) {
  console.error(`No samples in ${samples}: put board.json, grants.json and a microapps folder there (ignored by git).`);
  process.exit(1);
}
if (process.argv.includes("--fresh")) rmSync(profile, { recursive: true, force: true });
if (!existsSync(join(profile, "board.json"))) {
  mkdirSync(profile, { recursive: true });
  for (const file of ["board.json", "grants.json"]) copyFileSync(join(samples, file), join(profile, file));
}

rmSync(inUse, { recursive: true, force: true });
mkdirSync(inUse, { recursive: true });
for (const from of [shipped, join(samples, "microapps")]) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    rmSync(join(inUse, entry.name), { recursive: true, force: true });
    cpSync(join(from, entry.name), join(inUse, entry.name), { recursive: true });
  }
}

const env = {
  ...process.env,
  LOBBY_USER_DATA: profile,
  LOBBY_MICROAPPS_DIR: inUse,
  LOBBY_CLAUDE_SETTINGS: join(profile, "claude-settings.json"),
};

if (!process.argv.includes("--watch")) {
  const child = spawn("pnpm", ["run", "dev"], { cwd: app, stdio: "inherit", env });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code) => process.exit(code ?? 0));
} else {
  await watchMode();
}

async function watchMode() {
  const port = await freePort();
  const build = () => spawnSync("pnpm", ["exec", "electron-vite", "build", "--logLevel", "error"], { cwd: app, stdio: "inherit" }).status === 0;
  let child;
  let quitting = false;
  const start = () => {
    child = spawn("pnpm", ["exec", "electron", ".", `--remote-debugging-port=${port}`], { cwd: app, stdio: "inherit", env });
    child.on("exit", (code) => {
      // Closed by hand rather than by a restart: stop watching too.
      if (!quitting && child.exitCode !== null && !child.restarting) process.exit(code ?? 0);
    });
  };
  const restart = async () => {
    const old = child;
    old.restarting = true;
    const gone = new Promise((done) => old.once("exit", done));
    old.kill("SIGTERM");
    await gone;
    start();
  };
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { quitting = true; child?.kill(signal); process.exit(0); });

  if (!build()) process.exit(1);
  start();

  const roots = [join(app, "src"), join(app, "../../design")];
  const changed = new Set();
  let timer;
  let busy = Promise.resolve();
  for (const root of roots) {
    watch(root, { recursive: true }, (_event, name) => {
      if (name === null) return;
      changed.add(join(root, name));
      clearTimeout(timer);
      timer = setTimeout(() => { busy = busy.then(apply).catch((e) => console.error("[samples]", e)); }, 150);
    });
  }

  async function apply() {
    const files = [...changed];
    changed.clear();
    if (files.length === 0) return;
    if (!build()) return console.error("[samples] build failed; still running the last build");
    const settingsOnly = files.every((f) => relative(join(app, "src/renderer/settings"), f).split(sep)[0] !== "..");
    // A page that doesn't answer (closing, or mid-load) gets a restart instead.
    if (settingsOnly && await reopenSettings(port).catch(() => false)) return console.log("[samples] settings reopened");
    console.log("[samples] restarting Lobby");
    await restart();
  }
}

// Closes the settings view and has the board open it again on the section it showed. True when it did, or when
// settings was not open (its next opening loads the new build anyway).
async function reopenSettings(port) {
  let targets;
  try {
    targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  } catch {
    return false;
  }
  const settings = targets.find((t) => t.type === "page" && t.url.startsWith("lobby-app://settings/"));
  const board = targets.find((t) => t.type === "page" && t.url.startsWith("lobby-app://board/"));
  if (board === undefined) return false;
  if (settings === undefined) return true;
  const section = await evaluate(settings, `(() => {
    const dialog = document.querySelector("dialog[open] h3")?.textContent ?? "";
    if (dialog.startsWith("Add from a folder")) return "add-folder";
    if (dialog.startsWith("Add from git")) return "add-git";
    return document.querySelector("[aria-current=page]")?.textContent?.trim() === "Microapps" ? "microapps" : null;
  })()`);
  await evaluate(settings, "window.lobbySettings.close()");
  await new Promise((done) => setTimeout(done, 100));
  await evaluate(board, `window.lobbyBoard.openSettings(${section === null || section === undefined ? "" : JSON.stringify(section)})`);
  return true;
}

function evaluate(target, expression) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    socket.onmessage = (message) => {
      const reply = JSON.parse(message.data);
      if (reply.id !== 1) return;
      socket.close();
      resolve(reply.result?.result?.value);
    };
    socket.onerror = () => reject(new Error(`no answer from ${target.url}`));
    setTimeout(() => { socket.close(); reject(new Error(`no answer from ${target.url}`)); }, 3000);
  });
}

function freePort() {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}
