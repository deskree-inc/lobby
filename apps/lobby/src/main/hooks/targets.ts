// Where each harness keeps its hooks, and the events Lobby listens to there.
import type { HarnessId } from "../../shared/types";

export interface HookTarget {
  harness: HarnessId;
  filePath: string;                               // the harness's own file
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
