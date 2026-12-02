// node measure.mjs <electron binary> <variant> <count>
// Same method as scripts/measure-footprint.mjs (process-tree rss, cumulative CPU deltas),
// with a 60 s idle window and CPU over its last 30 s.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const [electron, variant, count] = process.argv.slice(2);
const here = path.dirname(fileURLToPath(import.meta.url));
const IDLE = 60, CPU_WINDOW = 30;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const cpuSeconds = (t) => t.split(":").reduce((a, p) => a * 60 + Number(p), 0);

function table() {
  const map = new Map();
  for (const line of execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss=,time="], { encoding: "utf8" }).split("\n")) {
    const [pid, ppid, rss, time] = line.trim().split(/\s+/);
    if (time) map.set(Number(pid), { ppid: Number(ppid), rss: Number(rss), cpu: cpuSeconds(time) });
  }
  return map;
}
function tree(root, t) {
  const out = new Map();
  if (!t.has(root)) return out;
  out.set(root, t.get(root));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, row] of t) if (!out.has(pid) && out.has(row.ppid)) { out.set(pid, row); grew = true; }
  }
  return out;
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "lobby-widget-spike-"));
const t0 = performance.now();
const child = spawn(electron, [path.join(here, "main.cjs")], {
  env: { ...process.env, SPIKE_VARIANT: variant, SPIKE_COUNT: count, SPIKE_USER_DATA: userData },
  stdio: ["ignore", "pipe", "pipe"],
});
let metrics = null, startMs = null;
child.stderr.setEncoding("utf8");
child.stderr.on("data", (c) => { const m = c.match(/metrics (\[.*\])/); if (m) metrics = JSON.parse(m[1]); });
await new Promise((resolve, reject) => {
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (c) => { if (c.includes("first-paint")) { startMs = Math.round(performance.now() - t0); resolve(); } });
  child.on("exit", () => reject(new Error("exited before first paint")));
  setTimeout(() => reject(new Error("no first paint in 30 s")), 30000);
});

const samples = [];
const from = performance.now();
for (let s = 0; s <= IDLE; s++) {
  await delay(Math.max(0, from + s * 1000 - performance.now()));
  samples.push(tree(child.pid, table()));
}
const last = samples.at(-1);
let cpu = 0;
for (let i = samples.length - CPU_WINDOW; i < samples.length; i++)
  for (const [pid, row] of samples[i]) { const b = samples[i - 1].get(pid); if (b) cpu += row.cpu - b.cpu; }
const memoryMb = Math.round(([...last.values()].reduce((a, r) => a + r.rss, 0) / 1024) * 10) / 10;

child.kill("SIGTERM");
await delay(3000);
for (const pid of last.keys()) { try { process.kill(pid, "SIGKILL"); } catch {} }
fs.rmSync(userData, { recursive: true, force: true });

const renderers = metrics ? metrics.filter((m) => m.type === "Tab" || m.type === "Renderer").map((m) => m.mb) : null;
console.log(JSON.stringify({
  variant, count: Number(count), memoryMb, idleCpuPercent: Math.round((cpu / CPU_WINDOW) * 10000) / 100,
  startMs, processes: last.size, rendererMb: renderers,
}));
