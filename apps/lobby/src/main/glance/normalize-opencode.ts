import type { GlanceEvent } from "./state";

type Kind = GlanceEvent["kind"];

// What Lobby's OpenCode plugin sends (ADR 0075): the plugin has already cut each event down to its name, session_id,
// cwd and, for a permission, tool_name. Names from OpenCode 2 and OpenCode 1 both arrive, as captured from 2.6.3 and
// 1.19.6.
const KIND_BY_EVENT: Record<string, Kind> = {
  "session.created": "started",
  "session.inbox.enqueued": "prompted",
  "session.execution.started": "prompted",
  "session.status.busy": "prompted",
  "permission.asked": "permission-asked",
  "permission.updated": "permission-asked",
  "permission.replied": "permission-settled",
  "session.execution.succeeded": "turn-ended",
  "session.execution.failed": "turn-ended",
  "session.execution.interrupted": "turn-ended",
  "session.idle": "turn-ended",
  "session.error": "turn-ended",
  "session.deleted": "ended",
  "session.archived": "ended",
};

// Built field by field all the same, so a plugin of another version that sent more still leaves nothing else here.
export function normalizeOpencode(payload: unknown, now: number): GlanceEvent | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.hook_event_name !== "string" || !Object.hasOwn(KIND_BY_EVENT, p.hook_event_name)) return null;
  if (typeof p.session_id !== "string" || p.session_id === "" || typeof p.cwd !== "string" || p.cwd === "") return null;
  const e = { harness: "opencode", sessionId: p.session_id, cwd: p.cwd, at: now, surface: "terminal", kind: KIND_BY_EVENT[p.hook_event_name] } as GlanceEvent;
  if (e.kind === "permission-asked" && typeof p.tool_name === "string") e.toolName = p.tool_name;
  return e;
}
