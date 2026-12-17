import { kindFor } from "./normalize-claude";
import type { GlanceEvent } from "./state";

// Codex's hook events carry Claude Code's names and its session_id and cwd (ADR 0074), so the one table in
// normalize-claude.ts maps them. Codex sends no notification event and no session title. Built field by field, so
// nothing else in the payload (the prompt, tool input or response, the last message, the transcript path) leaves here.
export function normalizeCodex(payload: unknown, now: number): GlanceEvent | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.hook_event_name !== "string" || p.hook_event_name === "Notification") return null;
  const kind = kindFor(p.hook_event_name);
  if (kind === null || typeof p.session_id !== "string" || typeof p.cwd !== "string") return null;
  if (p.session_id === "" || p.cwd === "") return null;
  const e = { harness: "codex", sessionId: p.session_id, cwd: p.cwd, at: now, surface: "terminal", kind } as GlanceEvent;
  if (e.kind === "permission-asked" && typeof p.tool_name === "string") e.toolName = p.tool_name;
  return e;
}
