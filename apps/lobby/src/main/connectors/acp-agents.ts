import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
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
  unsafe?(): Promise<boolean>;                          // the person's own settings would let a task act with nobody asked
  // For an agent with a protocol of its own: a peer that answers this protocol's calls with it.
  peer?(fromAgent: NodeJS.ReadableStream, toAgent: NodeJS.WritableStream, req: SessionRequest): WirePeer;
}

// Cursor's `agent acp` runs on the person's existing sign-in: nothing is added to its arguments or environment.
export const cursorAgent: AcpAgentSpec = {
  id: "cursor",
  async command() {
    const file = await resolveProgram("agent", process.env);
    return file ? { file, args: ["acp"], env: {} } : null;
  },
  modeFor: (mode) => ({ setModeId: mode === "read-only" ? "ask" : "agent" }),
};

// The permission rules every OpenCode task runs with (ADR 0083). OpenCode runs a command or an edit without asking by
// default, so a task's are set to ask, at the top level and for each of its two agents, whose own rules would win
// otherwise. A read-only task denies every ask. A folder outside the work folder asks too, but one the microapp was
// granted is allowed, so its tools can reach it; an edit there still asks.
export function opencodeRules(req: Pick<SessionRequest, "extraFolders">): string {
  const outside: Record<string, string> = { "*": "ask" };
  for (const f of req.extraFolders ?? []) outside[join(f.path, "*")] = "allow";
  const ask = { edit: "ask", bash: "ask", webfetch: "ask", websearch: "ask", external_directory: outside };
  return JSON.stringify({ permission: ask, agent: { build: { permission: ask }, plan: { permission: ask } } });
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
// then where its install script puts it, then inside its desktop app.
export const opencodeAgent: AcpAgentSpec = {
  id: "opencode",
  async command() {
    const found = await resolveProgram("opencode", process.env);
    const candidates = [
      found,
      join(homedir(), ".opencode", "bin", process.platform === "win32" ? "opencode.exe" : "opencode"),
      ...(process.platform === "darwin" ? ["/Applications/OpenCode.app/Contents/MacOS/opencode-cli", join(homedir(), "Applications", "OpenCode.app", "Contents", "MacOS", "opencode-cli")] : []),
    ];
    const file = await firstExecutable(candidates);
    return file ? { file, args: ["acp"], env: {} } : null;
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

// Codex has no protocol mode: its own `codex app-server` is spoken through codex-wire.ts, on the person's sign-in.
export function codexAgent(appFolders: string[]): AcpAgentSpec {
  return {
    id: "codex",
    async command() {
      const file = await codexProgram(process.env, appFolders);
      return file ? { file, args: ["app-server"], env: {} } : null;
    },
    modeFor: () => ({}), // the thread is started with the sandbox and approvals of its mode
    peer: codexPeer,
  };
}

// Antigravity's `agy acp`. Its default and plan modes ask before a command, an edit and a read outside the folders of
// the session; "always-proceed" in its settings makes every mode run them unasked, so a task is refused then.
export function antigravityAgent(home = homedir()): AcpAgentSpec {
  const settings = join(home, ".gemini", "antigravity-cli", "settings.json");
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
    async unsafe() {
      const text = await readFile(settings, "utf8").catch(() => "");
      return /"toolPermission"\s*:\s*"always-proceed"/.test(text);
    },
  };
}
