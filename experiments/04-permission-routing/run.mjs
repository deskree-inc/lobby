// Experiment 4, steps 2 to 6: launches the installed `claude` from a clean
// environment in an empty temp folder, with server.mjs as its permission prompt
// tool, and answers each call unattended. Captures go to captured/ (git-ignored):
// stdout to captured/stream-<case>.ndjson, the rest to captured/<case>/.
// Usage:
//   node run.mjs matrix                         step 5a, the allow case five ways
//   node run.mjs instructions                   step 5a, which instruction files load per row
//   node run.mjs try <case> <answer> <shape> [claude flags...]   one run, for step 3
//   node run.mjs cases                          step 4, the four cases
//   node run.mjs config-file                    step 5, --mcp-config given a file path
//   node run.mjs resume                         step 5c, fresh versus resumed follow-up
//   node run.mjs scrub                          step 6, copies the fixtures, scrubbed
// An answer is "a" (allow), "d" (deny), a number of seconds to wait before
// allowing, or "stop" (kill the server once the call arrives).
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const captured = join(here, "captured");
mkdirSync(captured, { recursive: true });

// Chosen from the matrix and step 3; see docs/experiments/04-permission-routing.md.
const ISOLATION = ["--restricted"];
const SHAPE = "message";
const EDIT_PROMPT = "Create a file named hello.txt containing the word hi";
const MINUTE = 60_000;

const clean = (args) => ["-i", `HOME=${process.env.HOME}`, `PATH=${process.env.PATH}`, `USER=${process.env.USER}`, "claude", ...args];

// Starts server.mjs and resolves once it prints its port.
const startServer = (out, shape) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(here, "server.mjs"), out, shape], { stdio: ["pipe", "pipe", "inherit"] });
    const lines = createInterface({ input: child.stdout });
    const listeners = [];
    lines.on("line", (line) => {
      const m = /^PORT (\d+)$/.exec(line);
      if (m) resolve({ child, port: Number(m[1]), onLine: (f) => listeners.push(f) });
      else listeners.forEach((f) => f(line));
    });
    child.on("exit", (code) => reject(new Error(`server exited early with ${code}`)));
  });

// One launch: an empty temp folder, the server, then claude with the plan's command.
const launch = async ({ name, answer = "a", shape = SHAPE, flags = [], prompt = EDIT_PROMPT, configFile = false, cwd, format = "stream-json", timeoutMs = 10 * MINUTE }) => {
  const out = join(captured, name);
  mkdirSync(out, { recursive: true });
  const work = cwd ?? mkdtempSync(join(tmpdir(), "lobby-exp4-"));
  const server = await startServer(out, shape);
  const started = Date.now();
  const events = [];
  const mark = (what) => events.push({ ms: Date.now() - started, ...what });
  let config = JSON.stringify({ mcpServers: { lobby_perm: { type: "http", url: `http://127.0.0.1:${server.port}/mcp` } } });
  if (configFile) {
    // Outside the working folder, so that folder stays empty.
    const file = join(mkdtempSync(join(tmpdir(), "lobby-exp4-config-")), "mcp.json");
    writeFileSync(file, config, { mode: 0o600 });
    config = file;
  }
  let serverStopped = false;
  server.onLine((line) => {
    mark({ server: line });
    if (!line.startsWith("CALL ")) return;
    if (answer === "stop") {
      serverStopped = true;
      server.child.kill("SIGKILL");
    } else server.child.stdin.write(`${answer}\n`);
  });
  const args = [
    "-p", prompt, "--output-format", format, ...(format === "stream-json" ? ["--verbose"] : []),
    "--mcp-config", config, "--strict-mcp-config", "--permission-prompt-tool", "mcp__lobby_perm__approve", ...flags,
  ];
  const child = spawn("/usr/bin/env", clean(args), { cwd: work, stdio: ["ignore", "pipe", "pipe"] });
  const stdout = [];
  let stderr = "";
  createInterface({ input: child.stdout }).on("line", (line) => {
    stdout.push(line);
    let type = "unparsed";
    try {
      const j = JSON.parse(line);
      type = [j.type, j.subtype].filter(Boolean).join("/");
    } catch {}
    mark({ stdout: stdout.length, type });
  });
  child.stderr.on("data", (d) => (stderr += d));
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  const [code, signal] = await new Promise((r) => child.on("close", (c, s) => r([c, s])));
  clearTimeout(timer);
  if (!serverStopped) server.child.kill();
  const wallMs = Date.now() - started;
  const ext = format === "stream-json" ? "ndjson" : "json";
  writeFileSync(join(captured, `stream-${name}.${ext}`), stdout.join("\n") + "\n");
  const helloPath = join(work, "hello.txt");
  const outcome = {
    name, answer, shape, flags, config_file: configFile, exit: code, signal, timed_out: timedOut, wall_ms: wallMs,
    hello_exists: existsSync(helloPath),
    hello_content: existsSync(helloPath) ? readFileSync(helloPath, "utf8") : null,
    approve_calls: events.filter((e) => e.server?.startsWith("CALL ")).length,
    stderr: stderr.trim().slice(0, 2000),
  };
  writeFileSync(join(out, "outcome.json"), JSON.stringify(outcome, null, 2) + "\n");
  writeFileSync(join(out, "timeline.json"), JSON.stringify(events, null, 2) + "\n");
  console.log(`${name}: exit=${code} calls=${outcome.approve_calls} hello=${outcome.hello_exists} wall_ms=${wallMs}${timedOut ? " TIMED OUT" : ""}`);
  return { outcome, stdout, work };
};

const commands = {
  async matrix() {
    const rows = {
      "matrix-none": [],
      "matrix-setting-sources-project": ["--setting-sources", "project"],
      "matrix-bare": ["--bare"],
      "matrix-restricted": ["--restricted"],
      "matrix-safe-mode": ["--safe-mode"],
    };
    for (const [name, flags] of Object.entries(rows)) await launch({ name, flags: [...flags, "--include-hook-events"] });
  },
  // Step 5a's instruction-file column, read from the stream: the program is asked
  // which instruction files it was given. The no-flag row is the positive control.
  async instructions() {
    const prompt =
      "Do not use any tools. List the full path of every instruction file (CLAUDE.md, AGENTS.md, rules files or similar) " +
      "whose contents were given to you in this conversation, one per line, then the word END. If there are none, write NONE.";
    const rows = {
      "instructions-none": [],
      "instructions-setting-sources-project": ["--setting-sources", "project"],
      "instructions-restricted": ["--restricted"],
    };
    for (const [name, flags] of Object.entries(rows)) await launch({ name, prompt, flags });
  },
  async try(name, answer, shape, ...flags) {
    await launch({ name, answer, shape, flags });
  },
  async cases() {
    await launch({ name: "allow", answer: "a", flags: ISOLATION });
    await launch({ name: "deny", answer: "d", flags: ISOLATION });
    await launch({ name: "wait-150", answer: "150", flags: ISOLATION });
    await launch({ name: "server-stopped", answer: "stop", flags: ISOLATION });
  },
  async "config-file"() {
    await launch({ name: "config-file", answer: "a", flags: ISOLATION, configFile: true });
  },
  async resume() {
    // A synthetic notes.txt of about 15 KB, from fixed words.
    const work = mkdtempSync(join(tmpdir(), "lobby-exp4-resume-"));
    const words = ["harbour", "ledger", "copper", "meadow", "signal", "lantern", "orchard", "granite", "ferry", "willow", "quarry", "beacon"];
    const paras = Array.from({ length: 40 }, (_, i) =>
      `Note ${i + 1}. ` + Array.from({ length: 60 }, (_, j) => words[(i * 7 + j * 5) % words.length]).join(" ") + ".");
    writeFileSync(join(work, "notes.txt"), paras.join("\n\n") + "\n");
    const json = (stdout) => JSON.parse(stdout.join("\n"));
    const first = json((await launch({ name: "resume-first", prompt: "summarise notes.txt", cwd: work, format: "json", flags: ISOLATION })).stdout);
    const followUp = "list three questions it leaves open";
    const fresh = json((await launch({
      name: "resume-fresh", cwd: work, format: "json", flags: ISOLATION,
      prompt: `Here is a summary of notes.txt:\n\n${first.result}\n\n${followUp}`,
    })).stdout);
    const resumed = json((await launch({ name: "resume-resumed", prompt: followUp, cwd: work, format: "json", flags: [...ISOLATION, "--resume", first.session_id] })).stdout);
    const pick = (r) => ({ is_error: r.is_error, duration_ms: r.duration_ms, total_cost_usd: r.total_cost_usd, num_turns: r.num_turns, usage: r.usage, same_session: r.session_id === first.session_id });
    const summary = { first: pick(first), fresh: pick(fresh), resumed: pick(resumed) };
    writeFileSync(join(captured, "resume-summary.json"), JSON.stringify(summary, null, 2) + "\n");
    console.log(JSON.stringify(summary, null, 2));
  },
  scrub,
};

// Step 6: the plan's scrubbing rule (Part A preamble), plus the working folder,
// temp paths and the names the init event lists. Every key and type stays.
const SESSION = "00000000-0000-4000-8000-000000000001";
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/g;
const SCRUB_ALL = new Set([
  "text", "thinking", "signature", "input", "tool_input", "tool_use_result", "result", "prompt",
  "cwd", "transcript_path", "session_title", "updatedInput", "message_text", "memory_paths", "credential_expires_at", "rate_limit_info",
  "slash_commands", "terminal_slash_commands", "agents", "skills", "plugins", "output_style",
]);
const TEMP = [tmpdir(), join("/private", tmpdir())].sort((a, b) => b.length - a.length);
// A "type" value is a message kind, never captured text, so it stays.
const scrubLeaves = (v, key) =>
  Array.isArray(v) ? v.map((x) => scrubLeaves(x))
  : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubLeaves(x, k)]))
  : typeof v === "string" && key !== "type" ? "<scrubbed>"
  : v;
const scrubValue = (v, key) => {
  if (key === "session_id" && typeof v === "string") return SESSION;
  if (SCRUB_ALL.has(key)) return scrubLeaves(v);
  // A message's content is a list of blocks to walk, or a tool result's text.
  if (key === "content" && typeof v === "string") return "<scrubbed>";
  if (Array.isArray(v)) return v.map((x) => scrubValue(x));
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubValue(x, k)]));
  if (typeof v === "string") {
    if (TEMP.some((t) => v.includes(t))) return "<scrubbed>";
    return v.replaceAll(homedir(), "/Users/example").replace(EMAIL, "<scrubbed>");
  }
  return v;
};

function scrub() {
  const fixtures = join(here, "../../apps/lobby/test/fixtures/claude-code");
  const read = (f) => JSON.parse(readFileSync(join(captured, f), "utf8"));
  const write = (f, v) => writeFileSync(join(fixtures, f), JSON.stringify(v, null, 2) + "\n");
  write("permission-request.json", scrubValue(read("allow/request-1.json").arguments));
  // The reply text is itself JSON; scrub inside it too, and keep the wrapper.
  const reply = (f) => {
    const { result } = read(f);
    return { ...result, content: result.content.map((c) => ({ ...c, text: JSON.stringify(scrubValue(JSON.parse(c.text))) })) };
  };
  write("permission-reply-allow.json", reply("allow/reply-1.json"));
  write("permission-reply-deny.json", reply("deny/reply-1.json"));
  for (const [from, to] of [["stream-allow.ndjson", "stream-edit-allowed.ndjson"], ["stream-deny.ndjson", "stream-edit-denied.ndjson"]]) {
    const lines = readFileSync(join(captured, from), "utf8").split("\n").filter(Boolean);
    writeFileSync(join(fixtures, to), lines.map((l) => JSON.stringify(scrubValue(JSON.parse(l)))).join("\n") + "\n");
  }
  console.log("wrote the five fixtures");
}

const [command, ...rest] = process.argv.slice(2);
if (!commands[command]) throw new Error("usage: node run.mjs matrix | try | cases | config-file | resume | scrub");
await commands[command](...rest);
console.log(`claude --version: ${spawnSync("/usr/bin/env", clean(["--version"]), { encoding: "utf8" }).stdout.trim()}`);
