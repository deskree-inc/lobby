#!/usr/bin/env node
// A stand-in for the `claude` program's three `mcp` commands (plan Task 29b), as the installed program printed
// them in Step 1 (see the notes at the top of src/main/connector/installer.ts). It keeps its entries where the
// real program does, in $CLAUDE_CONFIG_DIR/.claude.json under the top-level mcpServers, and only at user scope.
// Controls, all optional, come from the environment:
//   FAKE_MCP_LOG   file that gets one {"pid","args","stdin","env","cwd"} line per run
//   FAKE_MCP_HANG  1: sleeps well past 10 s before doing anything
//   FAKE_MCP_FAIL  1: the add or the remove exits 1
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const dir = process.env.CLAUDE_CONFIG_DIR;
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

const file = join(dir, ".claude.json");
const USER_SCOPE = "User config (available in all your projects)";

function load() {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function save(root) {
  writeFileSync(file, JSON.stringify(root, null, 2), { mode: 0o600 });
}

const out = (text) => new Promise((r) => process.stdout.write(text + "\n", r));
const err = (text) => new Promise((r) => process.stderr.write(text + "\n", r));

// `-s <scope>` or `--scope <scope>`, and the positional arguments, after `mcp <command>`.
function parse(rest) {
  const positional = [];
  let scope;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "-s" || rest[i] === "--scope") scope = rest[++i];
    else positional.push(rest[i]);
  }
  return { positional, scope };
}

async function main() {
  if (args[0] !== "mcp") return 1;
  const { positional, scope } = parse(args.slice(2));
  const root = load();
  const servers = typeof root.mcpServers === "object" && root.mcpServers !== null ? root.mcpServers : {};

  if (args[1] === "get" && positional.length === 1 && scope === undefined) {
    const [name] = positional;
    const entry = servers[name];
    if (entry === undefined) {
      const names = Object.keys(servers);
      await err(names.length === 0
        ? `No MCP server named "${name}". Run \`claude mcp add\` to add one.`
        : `No MCP server named "${name}". Configured servers: ${names.join(", ")}`);
      return 1;
    }
    await out([
      `${name}:`,
      `  Scope: ${USER_SCOPE}`,
      "  Status: ✘ Failed to connect",
      `  Type: ${entry.type ?? "stdio"}`,
      `  Command: ${entry.command ?? ""}`,
      `  Args: ${(entry.args ?? []).join(" ")}`,
      "",
      `To remove this server, run: claude mcp remove ${name} -s user`,
    ].join("\n"));
    return 0;
  }

  if (args[1] === "add-json" && positional.length === 2 && scope === "user") {
    const [name, json] = positional;
    if (process.env.FAKE_MCP_FAIL === "1") {
      await err("fake add-json failure output");
      return 1;
    }
    if (servers[name] !== undefined) {
      await err(`MCP server ${name} already exists in user config`);
      return 1;
    }
    let entry;
    try {
      entry = JSON.parse(json);
    } catch {
      await err("Invalid JSON");
      return 1;
    }
    // As the real program does, a stdio entry is stored with its args, an empty list when none is given.
    if ((entry.type ?? "stdio") === "stdio") entry = { ...entry, args: entry.args ?? [] };
    save({ ...root, mcpServers: { ...servers, [name]: entry } });
    await out(`Added ${entry.type ?? "stdio"} MCP server ${name} to user config`);
    return 0;
  }

  if (args[1] === "remove" && positional.length === 1 && scope === "user") {
    const [name] = positional;
    if (process.env.FAKE_MCP_FAIL === "1") {
      await err("fake remove failure output");
      return 1;
    }
    if (servers[name] === undefined) {
      await err(`No MCP server named "${name}" in user scope`);
      return 1;
    }
    const { [name]: _gone, ...rest } = servers;
    save({ ...root, mcpServers: rest });
    await out(`Removed MCP server ${name} from user config\nFile modified: ${file}`);
    return 0;
  }

  return 1;
}

process.exit(await main());
