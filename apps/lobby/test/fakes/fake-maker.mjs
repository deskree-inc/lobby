#!/usr/bin/env node
// A stand-in for the `claude` program that makes an app (ADR 0104): it answers each kind of prompt Lobby sends while it
// makes one with the text of a file, in the stream lines the real program prints. It reads no prompt as an instruction
// and writes nothing.
//   FAKE_MAKER_DIR  the folder of answers: write.txt, change.txt, fix.txt, read.txt and again.txt (a second reading).
//                   One that isn't there is answered with "NOTHING FOUND". While a file named hold is in it, an answer
//                   stops halfway and waits. prompts.ndjson gets each prompt, and args.ndjson each launch's arguments.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_MAKER_DIR;
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--version") {
  process.stdout.write("2.1.333 (Claude Code)\n");
  process.exit(0);
}
let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
appendFileSync(join(dir, "prompts.ndjson"), JSON.stringify(prompt) + "\n");
appendFileSync(join(dir, "args.ndjson"), JSON.stringify({ args, cwd: process.cwd() }) + "\n");

const kind = prompt.startsWith("Make a small app") ? "write" : prompt.startsWith("Lobby opened and checked") ? "fix"
  : prompt.startsWith("The app's files have changed") ? "again" : prompt.includes("that an agent has just made") ? "read" : "change";
const file = join(dir, `${kind}.txt`);
const text = existsSync(file) ? readFileSync(file, "utf8") : "NOTHING FOUND";

const session = args[args.indexOf(args.includes("--resume") ? "--resume" : "--session-id") + 1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const print = (line) => new Promise((r) => process.stdout.write(JSON.stringify({ ...line, session_id: session }) + "\n", r));
const event = (e) => print({ type: "stream_event", event: e, parent_tool_use_id: null });
const id = `msg_${process.pid}`;
await print({ type: "system", subtype: "init" });
await event({ type: "message_start", message: { id, type: "message", role: "assistant", content: [] } });
const pieces = text.match(/[\s\S]{1,400}/g) ?? [];
for (const [i, piece] of pieces.entries()) {
  if (i === Math.floor(pieces.length / 2)) while (existsSync(join(dir, "hold"))) await sleep(50);
  await event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } });
}
await print({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text }] }, parent_tool_use_id: null });
await print({ type: "result", subtype: "success", is_error: false, result: text });
