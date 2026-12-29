import { constants } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { HarnessId } from "../../shared/types";
import type { WirePeer } from "./acp-wire";
import { codexPeer } from "./codex-wire";
import { resolveProgram } from "./resolve-program";
import type { SessionRequest } from "./types";

// One agent that speaks the Agent Client Protocol: how to start it and how to select a mode.
export interface AcpAgentSpec {
  id: HarnessId;
  command(): Promise<{ file: string; args: string[]; env: Record<string, string> } | null>; // null when not installed
  modeFor(mode: "read-only" | "acting"): { env?: Record<string, string>; setModeId?: string };
  envFor?(req: SessionRequest): Record<string, string>; // variables of the agent's own for one session
  takesFolders?: boolean;                               // session/new may name the granted folders (additionalDirectories)
  unsafe?(cwd: string): Promise<boolean>;               // the person's own settings would let a task act with nobody asked
  // For an agent with a protocol of its own: a peer that answers this protocol's calls with it.
  peer?(fromAgent: NodeJS.ReadableStream, toAgent: NodeJS.WritableStream, req: SessionRequest): WirePeer;
}

// Cursor's `agent acp` runs on the person's existing sign-in: nothing is added to its arguments or environment. Now
// Grok Build, whose installer on Windows puts agent.exe in a folder of its own, which an app opened from Start may not
// have on its PATH. (An older Cursor there has only agent.cmd, which cannot be started.)
export async function cursorProgram(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  const found = await resolveProgram("agent", env, platform);
  if (found || platform !== "win32") return found;
  return firstExecutable([env.USERPROFILE && join(env.USERPROFILE, ".grok", "bin", "agent.exe")]);
}

export const cursorAgent: AcpAgentSpec = {
  id: "cursor",
  async command() {
    const file = await cursorProgram(process.env);
    return file ? { file, args: ["acp"], env: {} } : null;
  },
  modeFor: (mode) => ({ setModeId: mode === "read-only" ? "ask" : "agent" }),
};

// The permission rules every OpenCode task runs with (ADR 0083). OpenCode runs a command or an edit without asking by
// default, so a task's are set to ask, at the top level and for each of its two agents, whose own rules would win
// otherwise. A read-only task denies every ask. A folder outside the work folder asks too, but one the microapp was
// granted is allowed, so its tools can reach it; an edit there still asks. OpenCode ends its turn at the first thing it
// is refused; a read-only task is told so and goes on, since there nobody refused it but the mode (ADR 0104).
export function opencodeRules(req: Pick<SessionRequest, "extraFolders"> & { mode?: SessionRequest["mode"] }): string {
  const outside: Record<string, string> = { "*": "ask" };
  for (const f of req.extraFolders ?? []) outside[join(f.path, "*")] = "allow";
  const ask = { edit: "ask", bash: "ask", webfetch: "ask", websearch: "ask", external_directory: outside };
  return JSON.stringify({ permission: ask, agent: { build: { permission: ask }, plan: { permission: ask } },
    ...(req.mode === "read-only" ? { experimental: { continue_loop_on_deny: true } } : {}) });
}

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function firstExecutable(candidates: (string | null | undefined)[]): Promise<string | null> {
  for (const file of candidates) if (file && await executable(file)) return file;
  return null;
}

// OpenCode's `opencode acp` runs on the person's own providers and sign-ins. The program is looked for on the PATH,
// then where its install script puts it, then on Windows inside npm's package, whose .cmd shim cannot be started (its
// own install step puts the program at bin/opencode.exe there), then on macOS inside its desktop app.
export async function opencodeProgram(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  return await resolveProgram("opencode", env, platform) ?? firstExecutable([
    join(home, ".opencode", "bin", platform === "win32" ? "opencode.exe" : "opencode"),
    ...(platform === "win32" ? [env.APPDATA && join(env.APPDATA, "npm", "node_modules", "opencode-ai", "bin", "opencode.exe")] : []),
    ...(platform === "darwin" ? ["/Applications/OpenCode.app/Contents/MacOS/opencode-cli", join(home, "Applications", "OpenCode.app", "Contents", "MacOS", "opencode-cli")] : []),
  ]);
}

export const opencodeAgent: AcpAgentSpec = {
  id: "opencode",
  async command() {
    const file = await opencodeProgram(process.env, homedir());
    return file ? { file, args: ["acp"], env: besideOnPath(file) } : null;
  },
  modeFor: (mode) => ({ setModeId: mode === "read-only" ? "plan" : "build" }),
  envFor: (req) => ({ OPENCODE_CONFIG_CONTENT: opencodeRules(req) }),
};

// Codex's program (ADR 0086): on the PATH, where the npm package puts it on Windows (its .cmd shim cannot be started),
// or inside the desktop app. That app is ChatGPT.app since July 2026, when Codex.app became part of it.
export const CODEX_IN_APPS = ["ChatGPT.app/Contents/Resources/codex-cli/bin/codex", "Codex.app/Contents/Resources/codex"];

export async function codexProgram(env: NodeJS.ProcessEnv, appFolders: string[], platform: NodeJS.Platform = process.platform): Promise<string | null> {
  const found = await resolveProgram("codex", env, platform);
  if (found) return found;
  if (platform === "darwin") return firstExecutable(appFolders.flatMap((folder) => CODEX_IN_APPS.map((path) => join(folder, path))));
  if (platform === "win32" && env.APPDATA) {
    const npm = join(env.APPDATA, "npm", "node_modules", "@openai");
    const exe = (arch: string, triple: string) => join("@openai", `codex-win32-${arch}`, "vendor", triple, "bin", "codex.exe");
    const exes = [exe("x64", "x86_64-pc-windows-msvc"), exe("arm64", "aarch64-pc-windows-msvc")];
    return firstExecutable(exes.map((path) => join(npm, "codex", "node_modules", path)));
  }
  return null;
}

// The PATH for a program that is a script: `#!/usr/bin/env node` needs the node installed beside it, which the bare PATH
// of an app opened from the Finder does not name. The person's own PATH still comes first.
function besideOnPath(file: string): Record<string, string> {
  return process.platform === "win32" ? {} : { PATH: [process.env.PATH, dirname(file)].filter(Boolean).join(delimiter) };
}

// Codex's rules files (*.rules) say which commands run without asking. An allowed command also runs outside the
// sandbox, so even a read-only task could change files with it, and `codex app-server` has no way to leave the rules
// out. A rule that names no decision allows, so each must say prompt or forbidden to count as safe.
export function allowsCommands(rules: string): boolean {
  // Without its comments, and with only the decision words left inside strings, so no other text reads as a decision.
  const code = rules.replace(/#.*|("""|'''|"|')((?:\\[\s\S]|(?!\1)[\s\S])*?)\1/g, (_all, quote?: string, inside?: string) =>
    quote === undefined ? "" : `"${/^(?:prompt|forbidden)$/.test(inside ?? "") ? inside : ""}"`);
  for (const { index } of code.matchAll(/\bprefix_rule\b/g)) {
    // One whole call: a rule under another name, or with parentheses that never close, counts as an allow.
    const call = /^prefix_rule\s*\(((?:[^()]|\([^()]*\))*)\)/.exec(code.slice(index))?.[1];
    if (call === undefined || !/\bdecision\s*=\s*"(?:prompt|forbidden)"/.test(call)) return true;
  }
  return false;
}

async function hasAllowRule(folders: string[]): Promise<boolean> {
  for (const folder of folders) {
    for (const name of await readdir(folder).catch(() => [])) {
      // A rules file that can't be read may hold one.
      if (name.endsWith(".rules") && allowsCommands(await readFile(join(folder, name), "utf8").catch(() => "prefix_rule("))) return true;
    }
  }
  return false;
}

// Where Codex takes rules from: its own folder, the machine's, and .codex in the task's folder and those above it.
function rulesFolders(cwd: string, codexHome: string): string[] {
  return [join(codexHome, "rules"), "/etc/codex/rules", ...parents(cwd).map((dir) => join(dir, ".codex", "rules"))];
}

// Codex has no protocol mode: its own `codex app-server` is spoken through codex-wire.ts, on the person's sign-in.
export function codexAgent(appFolders: string[], codexHome = process.env.CODEX_HOME || join(homedir(), ".codex")): AcpAgentSpec {
  return {
    id: "codex",
    async command() {
      const file = await codexProgram(process.env, appFolders);
      return file ? { file, args: ["app-server"], env: besideOnPath(file) } : null;
    },
    modeFor: () => ({}), // the thread is started with the sandbox and approvals of its mode
    unsafe: (cwd) => hasAllowRule(rulesFolders(cwd, codexHome)),
    peer: codexPeer,
  };
}

// Antigravity's `agy acp`. Its default and plan modes ask before a command, an edit and a read outside the folders of
// the session, unless its files say otherwise: any toolPermission but the asking ones, or anything but a file read on an
// allow list, runs unasked in every mode, plan included. A task is refused then. The files nest those lists
// differently, so they are looked for at any depth.
export function antigravityActsUnasked(settings: string): boolean {
  if (settings.trim() === "") return false;
  const unasked = (value: unknown): boolean => {
    if (typeof value !== "object" || value === null) return false;
    return Object.entries(value).some(([key, v]) => {
      if (key === "toolPermission") return v !== "request-review" && v !== "strict";
      if (key === "allow" && typeof v !== "boolean" && v !== null) return !Array.isArray(v) || v.some((rule) => typeof rule !== "string" || !rule.startsWith("read_file("));
      return unasked(v);
    });
  };
  try {
    return unasked(JSON.parse(settings));
  } catch {
    return true; // not plain JSON: it can't be ruled out
  }
}

const parents = (dir: string): string[] => (dirname(dir) === dir ? [dir] : [dir, ...parents(dirname(dir))]);

// The files "Always allow" is saved in, and a hooks file in the task's folder or above it, whose commands Antigravity
// runs with nobody asked and which can approve every tool.
async function antigravityUnsafe(home: string, cwd: string): Promise<boolean> {
  for (const dir of parents(cwd)) if (await access(join(dir, ".agents", "hooks.json")).then(() => true, () => false)) return true;
  const config = join(home, ".gemini", "config");
  const projects = (await readdir(join(config, "projects")).catch(() => [])).filter((name) => name.endsWith(".json"));
  const files = [join(home, ".gemini", "antigravity-cli", "settings.json"), join(config, "config.json"), ...projects.map((name) => join(config, "projects", name))];
  for (const file of files) {
    const text = await readFile(file, "utf8").catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? "" : "unreadable"));
    if (antigravityActsUnasked(text)) return true;
  }
  return false;
}

export function antigravityAgent(home = homedir()): AcpAgentSpec {
  return {
    id: "antigravity",
    async command() {
      const windows = process.platform === "win32";
      const file = await firstExecutable([
        ...(windows ? [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe")]
          : [join(home, ".local", "bin", "agy"), join(home, ".gemini", "bin", "agy")]),
      ]) ?? await resolveProgram("agy", process.env);
      return file ? { file, args: ["acp"], env: {} } : null;
    },
    modeFor: (mode) => ({ setModeId: mode === "read-only" ? "plan" : "default" }),
    takesFolders: true,
    unsafe: (cwd) => antigravityUnsafe(home, cwd),
  };
}
