// Where each harness keeps its hooks, and the events Lobby listens to there.
import type { HarnessId } from "../../shared/types";

export interface HookTarget {
  harness: HarnessId;
  filePath: string;                               // the harness's own file
  // "nested" (the default): Claude Code's and Codex's shape, event -> matcher groups -> handlers. "flat": Cursor's,
  // "version": 1 and event -> handlers.
  format?: "nested" | "flat";
  events: { name: string; matcher?: string }[];
}

// The ten events of Task 2 step 3. No matcher means the group fires for every tool.
export function claudeCodeTarget(settingsPath: string): HookTarget { // real path: ~/.claude/settings.json, or $CLAUDE_CONFIG_DIR/settings.json
  return {
    harness: "claude-code",
    filePath: settingsPath,
    events: [
      { name: "SessionStart" },
      { name: "UserPromptSubmit" },
      { name: "PermissionRequest" },
      { name: "PermissionDenied" },
      { name: "PostToolUse" },
      { name: "PostToolUseFailure" },
      { name: "Notification", matcher: "permission_prompt|idle_prompt" },
      { name: "Stop" },
      { name: "StopFailure" },
      { name: "SessionEnd" },
    ],
  };
}

// Codex (ADR 0072): ~/.codex/hooks.json, or $CODEX_HOME/hooks.json. The same nesting as Claude Code's: an event holds
// matcher groups, and a group holds handlers. Codex has no notification event, and runs a new hook only after the
// person trusts it with /hooks.
export function codexTarget(hooksPath: string): HookTarget {
  return {
    harness: "codex",
    filePath: hooksPath,
    events: [
      { name: "SessionStart" },
      { name: "UserPromptSubmit" },
      { name: "PermissionRequest" },
      { name: "PostToolUse" },
      { name: "Stop" },
      { name: "SessionEnd" },
    ],
  };
}

// Cursor, now Grok Build (ADR 0072): ~/.cursor/hooks.json, which holds "version": 1 and a flat list of handlers per
// event. Only the events Experiment 6 saw fire with nothing printed, and stop and postToolUseFailure, whose answers are
// optional. beforeSubmitPrompt is left out: its answer says whether the prompt goes ahead.
export function cursorTarget(hooksPath: string): HookTarget {
  return {
    harness: "cursor",
    filePath: hooksPath,
    format: "flat",
    events: [
      { name: "sessionStart" },
      { name: "postToolUse" },
      { name: "postToolUseFailure" },
      { name: "stop" },
      { name: "sessionEnd" },
    ],
  };
}
