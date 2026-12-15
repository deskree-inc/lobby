import { spawn, type ChildProcess } from "node:child_process";
import { isAbsolute } from "node:path";
import { usualDirs } from "./servers/start";

// A packaged Lobby opened from the Finder gets launchd's environment: PATH /usr/bin:/bin:/usr/sbin:/sbin and no LANG,
// proxy or certificate settings. A program the person installed under ~/.local/bin or Homebrew is not found, and a
// script that starts `#!/usr/bin/env node` cannot find node. So, once at start, Lobby asks the person's login shell for
// these names only, as a terminal would have them, and every program Lobby starts gets them (ADR 0067).
//
// Never a key or a token: the shell prints its environment into grep, inside the shell, and only the lines of these
// names reach Lobby.
export const SHELL_NAMES = [
  "PATH", "LANG", "LC_ALL", "LC_CTYPE",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "no_proxy", "all_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "CLAUDE_CONFIG_DIR", "CODEX_HOME",
] as const;

const MARK = "__lobby_shell_env__";
const MAX_BYTES = 256 * 1024;

// What the shell runs: a line Lobby looks for, then the names' lines. Anything the person's startup files print comes
// before the line and is passed over. Plain enough for zsh, bash and fish.
export const SHELL_SCRIPT = `printf '\\n%s\\n' ${MARK}; /usr/bin/env | /usr/bin/grep -E '^(${SHELL_NAMES.join("|")})='`;

// The names' values from what the shell printed after the last such line. An empty value is left out.
export function parseShellEnv(out: string): Record<string, string> {
  const at = out.lastIndexOf(`\n${MARK}\n`);
  if (at < 0) return {};
  const got: Record<string, string> = {};
  for (const line of out.slice(at + MARK.length + 2).split("\n")) {
    const eq = line.indexOf("=");
    const name = line.slice(0, eq);
    const value = line.slice(eq + 1);
    if (eq > 0 && (SHELL_NAMES as readonly string[]).includes(name) && value !== "") got[name] = value;
  }
  return got;
}

// Runs the login shell, interactive so what its rc file adds to PATH counts, with no terminal and nothing to read: a
// file that waits for input, or starts tmux, ends or is ended at the limit, and Lobby goes on with what it has.
export function readShellEnv(shell: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(shell, ["-lic", SHELL_SCRIPT], { env: { ...env, TERM: "dumb" }, stdio: ["ignore", "pipe", "ignore"], detached: true });
    } catch {
      resolve({});
      return;
    }
    // Kept as bytes and read once, so a character split between two chunks is read whole.
    const chunks: Buffer[] = [];
    let bytes = 0;
    const read = () => parseShellEnv(Buffer.concat(chunks).toString("utf8"));
    const end = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    };
    // Done at the limit without waiting for close: a program the startup file started in a group of its own can hold
    // the pipe open after the shell is gone, and Lobby's start waits on this.
    let done = false;
    const finish = (got: Record<string, string>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      end();
      child.stdout?.destroy();
      resolve(got);
    };
    const timer = setTimeout(() => finish(read()), timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      chunks.push(chunk);
      if (bytes > MAX_BYTES) finish({});
    });
    child.on("error", () => finish({}));
    // (a shell that leaves something running in its group: ended with it)
    child.on("close", () => finish(read()));
  });
}

// Lobby's environment with the shell's names added: PATH is the shell's folders, then Lobby's own, then the usual
// install folders, each once; any other name Lobby already has keeps its value. With no LANG from either, one made
// from the system's language, in UTF-8.
export function withShellEnv(current: NodeJS.ProcessEnv, shell: Record<string, string>, home: string, locale: string): Record<string, string> {
  const added: Record<string, string> = {};
  const dirs = [...(shell.PATH ?? "").split(":"), ...(current.PATH ?? "").split(":"), ...usualDirs(home)].filter((d) => isAbsolute(d));
  added.PATH = [...new Set(dirs)].join(":");
  for (const name of SHELL_NAMES) {
    if (name === "PATH" || current[name] !== undefined && current[name] !== "") continue;
    if (shell[name] !== undefined) added[name] = shell[name];
  }
  if (!current.LANG && !added.LANG && !current.LC_ALL && !added.LC_ALL) {
    // (a language with its region, such as de-DE; anything else, US English, whose UTF-8 is what matters)
    const tag = /^([a-z]{2})[-_]([A-Z]{2})\b/.exec(locale);
    added.LANG = tag ? `${tag[1]}_${tag[2]}.UTF-8` : "en_US.UTF-8";
  }
  return added;
}
