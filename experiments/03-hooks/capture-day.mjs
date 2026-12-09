// Plan Task 2b: one working day of real hook events, metadata only.
// Reads one Claude Code hook payload from standard input and appends one line to
// captured/day.ndjson holding only: event, session (a short hash of the session id),
// at, and where present tool, notification, source, reason and subagent.
// It never writes any other field, prints nothing, and always exits 0, so it can
// never change what Claude Code does.
import { appendFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function line(payload) {
  const out = {
    event: typeof payload.hook_event_name === "string" ? payload.hook_event_name : "unknown",
    session: createHash("sha256").update(String(payload.session_id ?? "")).digest("hex").slice(0, 12),
    at: Date.now(),
  };
  if (typeof payload.tool_name === "string") out.tool = payload.tool_name;
  if (typeof payload.notification_type === "string") out.notification = payload.notification_type;
  if (typeof payload.source === "string") out.source = payload.source;
  if (typeof payload.reason === "string") out.reason = payload.reason;
  if (payload.agent_id !== undefined) out.subagent = true;
  return JSON.stringify(out) + "\n";
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  try {
    const dir = join(here, "captured");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "day.ndjson"), line(JSON.parse(input)));
  } catch {
    // A capture that fails loses one line; it never reports anything to the harness.
  }
  process.exit(0);
});
process.stdin.on("error", () => process.exit(0));
