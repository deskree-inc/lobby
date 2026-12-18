// Which git program Lobby starts to fetch a microapp or the Community list. On macOS and Linux it is `git`, found on
// the PATH by execFile as before. Windows ships no git, and an installer's choice can leave it off the PATH, so there it
// is git.exe on the PATH, then in the folders Git for Windows installs to: for everyone under Program Files, or for one
// person under their own Programs folder. Looked for at each fetch, so a git installed while Lobby runs is found at the
// next Try again. null when there is none.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { resolveOnWindows } from "../connectors/resolve-program";

export async function findGit(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform !== "win32") return "git";
  const onPath = await resolveOnWindows("git", env);
  if (onPath !== null) return onPath;
  const roots = [env.ProgramFiles, env.ProgramW6432, env["ProgramFiles(x86)"], env.LOCALAPPDATA === undefined ? undefined : join(env.LOCALAPPDATA, "Programs")];
  for (const root of roots) {
    if (root === undefined || root === "") continue;
    const candidate = join(root, "Git", "cmd", "git.exe");
    if (await stat(candidate).then((s) => s.isFile(), () => false)) return candidate;
  }
  return null;
}
