// Experiment 3, step 9: copies one captured payload per event to the fixtures
// folder, scrubbed by the plan's rule (Part A preamble). Prompt text, tool input
// and output, assistant text, session titles, paths and email addresses become
// "<scrubbed>"; the home directory becomes /Users/example. Every key and type stays.
// Usage: node scrub.mjs <session id prefix>
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const captured = join(here, "captured");
const out = join(here, "../../apps/lobby/test/fixtures/claude-code/hooks");
mkdirSync(out, { recursive: true });
const session = process.argv[2];
if (!session) throw new Error("usage: node scrub.mjs <session id prefix>");

const SCRUB_ALL = new Set([
  "prompt", "tool_input", "tool_response", "transcript_path", "cwd", "scratchpad_dir",
  "last_assistant_message", "session_title", "permission_suggestions",
]);
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/g;

const scrubLeaves = (v) =>
  Array.isArray(v) ? v.map(scrubLeaves)
  : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubLeaves(x)]))
  : typeof v === "string" ? "<scrubbed>"
  : v;

const scrub = (v, key) => {
  if (SCRUB_ALL.has(key)) return scrubLeaves(v);
  if (Array.isArray(v)) return v.map((x) => scrub(x));
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x, k)]));
  if (typeof v === "string") return v.replaceAll(homedir(), "/Users/example").replace(EMAIL, "<scrubbed>");
  return v;
};

const written = new Set();
for (const file of readdirSync(captured).filter((f) => /^\d+-http-/.test(f)).sort()) {
  const { body } = JSON.parse(readFileSync(join(captured, file), "utf8"));
  if (!String(body.session_id ?? "").startsWith(session)) continue;
  const event = body.hook_event_name;
  if (written.has(event)) continue;
  written.add(event);
  const clean = scrub({ ...body, session_id: "00000000-0000-4000-8000-000000000001" });
  writeFileSync(join(out, `${event}.json`), JSON.stringify(clean, null, 2) + "\n");
}
// SessionStart reaches only the script path (HTTP hooks are not run for it).
for (const file of readdirSync(captured).filter((f) => /^\d+-script-SessionStart/.test(f)).sort()) {
  const { body } = JSON.parse(readFileSync(join(captured, file), "utf8"));
  if (!String(body.session_id ?? "").startsWith(session) || written.has("SessionStart")) continue;
  written.add("SessionStart");
  writeFileSync(join(out, "SessionStart.json"), JSON.stringify(scrub({ ...body, session_id: "00000000-0000-4000-8000-000000000001" }), null, 2) + "\n");
}
console.log([...written].join(", "));
