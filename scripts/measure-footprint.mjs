// Measures the footprint of the built Lobby app (ADR 0018).
// Usage: node scripts/measure-footprint.mjs <app folder>, after `pnpm --filter lobby exec electron-vite build`.
// Starts the app, leaves it untouched for two minutes, and prints one line of JSON:
// {"memoryMb": n, "idleCpuPercent": n, "startMs": n, "sizeMb": n}. Diagnostics go to standard error.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

const FIRST_PAINT_TIMEOUT_MS = 30_000;
const IDLE_SECONDS = 120;
const CPU_WINDOW_SECONDS = 60;
const EXIT_GRACE_MS = 10_000;
const MIB = 1024 * 1024;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (line) => process.stderr.write(`measure-footprint: ${line}\n`);

function fail(message) {
  log(message);
  process.exit(1);
}

// "M:SS.ss" or "H:MM:SS.ss", as macOS ps prints cumulative CPU time, in seconds.
function cpuSeconds(time) {
  return time.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

// Every process now running, keyed by PID.
function processTable() {
  const table = new Map();
  for (const line of execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss=,time="], { encoding: "utf8" }).split("\n")) {
    const [pid, ppid, rss, time] = line.trim().split(/\s+/);
    if (!time) continue;
    table.set(Number(pid), { ppid: Number(ppid), rssKib: Number(rss), cpu: cpuSeconds(time) });
  }
  return table;
}

// The root PID and every descendant, found by walking parent PIDs.
function treeOf(rootPid, table) {
  const tree = new Map();
  if (!table.has(rootPid)) return tree;
  tree.set(rootPid, table.get(rootPid));
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, row] of table) {
      if (!tree.has(pid) && tree.has(row.ppid)) {
        tree.set(pid, row);
        grew = true;
      }
    }
  }
  return tree;
}

// Total size of regular files under a folder; symlinks count as zero and are not followed.
function folderBytes(folder, skip = new Set()) {
  let total = 0;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (skip.has(full)) continue;
    if (entry.isDirectory()) total += folderBytes(full, skip);
    else if (entry.isFile()) total += fs.lstatSync(full).size;
  }
  return total;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const appDir = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (!appDir) fail("usage: node scripts/measure-footprint.mjs <app folder>");
if (!fs.existsSync(path.join(appDir, "out", "main", "index.js"))) {
  fail("the app is not built: run `pnpm --filter lobby exec electron-vite build` first");
}

const electronBinary = createRequire(path.join(appDir, "package.json"))("electron");
let bundle = electronBinary;
while (!bundle.endsWith(".app")) {
  const parent = path.dirname(bundle);
  if (parent === bundle) fail("the Electron binary is not inside an .app bundle");
  bundle = parent;
}
const outDir = path.join(appDir, "out");
const sizeBytes = folderBytes(bundle) + folderBytes(outDir, new Set([path.join(outDir, "test-results")]));

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "lobby-footprint-"));
const spawnedAt = performance.now();
const child = spawn(electronBinary, [appDir], {
  env: { ...process.env, LOBBY_USER_DATA: userData },
  stdio: ["ignore", "pipe", "inherit"],
});
let exited = false;
child.on("exit", () => {
  exited = true;
});

const firstPaint = new Promise((resolve, reject) => {
  let buffered = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffered += chunk;
    let newline;
    while ((newline = buffered.indexOf("\n")) !== -1) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (line === "first-paint") resolve(Math.round(performance.now() - spawnedAt));
      else process.stderr.write(`${line}\n`);
    }
  });
  child.on("exit", () => reject(new Error("the app exited before its first paint")));
  setTimeout(() => reject(new Error(`no first paint within ${FIRST_PAINT_TIMEOUT_MS / 1000} s`)), FIRST_PAINT_TIMEOUT_MS);
});

let startMs;
try {
  startMs = await firstPaint;
} catch (error) {
  for (const pid of treeOf(child.pid, processTable()).keys()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  while (!exited) await delay(100);
  fs.rmSync(userData, { recursive: true, force: true });
  fail(error.message);
}
log(`first paint after ${startMs} ms; leaving the app untouched for ${IDLE_SECONDS} s`);

// Sample once a second on a fixed schedule, so sampling time doesn't drift the window.
const samples = [];
const sampledFrom = performance.now();
for (let second = 0; second <= IDLE_SECONDS; second++) {
  await delay(Math.max(0, sampledFrom + second * 1000 - performance.now()));
  samples.push(treeOf(child.pid, processTable()));
}
const finalTree = samples[samples.length - 1];
if (finalTree.size === 0) {
  fs.rmSync(userData, { recursive: true, force: true });
  fail("the app exited during the idle window");
}

// CPU time used in the window's last 60 s, from per-process deltas between samples.
// A process counts from its first sample, so one started mid-window adds only what it used after.
let cpuInWindow = 0;
for (let i = samples.length - CPU_WINDOW_SECONDS; i < samples.length; i++) {
  for (const [pid, row] of samples[i]) {
    const before = samples[i - 1].get(pid);
    if (before) cpuInWindow += row.cpu - before.cpu;
  }
}
const idleCpuPercent = Math.round((cpuInWindow / CPU_WINDOW_SECONDS) * 100 * 100) / 100;
const rssKib = [...finalTree.values()].reduce((total, row) => total + row.rssKib, 0);
const memoryMb = Math.round(((rssKib * 1024) / MIB) * 10) / 10;
const sizeMb = Math.round((sizeBytes / MIB) * 10) / 10;

// Quit the app, then remove its profile: Chromium writes it during its own shutdown.
const treePids = [...finalTree.keys()];
child.kill("SIGTERM");
const termAt = performance.now();
while (!exited || treePids.some(isAlive)) {
  if (performance.now() - termAt > EXIT_GRACE_MS) {
    log(`the app had not exited ${EXIT_GRACE_MS / 1000} s after SIGTERM; sending SIGKILL`);
    for (const pid of treePids.filter(isAlive)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    while (!exited || treePids.some(isAlive)) await delay(100);
    break;
  }
  await delay(100);
}
fs.rmSync(userData, { recursive: true, force: true });

process.stdout.write(`{"memoryMb": ${memoryMb}, "idleCpuPercent": ${idleCpuPercent}, "startMs": ${startMs}, "sizeMb": ${sizeMb}}\n`);
