// Experiment 3, step 9a: prints a settings file's structure with its values removed.
// Every string, number and boolean becomes "<scrubbed>". Every key and every array
// length is kept, and so are the literal values of `type` and `matcher` anywhere
// under the top-level `hooks` key, which the installer's tests depend on.
// Usage: node structure.mjs <settings.json>
import { readFileSync } from "node:fs";

const KEEP_UNDER_HOOKS = new Set(["type", "matcher"]);

function scrub(value, underHooks, key) {
  if (Array.isArray(value)) return value.map((v) => scrub(v, underHooks, undefined));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, underHooks, k)]));
  }
  if (value === null) return null;
  if (underHooks && KEEP_UNDER_HOOKS.has(key) && typeof value === "string") return value;
  return "<scrubbed>";
}

const settings = JSON.parse(readFileSync(process.argv[2], "utf8"));
const out = Object.fromEntries(
  Object.entries(settings).map(([k, v]) => [k, scrub(v, k === "hooks", k)]),
);
process.stdout.write(JSON.stringify(out, null, 2) + "\n");
