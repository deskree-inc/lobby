export type HarnessId = "claude-code" | "codex" | "cursor";
export type SessionStatus = "running" | "waiting" | "idle" | "finished" | "stale";
export interface SessionRecord {
  key: string;            // `${harness}:${sessionId}`
  harness: HarnessId;
  sessionId: string;
  cwd: string;
  title?: string;
  origin: "outside" | "lobby";
  status: SessionStatus;
  waitingTool?: string;   // tool name only, never its input
  lastEventAt: number;    // ms since epoch
}
export type HookState = "not-installed" | "installed-silent" | "receiving";
export interface HarnessStatus {
  id: HarnessId; installed: boolean; version?: string;
  hooks: HookState;       // "receiving" only once a hook event has actually arrived
  lastHookEventAt?: number;
  reason?: string;
}
