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

// Shared sessions as Lobby's own pages see them (stage 4 Task 93). Never the access key, the session's key or id, the
// relay's full address or an invitation's text.
export interface SharedSessionSettings { relay: string | undefined; accessKeySet: boolean; relayOnly: boolean; discovery: string | undefined; name: string }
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
// The invitation a lobby: link brought, as readInvitation gives it, with a token Lobby made for that one link and that says
// nothing of it (Task 101): joinPending joins the pending invitation only while it is still the one this token names.
export type PendingInvitationRead = (Extract<InvitationRead, { ok: true }> & { token: string }) | Extract<InvitationRead, { ok: false }>;
export interface SharedPerson {
  participant: number;
  /** Other people's words: text they typed, to show as plain text only. */
  name: string;
}
export interface SharedSession { role: "host" | "guest"; state: "live" | "reconnecting"; people: SharedPerson[] }
export interface SharedSessionEntry extends SharedSession { microapp: string; path: "direct" | "relay" }
