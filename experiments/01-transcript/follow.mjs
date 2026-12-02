// Experiment 1, step 2: every 60 seconds for 10 minutes, ask a launched `claude`
// for the lines of the meeting in progress that it has not been shown yet,
// passing the last line seen. Each run logs wall-clock time, duration_ms,
// total_cost_usd and the new lines to captured/follow.ndjson (git-ignored).
// Never writes to any other place. Usage: node follow.mjs
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const captured = join(here, "captured");
mkdirSync(captured, { recursive: true });
const log = join(captured, "follow.ndjson");

const EVERY_MS = 60_000;
const RUNS = 10;
let lastLine = "";

const prompt = () =>
  "Using your meeting tools, read the transcript of the meeting in progress. " +
  (lastLine
    ? `I have already been shown everything up to and including this line, so return only the lines after it: ${JSON.stringify(lastLine)}. `
    : "I have not been shown any lines yet, so return the most recent lines. ") +
  "Print the new lines only, one per line, exactly as spoken, and nothing else. " +
  "If there are no new lines, print the single word NONE. If you have no meeting tools, print NOTOOLS.";

for (let i = 0; i < RUNS; i++) {
  const started = Date.now();
  const run = spawnSync(
    "env",
    ["-i", `HOME=${process.env.HOME}`, `PATH=${process.env.PATH}`, `USER=${process.env.USER}`, "claude", "-p", prompt(), "--output-format", "json"],
    { encoding: "utf8", timeout: EVERY_MS * 2 },
  );
  let reply = {};
  try {
    reply = JSON.parse(run.stdout);
  } catch {
    reply = { result: "", parse_error: true };
  }
  const text = String(reply.result ?? "").trim();
  const newLines = text === "NONE" || text === "NOTOOLS" || text === "" ? [] : text.split("\n");
  if (newLines.length) lastLine = newLines[newLines.length - 1];
  appendFileSync(
    log,
    JSON.stringify({
      run: i + 1,
      at: new Date(started).toISOString(),
      finished_at: new Date().toISOString(),
      duration_ms: reply.duration_ms ?? null,
      total_cost_usd: reply.total_cost_usd ?? null,
      status: run.status,
      note: text === "NONE" || text === "NOTOOLS" ? text : undefined,
      lines: newLines,
    }) + "\n",
  );
  console.log(`run ${i + 1}/${RUNS}: ${newLines.length} new line(s), duration_ms ${reply.duration_ms ?? "?"}, cost ${reply.total_cost_usd ?? "?"}`);
  const wait = EVERY_MS - (Date.now() - started);
  if (i < RUNS - 1 && wait > 0) await new Promise((r) => setTimeout(r, wait));
}
