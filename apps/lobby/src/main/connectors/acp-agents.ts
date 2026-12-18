import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HarnessId } from "../../shared/types";
import { resolveProgram } from "./resolve-program";
import type { SessionRequest } from "./types";

// One agent that speaks the Agent Client Protocol: how to start it and how to select a mode.
export interface AcpAgentSpec {
  id: HarnessId;
  command(): Promise<{ file: string; args: string[]; env: Record<string, string> } | null>; // null when not installed
  modeFor(mode: "read-only" | "acting"): { env?: Record<string, string>; setModeId?: string };
  envFor?(req: SessionRequest): Record<string, string>; // variables of the agent's own for one session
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
    for (const file of candidates) if (file && await executable(file)) return { file, args: ["acp"], env: {} };
    return null;
  },
  modeFor: (mode) => ({ setModeId: mode === "read-only" ? "plan" : "build" }),
  envFor: (req) => ({ OPENCODE_CONFIG_CONTENT: opencodeRules(req) }),
};
