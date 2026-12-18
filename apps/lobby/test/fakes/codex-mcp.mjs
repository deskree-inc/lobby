#!/usr/bin/env node
// A stand-in for the `codex` program's three `mcp` commands (ADR 0084), as codex-cli 0.179.0 printed them (see the
// notes at the top of src/main/connector/installer.ts). The real program keeps its servers in $CODEX_HOME/config.toml;
// this one keeps them as JSON, {"<name>": {"command", "args"}}, in $CODEX_HOME/fake-mcp.json.
// Controls, all optional, come from the environment:
//   FAKE_MCP_LOG   file that gets one {"pid","args","stdin","env","cwd"} line per run
//   FAKE_MCP_HANG  1: sleeps well past 10 s before doing anything
//   FAKE_MCP_FAIL  1: the add or the remove exits 1
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const dir = process.env.CODEX_HOME;
if (!dir) process.exit(2);

let stdin = "";
try {
  stdin = readFileSync(0, "utf8");
} catch {
  stdin = "";
}
if (process.env.FAKE_MCP_LOG) {
  appendFileSync(process.env.FAKE_MCP_LOG, JSON.stringify({ pid: process.pid, args, stdin, env: process.env, cwd: process.cwd() }) + "\n");
}
if (process.env.FAKE_MCP_HANG === "1") await new Promise((r) => setTimeout(r, 60_000));

const file = join(dir, "fake-mcp.json");

function load() {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function save(servers) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(servers, null, 2), { mode: 0o600 });
}

const out = (text) => new Promise((r) => process.stdout.write(text + "\n", r));
const err = (text) => new Promise((r) => process.stderr.write(text + "\n", r));

async function main() {
  if (args[0] !== "mcp") return 1;
  const servers = load();

  if (args[1] === "get" && args.length === 4 && args[3] === "--json") {
    const name = args[2];
    const entry = servers[name];
    if (entry === undefined) {
      await err(`Error: No MCP server named '${name}' found.`);
      return 1;
    }
    await out(JSON.stringify({
      name, enabled: true, disabled_reason: null,
      transport: { type: "stdio", command: entry.command, args: entry.args ?? [], env: null, env_vars: [], cwd: null },
      enabled_tools: null, disabled_tools: null, startup_timeout_sec: null, tool_timeout_sec: null,
    }, null, 2));
    return 0;
  }

  // codex mcp add <name> -- <command> [args...]; a name already there is overwritten.
  if (args[1] === "add" && args.length >= 5 && args[3] === "--") {
    const [name, , command, ...rest] = args.slice(2);
    if (process.env.FAKE_MCP_FAIL === "1") {
      await err("fake add failure output");
      return 1;
    }
    save({ ...servers, [name]: { command, args: rest } });
    await out(`Added global MCP server '${name}'.`);
    return 0;
  }

  if (args[1] === "remove" && args.length === 3) {
    const name = args[2];
    if (process.env.FAKE_MCP_FAIL === "1") {
      await err("fake remove failure output");
      return 1;
    }
    if (servers[name] === undefined) {
      await out(`No MCP server named '${name}' found.`);
      return 0;
    }
    const { [name]: _gone, ...rest } = servers;
    save(rest);
    await out(`Removed global MCP server '${name}'.`);
    return 0;
  }

  return 1;
}

process.exit(await main());
