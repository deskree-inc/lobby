// Whether a harness is on this computer, for Settings' Connect (ADR 0082). Finding is not starting: a Windows .cmd or
// .ps1 shim, as npm installs, counts here, though resolve-program.ts never returns one to be run. Never rejects.
import { access, constants, stat } from "node:fs/promises";
import { join, win32 } from "node:path";
import type { HarnessId } from "../../shared/types";
import { CODEX_IN_APPS } from "./acp-agents";
import { resolveProgram } from "./resolve-program";

export interface Presence {
  programs: string[];                                            // command names, without an extension
  apps?: Partial<Record<NodeJS.Platform, string[]>>;            // paths under one of the app folders, per platform
}

// Each harness's program and desktop app. The Windows apps are under %LOCALAPPDATA%, where their installers put them.
export const PRESENCE: Record<HarnessId, Presence> = {
  // Claude's desktop app runs Claude Code sessions too, and reads the same settings file.
  "claude-code": { programs: ["claude"], apps: { darwin: ["Claude.app"], win32: ["AnthropicClaude\\claude.exe"] } },
  // Codex.app became part of ChatGPT.app in July 2026 (ADR 0086). An older ChatGPT.app has no Codex in it, so the program
  // inside is looked for, not the app.
  codex: { programs: ["codex"], apps: { darwin: ["Codex.app", CODEX_IN_APPS[0]!] } },
  // Cursor, now Grok Build: its command-line agent, the editor's cursor command, or the desktop app.
  cursor: {
    programs: ["agent", "cursor"],
    apps: { darwin: ["Cursor.app", "Grok Build.app"], win32: ["Programs\\cursor\\Cursor.exe", "Programs\\Grok Build\\Grok Build.exe"] },
  },
  opencode: { programs: ["opencode"], apps: { darwin: ["OpenCode.app"], win32: ["Programs\\OpenCode\\OpenCode.exe", "OpenCode\\OpenCode.exe"] } },
  // Its agent app, its editor, or its command-line agent. Where its apps go on Windows and Linux is not known yet;
  // on Windows its command-line agent goes in a folder of its own.
  antigravity: { programs: ["agy"], apps: { darwin: ["Antigravity.app", "Antigravity IDE.app"], win32: ["agy\\bin\\agy.exe"] } },
};

const WINDOWS_EXTENSIONS = [".exe", ".com", ".cmd", ".bat", ".ps1"];

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

async function runnable(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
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
    home && under(home, ".gemini", "bin"),
  ].filter((folder): folder is string => typeof folder === "string");
}

async function onWindows(name: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const pathVar = env.PATH ?? env.Path ?? "";
  const folders = [...pathVar.split(";"), ...extraFolders(env, "win32")]
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter((dir) => dir !== "" && win32.isAbsolute(dir));
  for (const folder of folders) {
    for (const ext of WINDOWS_EXTENSIONS) {
      const path = under(folder, name + ext);
      if (await exists(path)) return path;
    }
  }
  return null;
}

// appFolders: where desktop apps live on this platform (/Applications on macOS, %LOCALAPPDATA% on Windows). A test
// names its own, or none. Returns the path of what was found, so a later look can check that path first and need no
// login shell while it is still there (ADR 0082).
export async function findPresence(
  presence: Presence, opts: { env: NodeJS.ProcessEnv; platform?: NodeJS.Platform; appFolders?: string[] },
): Promise<string | null> {
  const platform = opts.platform ?? process.platform;
  try {
    for (const app of presence.apps?.[platform] ?? []) {
      for (const folder of opts.appFolders ?? []) {
        const path = under(folder, app);
        if (await exists(path)) return path;
      }
    }
    const names = presence.programs.filter((name) => /^[A-Za-z0-9._-]+$/.test(name));
    if (platform === "win32") {
      for (const name of names) {
        const path = await onWindows(name, opts.env);
        if (path !== null) return path;
      }
      return null;
    }
    // The installers' own folders first: they cost a stat each, and the login shell below can take seconds.
    for (const name of names) {
      for (const folder of extraFolders(opts.env, platform)) {
        const path = under(folder, name);
        if (await runnable(path)) return path;
      }
    }
    for (const name of names) {
      const path = await resolveProgram(name, opts.env, platform);
      if (path !== null) return path;
    }
  } catch {
    // Not found.
  }
  return null;
}

export async function isPresent(
  presence: Presence, opts: { env: NodeJS.ProcessEnv; platform?: NodeJS.Platform; appFolders?: string[] },
): Promise<boolean> {
  return (await findPresence(presence, opts)) !== null;
}

// Whether a path found earlier is still there: a stat, never a login shell.
export async function stillThere(path: string): Promise<boolean> {
  return exists(path);
}
