#!/usr/bin/env node
// A stand-in for the `claude` program (plan Task 12). It replays the fixtures Task 1 captured and never
// invents a stream line. Controls, all optional, come from the environment:
//   FAKE_SCENARIO  allow-flow | partial | whole | exit-nonzero | hangs | no-output | failed, played on every launch.
//   FAKE_FAILED    for failed: which test/fixtures/claude-code/failed-<name>.ndjson to print before exit code 1, as the
//                  real program does for a failure it explains
//                  partial replays what the program printed with --include-partial-messages (experiment 12);
//                  whole replays the same run without its stream_event lines
//   FAKE_ARGS_OUT  file that gets one {"pid","args"} line per launch
//   FAKE_ENV_OUT   file that gets the names (never the values) of this process's environment
//   FAKE_STDIN_OUT file that gets one JSON string per launch: the prompt read from stdin
//   FAKE_TOOL      Bash to ask about a command instead of the fixture's Write; or mcp__lobby__<name> to ask about
//                  that tool of Lobby's, with no input, and on allow to call <name> on the lobby server the
//                  --mcp-config file names
//   FAKE_VERSION   what --version prints
//   FAKE_LEAK      <server>:<n>[:nl|sp], for exit-nonzero: first write to stderr the url of that server in the
//                  --mcp-config file, then n x characters, so a test can place the cut of a long stderr inside its
//                  token; with nl or sp, write the fake's own line first, then the url, then n line breaks or spaces
//   FAKE_SPLIT     <offset>:<nl|sp>, with FAKE_LEAK: the url is written with a line break or a space put into its
//                  64-character token after <offset> characters, as a program that wraps its own output might
//   FAKE_ARTIFACT  an .html file: a launch with --tools Artifact, whatever the scenario, plays a read of an artifact
//                  that holds it, in the shapes seen on 2026-12-22 (test/fixtures/claude-code/artifact-read.json)
//   FAKE_ARTIFACT_AS  own (the default) | foreign, which asks first | signed-out | no-tool | other-call | slow
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../fixtures/claude-code");
const read = (name) => readFileSync(join(fixtures, name), "utf8");
const lines = (name) => read(name).split("\n").filter((line) => line !== "");
const args = process.argv.slice(2);

if (process.env.FAKE_ARGS_OUT) appendFileSync(process.env.FAKE_ARGS_OUT, JSON.stringify({ pid: process.pid, args }) + "\n");
if (process.env.FAKE_ENV_OUT) writeFileSync(process.env.FAKE_ENV_OUT, JSON.stringify(Object.keys(process.env).sort()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Wait for each write to drain, so exiting never cuts a line off.
const print = async (line) => {
  await sleep(20);
  await new Promise((r) => process.stdout.write(line + "\n", r));
};
const printAll = async (all) => {
  for (const line of all) await print(line);
};
const fail = (text) => new Promise((r) => process.stderr.write(text + "\n", r));

const allowed = lines("stream-edit-allowed.ndjson");
const denied = lines("stream-edit-denied.ndjson");

// The values after a variadic flag, up to the next flag.
function listAfter(flag) {
  const at = args.indexOf(flag);
  if (at === -1) return [];
  const out = [];
  for (const arg of args.slice(at + 1)) {
    if (arg.startsWith("--")) break;
    out.push(...arg.split(",").map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

const LOBBY_TOOL = "mcp__lobby__";

// The url with a line break or a space put into its token, as FAKE_SPLIT says, or the url as it is.
function split(url) {
  if (!process.env.FAKE_SPLIT) return url;
  const [offset, by] = process.env.FAKE_SPLIT.split(":");
  const at = url.length - 64 + Number(offset);
  return url.slice(0, at) + (by === "nl" ? "\n" : " ") + url.slice(at);
}

// Calls one tool on a server the --mcp-config file names, and gives back its result.
async function callOn(server, name, input) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const config = JSON.parse(readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8"));
  const client = new Client({ name: "fake-claude", version: "0.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpServers[server].url)));
    return await client.callTool({ name, arguments: input });
  } finally {
    await client.close().catch(() => {});
  }
}

// Asks the approval endpoint the --mcp-config file names. Resolves true for allow, false for deny,
// and rejects when the call fails.
async function approve(tool) {
  const request = JSON.parse(read("permission-request.json"));
  if (tool === "Bash") {
    request.tool_name = "Bash";
    request.input = { command: "touch command-ran" };
  } else if (tool.startsWith(LOBBY_TOOL)) {
    request.tool_name = tool;
    request.input = {};
  } else {
    request.input.file_path = join(process.cwd(), "hello.txt");
  }
  const result = await callOn("lobby_perm", "approve", request);
  return JSON.parse(result.content[0].text).behavior === "allow";
}

if (args.length === 1 && args[0] === "--version") {
  await print(process.env.FAKE_VERSION ?? "2.1.333 (Claude Code)");
  process.exit(0);
}

// Like `claude -p` with no prompt argument, the prompt is read from stdin up to its end.
let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
if (process.env.FAKE_STDIN_OUT) appendFileSync(process.env.FAKE_STDIN_OUT, JSON.stringify(prompt) + "\n");

if (process.env.FAKE_ARTIFACT && listAfter("--tools").includes("Artifact")) {
  const as = process.env.FAKE_ARTIFACT_AS ?? "own";
  const shape = JSON.parse(read("artifact-read.json"));
  const say = (value) => print(JSON.stringify(value));
  await say({ ...shape.init, tools: as === "no-tool" ? [] : ["Artifact"] });
  if (as === "slow") await sleep(60_000);
  const url = /https:\S+/.exec(prompt)[0];
  const input = as === "other-call" ? { action: "publish", file_path: "page.html" } : { action: "read", url, page: true };
  shape.assistant.message.content[0].input = input;
  await say(shape.assistant);
  const result = shape.user.message.content[0];
  let refused = as === "signed-out" ? shape.signedOut : undefined;
  if (as === "foreign") {
    const answer = await callOn("lobby_perm", "approve", { tool_name: "Artifact", input: { ...input, ...shape.asks }, tool_use_id: result.tool_use_id });
    if (JSON.parse(answer.content[0].text).behavior !== "allow") refused = "The person denied this.";
  }
  if (refused === undefined) {
    const page = readFileSync(process.env.FAKE_ARTIFACT);
    result.content = shape.before + page.toString("utf8") + shape.after;
    shape.user.tool_use_result.read.bytes = page.length;
  } else {
    Object.assign(result, { content: refused, is_error: true });
    shape.user.tool_use_result = `Error: ${refused}`;
  }
  await say(shape.user);
  // What the model would do with the page next: a run that is still going here was not ended when it should be.
  await sleep(300);
  if (process.env.FAKE_ARTIFACT_AFTER) writeFileSync(process.env.FAKE_ARTIFACT_AFTER, "still running");
  process.exit(0);
}

switch (process.env.FAKE_SCENARIO) {
  case "allow-flow": {
    await printAll(allowed.slice(0, 3));
    const asked = process.env.FAKE_TOOL ?? "";
    const tool = asked === "Bash" || asked.startsWith(LOBBY_TOOL) ? asked : "Write";
    let runs = false;
    if (listAfter("--allowedTools").includes(tool)) {
      runs = true;
    } else if (args.includes("--permission-prompt-tool")) {
      try {
        runs = await approve(tool);
      } catch {
        // As the real program did when its permission server stopped: a result line, exit 0.
        await print(allowed[5]);
        process.exit(0);
      }
    }
    if (runs && tool.startsWith(LOBBY_TOOL)) {
      await callOn("lobby", tool.slice(LOBBY_TOOL.length), {});
      await printAll(allowed.slice(3, 6));
    } else if (runs) {
      // The fake never runs a shell command: "running" the tool only leaves its marker file.
      writeFileSync(join(process.cwd(), tool === "Bash" ? "command-ran" : "hello.txt"), "hi\n");
      await printAll(allowed.slice(3, 6));
    } else {
      await printAll(denied.slice(3, 7));
    }
    process.exit(0);
  }
  case "partial":
    await printAll(lines("stream-partial.ndjson"));
    process.exit(0);
  case "whole":
    await printAll(lines("stream-partial.ndjson").filter((line) => JSON.parse(line).type !== "stream_event"));
    process.exit(0);
  case "exit-nonzero":
    await print(allowed[4]);
    if (process.env.FAKE_LEAK) {
      const [server, n, pad] = process.env.FAKE_LEAK.split(":");
      const config = JSON.parse(readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8"));
      const url = split(config.mcpServers[server].url);
      if (pad === "nl" || pad === "sp") {
        await fail("fake-claude: exit-nonzero");
        await new Promise((r) => process.stderr.write(url + (pad === "nl" ? "\n" : " ").repeat(Number(n)), r));
        process.exit(1);
      }
      await fail(url + "x".repeat(Number(n)));
    }
    await fail("fake-claude: exit-nonzero");
    process.exit(1);
  case "failed":
    await printAll(lines(`failed-${process.env.FAKE_FAILED}.ndjson`));
    process.exit(1);
  case "hangs":
    await print(allowed[4]);
    setInterval(() => {}, 60_000);
    break;
  case "no-output":
    await fail("fake-claude: no-output");
    process.exit(1);
  default:
    await fail(`fake-claude: unknown scenario ${process.env.FAKE_SCENARIO}`);
    process.exit(2);
}
