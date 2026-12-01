import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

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
export async function resolveProgram(name: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return null;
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
