// Experiment 3, step 4: what each kind of hook costs a session.
// Needs the listener running (node listen.mjs) and render-hooks.mjs run first.
// Runs `claude -p` from a clean environment three times each with no added hooks,
// only the HTTP hooks, and only the script hooks, round-robin so drift hits all three.
// Usage: node cost.mjs [rounds]
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const captured = join(here, "captured");
const rounds = Number(process.argv[2] ?? 3);
const variants = {
  none: null,
  http: join(captured, "hooks-http.json"),
  script: join(captured, "hooks-script.json"),
};
for (const file of Object.values(variants)) {
  if (file && !existsSync(file)) throw new Error(`${file} is missing: run node render-hooks.mjs first`);
}
try {
  await fetch("http://127.0.0.1:47823/");
} catch {
  throw new Error("the listener is not running: start node listen.mjs first");
}

const work = mkdtempSync(join(tmpdir(), "lobby-exp3-cost-"));
const words = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"];
for (let i = 1; i <= 20; i++) {
  const text = Array.from({ length: 10 + i }, (_, j) => words[(i + j) % words.length]).join(" ");
  writeFileSync(join(work, `file-${String(i).padStart(2, "0")}.txt`), text + "\n");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const capturedFor = (sessionId) =>
  readdirSync(captured)
    .filter((f) => /^\d+-/.test(f))
    .map((f) => JSON.parse(readFileSync(join(captured, f), "utf8")))
    .filter((c) => c.body?.session_id === sessionId);

const runs = [];
for (let round = 1; round <= rounds; round++) {
  for (const [variant, settings] of Object.entries(variants)) {
    const args = ["-i", `HOME=${process.env.HOME}`, `PATH=${process.env.PATH}`, `USER=${process.env.USER}`,
      "claude", "-p", "read every file here and count the words", "--output-format", "json"];
    if (settings) args.push("--settings", settings);
    const started = Date.now();
    const r = spawnSync("/usr/bin/env", args, { cwd: work, encoding: "utf8", timeout: 600_000 });
    const wallMs = Date.now() - started;
    let result = {};
    try {
      result = JSON.parse(r.stdout);
    } catch {
      result = { unparsed_stdout: r.stdout.slice(0, 500) };
    }
    await sleep(3000); // async script hooks may land after the program exits
    const events = result.session_id ? capturedFor(result.session_id) : [];
    const row = {
      round,
      variant,
      exit: r.status,
      wall_ms: wallMs,
      duration_ms: result.duration_ms,
      total_cost_usd: result.total_cost_usd,
      is_error: result.is_error,
      session_id: result.session_id,
      events: events.map((e) => `${e.path}:${e.body.hook_event_name}`),
      stderr: r.stderr.trim().slice(0, 1000),
    };
    runs.push(row);
    console.log(`round ${round} ${variant.padEnd(6)} exit=${r.status} duration_ms=${row.duration_ms} wall_ms=${wallMs} events=${row.events.length}`);
    if (row.stderr) console.log(`  stderr: ${row.stderr}`);
  }
}

const median = (xs) => {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const summary = Object.fromEntries(
  Object.keys(variants).map((v) => {
    const rs = runs.filter((r) => r.variant === v);
    return [v, { median_duration_ms: median(rs.map((r) => r.duration_ms)), median_wall_ms: median(rs.map((r) => r.wall_ms)) }];
  }),
);
writeFileSync(join(captured, "cost-results.json"), JSON.stringify({ claude_version: spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout.trim(), summary, runs }, null, 2));
console.log(JSON.stringify(summary, null, 2));
