// Which git program Lobby starts to fetch a microapp or the Community list. On macOS and Linux it is `git`, found on
// the PATH by execFile as before. Windows ships no git, and an installer's choice can leave it off the PATH, so there it
// is git.exe on the PATH, then in the folders Git for Windows installs to: for everyone under Program Files, or for one
// person under their own Programs folder. Looked for at each fetch, so a git installed while Lobby runs is found at the
// next Try again. null when there is none.
// GitHub's gh is looked for in the same way, for the commands microapps run (ADR 0109).
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { resolveOnWindows } from "../connectors/resolve-program";

export async function findGit(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform !== "win32") return "git";
  return onWindows("git", ["Git", "cmd", "git.exe"], env);
}

export async function findGh(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform !== "win32") return "gh";
  return onWindows("gh", ["GitHub CLI", "gh.exe"], env);
}

async function onWindows(name: string, installed: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  const onPath = await resolveOnWindows(name, env);
  if (onPath !== null) return onPath;
  const roots = [env.ProgramFiles, env.ProgramW6432, env["ProgramFiles(x86)"], env.LOCALAPPDATA === undefined ? undefined : join(env.LOCALAPPDATA, "Programs")];
  for (const root of roots) {
    if (root === undefined || root === "") continue;
    const candidate = join(root, ...installed);
    if (await stat(candidate).then((s) => s.isFile(), () => false)) return candidate;
  }
  return null;
}
