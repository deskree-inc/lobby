import type { GlanceEvent } from "./state";

type Kind = GlanceEvent["kind"];

// Cursor, now Grok Build (ADR 0074). Its Agents Window sends camelCase event names and snake_case fields, as
// Experiment 6 captured: session_id (the same value as conversation_id), and workspace_roots in place of a cwd on most
// events. Grok Build's terminal app also reads ~/.cursor/hooks.json; its own documentation gives hookEventName,
// sessionId, cwd and workspaceRoot, so those are read too.
const KIND_BY_EVENT: Record<string, Kind> = {
  sessionstart: "started",
  beforesubmitprompt: "prompted",
  userpromptsubmit: "prompted",
  // A tool that finished means the agent is at work: a session that started idle shows as running.
  posttooluse: "prompted",
  posttoolusefailure: "prompted",
  stop: "turn-ended",
  sessionend: "ended",
};

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

// Built field by field, so nothing else in the payload (the email address Cursor sends, the prompt, tool input or
// output, the transcript path, the model) leaves here.
export function normalizeCursor(payload: unknown, now: number): GlanceEvent | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const p = payload as Record<string, unknown>;
  const name = text(p.hook_event_name) ?? text(p.hookEventName);
  if (name === undefined) return null;
  const key = name.toLowerCase();
  if (!Object.hasOwn(KIND_BY_EVENT, key)) return null;
  const sessionId = text(p.session_id) ?? text(p.conversation_id) ?? text(p.sessionId);
  const roots = Array.isArray(p.workspace_roots) ? p.workspace_roots : [];
  // The workspace first, so a session's folder stays the same whichever event comes; a tool's cwd only as a last resort.
  const cwd = text(roots[0]) ?? text(p.workspaceRoot) ?? text(p.cwd);
  if (sessionId === undefined || cwd === undefined) return null;
  // A turn's end waits for the person, as Claude Code's desktop app does: Cursor sends no later idle notice.
  return { harness: "cursor", sessionId, cwd, at: now, surface: "desktop", kind: KIND_BY_EVENT[key] } as GlanceEvent;
}
