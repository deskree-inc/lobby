// Every agent Lobby knows. Antigravity has no hooks Lobby reads, so it only takes Lobby's tools (ADR 0084) and never
// has sessions. This file holds only types, because the microapp library's lobby.d.ts is generated from it; the list
// itself, in Settings' order, is HARNESS_IDS in harness-ids.ts.
export type HarnessId = "claude-code" | "codex" | "cursor" | "opencode" | "antigravity";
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

// Shared sessions as Lobby's own pages see them (stage 4 Task 93). Never the access key, the session's key or id, the
// relay's full address or an invitation's text.
// ownRelay: a relay the person saved is in effect, which an access key needs (Task 106).
export interface SharedSessionSettings {
  relay: string | undefined; ownRelay: boolean; accessKeySet: boolean; relayOnly: boolean; discovery: string | undefined; name: string;
}
export type InvitationRead =
  | {
    ok: true;
    microapp: {
      id: string;
      /** Other people's words: the name the host's copy gives, to show as plain text only. */
      name: string;
    };
    relayHost: string;    // the relay address's host, with its port when it has one
    have: boolean;        // installed, with the folder digest the invitation names
  }
  | { ok: false; reason: string };
export interface SharedPerson {
  participant: number;
  /** Other people's words: text they typed, to show as plain text only. */
  name: string;
}
export interface SharedSession { role: "host" | "guest"; state: "live" | "reconnecting"; people: SharedPerson[] }
export interface SharedSessionEntry extends SharedSession { microapp: string; path: "direct" | "relay" }
