// Adds Lobby's entry to Claude Code's MCP servers and takes it out again, with the harness's own `claude mcp`
// commands. Lobby never opens the file that holds them: the program keeps it, rewrites it and locks it itself.
//
// The command lines, from the installed program's help and from runs in a temp CLAUDE_CONFIG_DIR and HOME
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
// Each run is the resolved program, with no shell, the environment given, a 10 second limit, and the bridge's
// folder as its working folder, so no project or local entry of another folder is in view. No run is given the
// connector's token, its port or the address file. No error carries the program's output or a file's contents.
import { execFile } from "node:child_process";
import { dirname } from "node:path";

export interface AgentInstaller { isInstalled(): Promise<boolean>; plan(): Promise<string>; install(): Promise<void>; remove(): Promise<void> }

const NAME = "lobby";
const REMOVE = ["mcp", "remove", "-s", "user", NAME];
const GET = ["mcp", "get", NAME];
const TIMEOUT_MS = 10_000;

const NOT_FOUND = "Lobby could not find Claude Code's claude program.";
const NO_ANSWER = "Claude Code's claude program did not answer within 10 seconds.";
const COULD_NOT_ADD = "Claude Code's claude program could not add Lobby's entry.";
const COULD_NOT_REMOVE = "Claude Code's claude program could not remove Lobby's entry.";
const COULD_NOT_LOOK = "Claude Code's claude program could not look up Lobby's entry.";
const NOT_LOBBYS = "Claude Code already has an MCP server named lobby that is not Lobby's, so Lobby left it as it is.";

const ABSENT = `No MCP server named "${NAME}".`;
const USER_SCOPE = "Scope: User config";

type Found = "absent" | "lobbys" | "other";

// One argument as a POSIX shell reads it: left bare when it holds only plain characters, otherwise inside
// single quotes, with each single quote written as '\''. The plan's command line can then be pasted as is.
function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_\/.,:@%+=-]+$/.test(arg)) return arg;
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

type Ran = { code: number; stdout: string; stderr: string };

export function claudeCodeAgentInstaller(opts: { program(): Promise<string | null>; env: NodeJS.ProcessEnv; bridgePath: string }): AgentInstaller {
  const entry = JSON.stringify({ type: "stdio", command: opts.bridgePath });
  const add = ["mcp", "add-json", "-s", "user", NAME, entry];

  async function program(): Promise<string> {
    const path = await opts.program();
    if (path === null) throw new Error(NOT_FOUND);
    return path;
  }

  // Resolves with the exit code and output of a run that ended by itself; rejects only when it could not be
  // started or was stopped at the limit.
  function run(path: string, args: string[], input: string, failure: string): Promise<Ran> {
    return new Promise((resolve, reject) => {
      const child = execFile(path, args, { env: opts.env, cwd: dirname(opts.bridgePath), timeout: TIMEOUT_MS }, (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
        } else if (error.killed) {
          reject(new Error(NO_ANSWER));
        } else if (typeof error.code === "number") {
          resolve({ code: error.code, stdout: String(stdout), stderr: String(stderr) });
        } else {
          reject(new Error(failure));
        }
      });
      // A program that exits before reading its input must not fail the run with a broken pipe.
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    });
  }

  // What `get` shows for the name: nothing, Lobby's own entry at user scope, or any other entry.
  async function find(path: string): Promise<Found> {
    const ran = await run(path, GET, "", COULD_NOT_LOOK);
    if (ran.code === 1 && ran.stdout === "" && ran.stderr.startsWith(ABSENT)) return "absent";
    if (ran.code !== 0) throw new Error(COULD_NOT_LOOK);
    const lines = ran.stdout.split("\n");
    if (lines[0] !== `${NAME}:`) throw new Error(COULD_NOT_LOOK);
    const field = (label: string) => lines.find((line) => line.trimStart().startsWith(label))?.trimStart();
    const userScope = field("Scope: ")?.startsWith(USER_SCOPE) ?? false;
    const ours = field("Command: ") === `Command: ${opts.bridgePath}`;
    return userScope && ours ? "lobbys" : "other";
  }

  return {
    async isInstalled() {
      return (await find(await program())) === "lobbys";
    },

    async plan() {
      const path = await program();
      return [
        "Lobby will run Claude Code's own command:",
        "",
        `  ${[path, ...add].map(shellQuote).join(" ")}`,
        "",
        "which adds a server named lobby, for every project, with this entry:",
        "",
        `  ${entry}`,
        "",
        "The entry holds only the path of Lobby's bridge script. No address, port or secret is in it.",
      ].join("\n");
    },

    async install() {
      const path = await program();
      const found = await find(path);
      if (found === "lobbys") return;
      if (found === "other") throw new Error(NOT_LOBBYS);
      if ((await run(path, add, "", COULD_NOT_ADD)).code !== 0) throw new Error(COULD_NOT_ADD);
    },

    async remove() {
      const path = await program();
      if ((await find(path)) !== "lobbys") return;
      if ((await run(path, REMOVE, "", COULD_NOT_REMOVE)).code !== 0) throw new Error(COULD_NOT_REMOVE);
    },
  };
}
