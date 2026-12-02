import type { HarnessId } from "../../shared/types";
import { resolveProgram } from "./resolve-program";

// One agent that speaks the Agent Client Protocol: how to start it and how to select a mode.
export interface AcpAgentSpec {
  id: HarnessId;
  command(): Promise<{ file: string; args: string[]; env: Record<string, string> } | null>; // null when not installed
  modeFor(mode: "read-only" | "acting"): { env?: Record<string, string>; setModeId?: string };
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
