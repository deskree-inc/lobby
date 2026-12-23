import type { TaskFailure } from "./task-failure";
import type { HarnessId } from "./types";

// The agents a task Lobby starts can run on (ADR 0083, 0086): Claude Code by its program, Codex by its app server, the
// others by their protocol mode.
export const TASK_HARNESSES: readonly HarnessId[] = ["claude-code", "codex", "cursor", "opencode", "antigravity"];
// Claude Code's effort levels, as --effort takes them. Absent: Claude Code's own default.
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
// One agent's model and effort for Lobby's tasks, and what it offers. An option's value is the agent's own name for it.
export interface TaskOption { value: string; name: string }
export interface TaskAgentChoices {
  model?: string; effort?: string;                         // the saved choice; absent: the agent's own default
  models: TaskOption[]; efforts: TaskOption[];             // what the agent offers; efforts for the chosen model
  defaultModel?: string; defaultEffort?: string;           // what the agent uses when nothing is chosen, if it said
  error?: string;                                          // Lobby's own words, when the agent could not be asked
  missing?: TaskFailure;                                   // what keeps it from running a task at all; error says it in words
}
