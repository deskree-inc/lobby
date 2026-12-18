// Adds Lobby's entry to a harness's MCP servers and takes it out again, with the harness's own `mcp` commands:
// Claude Code's `claude mcp` (ADR 0081) and Codex's `codex mcp` (ADR 0084). Lobby never opens the file that holds
// them: the program keeps it, rewrites it and locks it itself.
//
// Claude Code's command lines, from the installed program's help and from runs in a temp CLAUDE_CONFIG_DIR and HOME
// (claude 2.1.333, 2026-12-01):
//   add:    claude mcp add-json -s user lobby '{"type":"stdio","command":"<bridge path>"}'
//           The entry's JSON is the argument after the name. The help also offers `-` to read it from standard
//           input, but the program refuses that inside a Claude Code session ("Reading the JSON from stdin is
//           refused inside a Claude Code session, because its permission prompt would not show the server"),
//           so the argument is used. The entry holds only the bridge's path. User scope is named with `-s user`
//           (`-s, --scope <scope>`: local, user or project; the default is local). It prints
//           `Added stdio MCP server lobby to user config`, exits 0, and stores the entry with `"args":[]` added.
//           A name already at user scope exits 1 (`MCP server lobby already exists in user config`).
//   remove: claude mcp remove -s user lobby
//           Without `-s` it removes the name from whichever scope has it, so the scope is always given. It
//           prints `Removed MCP server lobby from user config` and exits 0; a name not at user scope exits 1
//           (`No MCP server named "lobby" in user scope`).
//   get:    claude mcp get lobby
//           No scope option. It health-checks the server it finds, which starts a command-form server once.
//           Present: exits 0 and prints, on standard output,
//             lobby:
//               Scope: User config (available in all your projects)
//               Status: ✘ Failed to connect
//               Type: stdio
//               Command: <the command, unquoted, spaces and all>
//               Args:
//
//             To remove this server, run: claude mcp remove lobby -s user
//           (a local entry prints `Scope: Local config (private to you in this project)` and `-s local`; the
//           Status line, and an Issue line after it, are the health check's and are never read here).
//           Absent: exits 1, prints nothing on standard output, and on standard error
//             No MCP server named "lobby". Run `claude mcp add` to add one.
//           or, when other servers are configured, `No MCP server named "lobby". Configured servers: <names>`.
//
// Codex's, from runs in a temp CODEX_HOME (codex-cli 0.179.0, 2026-12-18). It keeps its servers in
// $CODEX_HOME/config.toml, ~/.codex/config.toml by default, for every project; none needs approving or signing in.
//   add:    codex mcp add lobby -- <bridge path>
//           Prints `Added global MCP server 'lobby'.`, exits 0, and writes [mcp_servers.lobby] with only
//           `command = "<bridge path>"`. A name already there is overwritten without a word, so Lobby looks first.
//   remove: codex mcp remove lobby
//           Prints `Removed global MCP server 'lobby'.` and exits 0; a name not there prints
//           `No MCP server named 'lobby' found.` and exits 0 too.
//   get:    codex mcp get lobby --json
//           Starts nothing. Present: exits 0 and prints one JSON object,
//             {"name":"lobby","enabled":true,"transport":{"type":"stdio","command":"<path>","args":[],"env":null,...},...}
//           Absent: exits 1, prints nothing on standard output, and on standard error
//             Error: No MCP server named 'lobby' found.
//
// Each run is the resolved program, with no shell, the environment given, a 10 second limit, and the bridge's
// folder as its working folder, so no project or local entry of another folder is in view. No run is given the
// connector's token, its port or the address file. No error carries the program's output or a file's contents.
import { execFile } from "node:child_process";
import { dirname } from "node:path";
import { isObject } from "../harness-file";

// byHand: what the person can do to take Lobby's entry out themselves, said when remove fails.
export interface AgentInstaller { isInstalled(): Promise<boolean>; plan(): Promise<string>; install(): Promise<void>; remove(): Promise<void>; byHand: string }

const NAME = "lobby";
const TIMEOUT_MS = 10_000;

const CLAUDE_ABSENT = `No MCP server named "${NAME}".`;
const CLAUDE_USER_SCOPE = "Scope: User config";
const CODEX_ABSENT = `Error: No MCP server named '${NAME}' found.`;

type Found = "absent" | "lobbys" | "other";

// One argument as a POSIX shell reads it: left bare when it holds only plain characters, otherwise inside
// single quotes, with each single quote written as '\''. The plan's command line can then be pasted as is.
function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_\/.,:@%+=-]+$/.test(arg)) return arg;
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

type Ran = { code: number; stdout: string; stderr: string };

// One harness's three `mcp` command lines, how to read what its lookup printed (null: not output Lobby knows), and
// what the plan says the add does.
interface McpCommands { agent: string; program: string; add: string[]; get: string[]; remove: string[]; find(ran: Ran): Found | null; adds: string[] }

type Opts = { program(): Promise<string | null>; env: NodeJS.ProcessEnv; bridgePath: string };

function mcpCommandInstaller(opts: Opts, commands: McpCommands): AgentInstaller {
  const own = `${commands.agent}'s ${commands.program} program`;
  const notFound = `Lobby could not find ${own}.`;
  const noAnswer = `${own} did not answer within 10 seconds.`;
  const couldNotAdd = `${own} could not add Lobby's entry.`;
  const couldNotRemove = `${own} could not remove Lobby's entry.`;
  const couldNotLook = `${own} could not look up Lobby's entry.`;
  const notLobbys = `${commands.agent} already has an MCP server named lobby that is not Lobby's, so Lobby left it as it is.`;

  async function program(): Promise<string> {
    const path = await opts.program();
    if (path === null) throw new Error(notFound);
    return path;
  }

  // Resolves with the exit code and output of a run that ended by itself; rejects only when it could not be
  // started or was stopped at the limit.
  function run(path: string, args: string[], failure: string): Promise<Ran> {
    return new Promise((resolve, reject) => {
      const child = execFile(path, args, { env: opts.env, cwd: dirname(opts.bridgePath), timeout: TIMEOUT_MS }, (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
        } else if (error.killed) {
          reject(new Error(noAnswer));
        } else if (typeof error.code === "number") {
          resolve({ code: error.code, stdout: String(stdout), stderr: String(stderr) });
        } else {
          reject(new Error(failure));
        }
      });
      // A program that exits before reading its input must not fail the run with a broken pipe.
      child.stdin?.on("error", () => {});
      child.stdin?.end("");
    });
  }

  async function find(path: string): Promise<Found> {
    const found = commands.find(await run(path, commands.get, couldNotLook));
    if (found === null) throw new Error(couldNotLook);
    return found;
  }

  return {
    byHand: `Lobby could not take its entry out of ${commands.agent}. To take it out yourself, run: ${[commands.program, ...commands.remove].join(" ")}`,

    async isInstalled() {
      return (await find(await program())) === "lobbys";
    },

    async plan() {
      const path = await program();
      return [
        `Lobby will run ${commands.agent}'s own command:`,
        "",
        `  ${[path, ...commands.add].map(shellQuote).join(" ")}`,
        "",
        ...commands.adds,
        "",
        "The entry holds only the path of Lobby's bridge script. No address, port or secret is in it.",
      ].join("\n");
    },

    async install() {
      const path = await program();
      const found = await find(path);
      if (found === "lobbys") return;
      if (found === "other") throw new Error(notLobbys);
      if ((await run(path, commands.add, couldNotAdd)).code !== 0) throw new Error(couldNotAdd);
    },

    async remove() {
      const path = await program();
      if ((await find(path)) !== "lobbys") return;
      if ((await run(path, commands.remove, couldNotRemove)).code !== 0) throw new Error(couldNotRemove);
    },
  };
}

export function claudeCodeAgentInstaller(opts: Opts): AgentInstaller {
  const entry = JSON.stringify({ type: "stdio", command: opts.bridgePath });
  return mcpCommandInstaller(opts, {
    agent: "Claude Code", program: "claude",
    add: ["mcp", "add-json", "-s", "user", NAME, entry],
    get: ["mcp", "get", NAME],
    remove: ["mcp", "remove", "-s", "user", NAME],
    // Nothing, Lobby's own entry at user scope, or any other entry.
    find(ran) {
      if (ran.code === 1 && ran.stdout === "" && ran.stderr.startsWith(CLAUDE_ABSENT)) return "absent";
      if (ran.code !== 0) return null;
      const lines = ran.stdout.split("\n");
      if (lines[0] !== `${NAME}:`) return null;
      const field = (label: string) => lines.find((line) => line.trimStart().startsWith(label))?.trimStart();
      const userScope = field("Scope: ")?.startsWith(CLAUDE_USER_SCOPE) ?? false;
      const ours = field("Command: ") === `Command: ${opts.bridgePath}`;
      return userScope && ours ? "lobbys" : "other";
    },
    adds: ["which adds a server named lobby, for every project, with this entry:", "", `  ${entry}`],
  });
}

// env names CODEX_HOME when Lobby must keep Codex away from the person's own folder, as the tests do.
export function codexAgentInstaller(opts: Opts): AgentInstaller {
  return mcpCommandInstaller(opts, {
    agent: "Codex", program: "codex",
    add: ["mcp", "add", NAME, "--", opts.bridgePath],
    get: ["mcp", "get", NAME, "--json"],
    remove: ["mcp", "remove", NAME],
    // Lobby's own entry runs the bridge with no arguments.
    find(ran) {
      if (ran.code === 1 && ran.stdout === "" && ran.stderr.split("\n").includes(CODEX_ABSENT)) return "absent";
      if (ran.code !== 0) return null;
      let found: unknown;
      try {
        found = JSON.parse(ran.stdout);
      } catch {
        return null;
      }
      if (!isObject(found) || found.name !== NAME || !isObject(found.transport)) return null;
      const { type, command, args } = found.transport;
      const noArgs = args === undefined || args === null || (Array.isArray(args) && args.length === 0);
      return type === "stdio" && command === opts.bridgePath && noArgs ? "lobbys" : "other";
    },
    adds: ["which adds a server named lobby to Codex's config.toml, for every project, that runs only this script:", "", `  ${opts.bridgePath}`],
  });
}
