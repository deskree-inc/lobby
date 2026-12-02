import type { GlanceEvent } from "./state";

type Kind = GlanceEvent["kind"];

const KIND_BY_EVENT: Record<string, Kind> = {
  SessionStart: "started",
  UserPromptSubmit: "prompted",
  PermissionRequest: "permission-asked",
  PostToolUse: "permission-settled",
  PostToolUseFailure: "permission-settled",
  PermissionDenied: "permission-settled",
  Stop: "turn-ended",
  StopFailure: "turn-ended",
  SessionEnd: "ended",
};

const KIND_BY_NOTIFICATION: Record<string, Kind> = {
  permission_prompt: "permission-asked",
  idle_prompt: "idle",
};

// The one table from a Claude Code hook event name to a glance event kind.
export function kindFor(eventName: string, notificationType?: string): Kind | null {
  if (eventName === "Notification") {
    return notificationType !== undefined && Object.hasOwn(KIND_BY_NOTIFICATION, notificationType)
      ? KIND_BY_NOTIFICATION[notificationType]
      : null;
  }
  return Object.hasOwn(KIND_BY_EVENT, eventName) ? KIND_BY_EVENT[eventName] : null;
}

// Builds the event field by field, so nothing else in the payload (prompt text, tool input, messages, paths
// other than cwd) can leave here.
export function normalizeClaude(payload: unknown, now: number): GlanceEvent | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.hook_event_name !== "string") return null;
  const notificationType = typeof p.notification_type === "string" ? p.notification_type : undefined;
  const kind = kindFor(p.hook_event_name, notificationType);
  if (kind === null || typeof p.session_id !== "string" || typeof p.cwd !== "string") return null;

  // Only the desktop app sends session_title, whatever its value.
  const surface = Object.hasOwn(p, "session_title") ? "desktop" : "terminal";
  const e = { harness: "claude-code", sessionId: p.session_id, cwd: p.cwd, at: now, surface, kind } as GlanceEvent;
  if (typeof p.session_title === "string") e.title = p.session_title;
  if (e.kind === "permission-asked" && typeof p.tool_name === "string") e.toolName = p.tool_name;
  return e;
}
