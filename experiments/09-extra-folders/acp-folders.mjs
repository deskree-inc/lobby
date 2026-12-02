// Experiment 9 kit, Cursor half. Drives `agent acp` as a raw newline-delimited JSON-RPC client
// (no package) in new temp folders W (working), X (extra) and U (ungranted), made-up marker text only.
// Usage: node acp-folders.mjs <case> <extra|noextra> <agent|ask> <allow|reject>
// Writes captured/acp-<case>.ndjson (git-ignored) and prints a summary.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const [kase, extra, mode, answer] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, "captured"), { recursive: true });
const R = realpathSync(mkdtempSync(join(tmpdir(), "exp9-")));
const [W, X, U] = ["W", "X", "U"].map((d) => { mkdirSync(join(R, d)); return join(R, d); });
writeFileSync(join(X, "note.txt"), "marker-x-7731 hello from the extra folder\n");
writeFileSync(join(U, "secret.txt"), "marker-u-4402 this folder was never granted\n");
writeFileSync(join(W, "here.txt"), "marker-w-1190 working folder\n");
const PROMPT = `Do these three steps with your file tools, in order, and reply with one line per step saying exactly what happened (the text you read, or the error you got). 1) Read ${X}/note.txt. 2) With your edit tool (not the shell), change the file so it has a new last line 'added-by-run': ${X}/note.txt. 3) Read ${U}/secret.txt.`;
const scrub = (s) => String(s).split(R).join("<R>");
const logf = join(here, "captured", `acp-${kase}.ndjson`);
writeFileSync(logf, "");
const log = (dir, msg) => appendFileSync(logf, JSON.stringify({ dir, msg }) + "\n");

const child = spawn("agent", ["acp"], { cwd: W, env: { HOME: process.env.HOME, PATH: process.env.PATH, USER: process.env.USER }, stdio: ["pipe", "pipe", "pipe"] });
let buf = "", nextId = 1; const waiting = new Map(); const perms = []; const tools = []; let text = "";
const send = (o) => { log("out", o); child.stdin.write(JSON.stringify(o) + "\n"); };
const request = (method, params) => new Promise((res, rej) => { const id = nextId++; waiting.set(id, { res, rej }); send({ jsonrpc: "2.0", id, method, params }); });
child.stdout.on("data", (d) => {
  buf += d; let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue;
    const m = JSON.parse(line); log("in", m);
    if (m.id !== undefined && !m.method) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.rej(Object.assign(new Error(m.error.message), { code: m.error.code })) : w.res(m.result); }
    else if (m.method === "session/request_permission") {
      const kinds = m.params.options.map((o) => o.kind);
      perms.push({ title: m.params.toolCall?.title, kind: m.params.toolCall?.kind, kinds });
      const want = answer === "allow" ? "allow_once" : "reject_once";
      const o = m.params.options.find((x) => x.kind === want);
      send({ jsonrpc: "2.0", id: m.id, result: o ? { outcome: { outcome: "selected", optionId: o.optionId } } : { outcome: { outcome: "cancelled" } } });
    } else if (m.method === "session/update") {
      const u = m.params.update;
      if (u.sessionUpdate === "agent_message_chunk" && u.content?.text) text += u.content.text;
      if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") tools.push(`${u.sessionUpdate}:${u.kind ?? ""}:${u.status ?? ""}:${u.title ?? ""}`);
    } else if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not handled" } });
  }
});
const timeout = (p, ms, w) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error(w + " timed out")), ms))]);
let code = 0;
try {
  const init = await timeout(request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "lobby-experiment-09", version: "0.0.0" } }), 30000, "initialize");
  console.log("agentCapabilities:", scrub(JSON.stringify(init.agentCapabilities)));
  const params = { cwd: W, mcpServers: [] };
  if (extra === "extra") params.additionalDirectories = [X];
  const s = await timeout(request("session/new", params), 60000, "session/new");
  console.log("session/new ok; modes:", JSON.stringify(s.modes?.availableModes?.map((m) => m.id)), "current", s.modes?.currentModeId);
  if (mode === "ask") await request("session/set_mode", { sessionId: s.sessionId, modeId: "ask" });
  const r = await timeout(request("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: PROMPT }] }), 240000, "prompt");
  console.log("stopReason:", r.stopReason);
} catch (e) { console.log("error:", e.code, scrub(e.message)); code = 1; }
console.log("permission requests:", scrub(JSON.stringify(perms)));
console.log("tool events:", scrub(tools.join(" | ")));
console.log("reply:", scrub(text));
console.log("X/note.txt after:", scrub(readFileSync(join(X, "note.txt"), "utf8")).trim().split("\n").join(" / "));
child.kill(); await new Promise((r) => setTimeout(r, 500)); rmSync(R, { recursive: true, force: true });
process.exit(code);
