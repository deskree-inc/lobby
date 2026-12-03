// Writes design/components.css from design/system.html, which stays the one source of the pieces' styles.
// It takes every rule of system.html's second <style> block from the comment that starts "Components." up to,
// and not including, the comment that starts "This page".
//
//   node design/extract-components.mjs            rewrites design/components.css
//   node design/extract-components.mjs <file>     writes to <file> instead (the test uses this)
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const out = process.argv[2] ?? here("components.css");

const html = readFileSync(here("system.html"), "utf8");
const blocks = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
if (blocks.length < 2) throw new Error("system.html has no second <style> block");
const css = blocks[1];

// The start of the comment whose text, after its rule of dashes, begins with the given word.
function commentStarting(word) {
  const at = [...css.matchAll(/\/\*[\s─]*([^\s─][\s\S]*?)\*\//g)].find((m) => m[1].startsWith(word));
  if (at === undefined) throw new Error(`system.html has no comment starting "${word}"`);
  return at.index;
}

const start = commentStarting("Components.");
const end = commentStarting("This page");
if (end <= start) throw new Error('the "This page" comment comes before the "Components." one');

const header = "/* Generated from design/system.html by design/extract-components.mjs. Don't edit by hand. */\n\n";
writeFileSync(out, header + css.slice(start, end).trimEnd() + "\n");
