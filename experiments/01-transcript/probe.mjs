// Experiment 1, step 1: can a `claude` program launched from a clean environment
// see the meeting feature at all? Asks it to list its meeting-related tools and
// prints the answer. The raw reply goes to captured/probe.json (git-ignored).
// Usage: node probe.mjs
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const captured = join(here, "captured");
mkdirSync(captured, { recursive: true });

const PROMPT =
  "List the exact names of the tools available to you that relate to meetings, calls or transcripts. " +
  "Print one name per line. If there are none, print the single word NONE.";

// A clean environment, as defined at the top of Part A of the plan.
const run = spawnSync(
  "env",
  ["-i", `HOME=${process.env.HOME}`, `PATH=${process.env.PATH}`, `USER=${process.env.USER}`, "claude", "-p", PROMPT, "--output-format", "json"],
  { encoding: "utf8", timeout: 5 * 60_000 },
);

if (run.error || run.status !== 0) {
  console.log(`probe: claude did not run cleanly (status ${run.status}${run.error ? `, ${run.error.code}` : ""})`);
  writeFileSync(join(captured, "probe.json"), run.stdout ?? "");
  process.exit(1);
}

writeFileSync(join(captured, "probe.json"), run.stdout);
let reply;
try {
  reply = JSON.parse(run.stdout);
} catch {
  console.log("probe: output was not JSON; see captured/probe.json");
  process.exit(1);
}
console.log(`duration_ms: ${reply.duration_ms}  total_cost_usd: ${reply.total_cost_usd}  is_error: ${reply.is_error}`);
console.log("--- answer ---");
console.log(reply.result);
