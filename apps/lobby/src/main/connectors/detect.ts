// Whether a harness is on this computer, for Settings' Connect (ADR 0082). Finding is not starting: a Windows .cmd or
// .ps1 shim, as npm installs, counts here, though resolve-program.ts never returns one to be run. Never rejects.
import { stat } from "node:fs/promises";
import { join, win32 } from "node:path";
import { resolveProgram } from "./resolve-program";

export interface Presence {
  programs: string[];                                            // command names, without an extension
  apps?: Partial<Record<NodeJS.Platform, string[]>>;            // paths under one of the app folders, per platform
}

// Each harness's program and desktop app. The Windows apps are under %LOCALAPPDATA%, where their installers put them.
export const PRESENCE: Record<"claude-code" | "codex" | "cursor" | "opencode", Presence> = {
  // Claude's desktop app runs Claude Code sessions too, and reads the same settings file.
  "claude-code": { programs: ["claude"], apps: { darwin: ["Claude.app"], win32: ["AnthropicClaude\\claude.exe"] } },
  codex: { programs: ["codex"], apps: { darwin: ["Codex.app"] } },
  // Cursor, now Grok Build: its command-line agent, the editor's cursor command, or the desktop app.
  cursor: {
    programs: ["agent", "cursor"],
    apps: { darwin: ["Cursor.app", "Grok Build.app"], win32: ["Programs\\cursor\\Cursor.exe", "Programs\\Grok Build\\Grok Build.exe"] },
  },
  opencode: { programs: ["opencode"], apps: { darwin: ["OpenCode.app"], win32: ["Programs\\OpenCode\\OpenCode.exe", "OpenCode\\OpenCode.exe"] } },
};

const WINDOWS_EXTENSIONS = [".exe", ".com", ".cmd", ".bat", ".ps1"];

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

// Paths are built with this computer's own join, so that a test of Windows rules runs on any host; the parts of a
// Windows app path are split on either slash first.
function under(folder: string, ...parts: string[]): string {
  return join(folder, ...parts.flatMap((part) => part.split(/[\\/]/)));
}

// Folders a harness's installer uses that an app opened from the Dock, Start or Finder may not have on its PATH.
function extraFolders(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform === "win32") {
    const home = env.USERPROFILE;
    return [
      env.APPDATA && under(env.APPDATA, "npm"),
      home && under(home, ".local", "bin"),
      home && under(home, ".bun", "bin"),
      home && under(home, ".opencode", "bin"),
      home && under(home, "scoop", "shims"),
      env.LOCALAPPDATA && under(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"),
    ].filter((folder): folder is string => typeof folder === "string");
  }
  const home = env.HOME;
  return [
    home && under(home, ".local", "bin"),
    home && under(home, ".bun", "bin"),
    home && under(home, ".opencode", "bin"),
  ].filter((folder): folder is string => typeof folder === "string");
}

async function onWindows(name: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const pathVar = env.PATH ?? env.Path ?? "";
  const folders = [...pathVar.split(";"), ...extraFolders(env, "win32")]
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter((dir) => dir !== "" && win32.isAbsolute(dir));
  for (const folder of folders) {
    for (const ext of WINDOWS_EXTENSIONS) if (await exists(under(folder, name + ext))) return true;
  }
  return false;
}

// appFolders: where desktop apps live on this platform (/Applications on macOS, %LOCALAPPDATA% on Windows). A test
// names its own, or none.
export async function isPresent(
  presence: Presence, opts: { env: NodeJS.ProcessEnv; platform?: NodeJS.Platform; appFolders?: string[] },
): Promise<boolean> {
  const platform = opts.platform ?? process.platform;
  try {
    for (const app of presence.apps?.[platform] ?? []) {
      for (const folder of opts.appFolders ?? []) {
        if (await exists(under(folder, app))) return true;
      }
    }
    for (const name of presence.programs) {
      if (!/^[A-Za-z0-9._-]+$/.test(name)) continue;
      if (platform === "win32") {
        if (await onWindows(name, opts.env)) return true;
        continue;
      }
      if ((await resolveProgram(name, opts.env, platform)) !== null) return true;
      for (const folder of extraFolders(opts.env, platform)) if (await exists(under(folder, name))) return true;
    }
  } catch {
    // Not found.
  }
  return false;
}
