import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { isAbsolute, join, win32 } from "node:path";

const SHELL_TIMEOUT_MS = 5_000;

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Finds a harness program on PATH, then through the person's login shell, because an app opened from the
// Finder gets a bare PATH and harnesses are often installed under a version manager's folder. Never rejects.
export async function resolveProgram(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return null;
  if (platform === "win32") return resolveOnWindows(name, env);
  for (const dir of (env.PATH ?? "").split(":")) {
    if (dir === "") continue;
    const candidate = join(dir, name);
    if (await isExecutableFile(candidate)) return candidate;
  }
  const shell = env.SHELL;
  if (!shell) return null;
  const stdout = await new Promise<string | null>((resolve) => {
    try {
      execFile(shell, ["-lic", `command -v ${name}`], { env, timeout: SHELL_TIMEOUT_MS }, (err, out) => {
        resolve(err ? null : String(out));
      });
    } catch {
      resolve(null);
    }
  });
  const last = stdout?.split("\n").map((line) => line.trim()).filter(Boolean).at(-1);
  if (last && isAbsolute(last) && (await isExecutableFile(last))) return last;
  return null;
}

// Windows: the PATH is split on ";" and a program is a .exe (or .com) file. A .cmd or .bat shim, as npm installs, is
// never returned: Node cannot start one without cmd.exe, which would read the arguments, prompts included, as a
// command line. Claude Code's own installer gives claude.exe. There is no login shell to ask.
export async function resolveOnWindows(name: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const pathVar = env.PATH ?? env.Path ?? "";
  for (const dir of pathVar.split(";")) {
    const folder = dir.trim().replace(/^"(.*)"$/, "$1");
    if (folder === "" || !win32.isAbsolute(folder)) continue;
    for (const ext of [".exe", ".com"]) {
      const candidate = join(folder, name + ext);
      try {
        if ((await stat(candidate)).isFile()) return candidate;
      } catch {
        // not here
      }
    }
  }
  return null;
}

// Claude Code's program, for its tasks and its `claude mcp` commands. On Windows, when it isn't on the PATH as a .exe,
// also where its own installer puts it (which leaves the PATH to the person), and inside npm's package, whose shim
// can't be started.
export async function claudeProgram(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  const found = await resolveProgram("claude", env, platform);
  if (found !== null || platform !== "win32") return found;
  const places = [
    env.USERPROFILE && join(env.USERPROFILE, ".local", "bin", "claude.exe"),
    env.APPDATA && join(env.APPDATA, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
  ];
  for (const place of places) {
    if (place && (await isExecutableFile(place))) return place;
  }
  return null;
}
