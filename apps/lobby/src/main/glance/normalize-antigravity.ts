import type { GlanceEvent } from "./state";

type Kind = GlanceEvent["kind"];

// Antigravity's hook events (ADR 0085). PreInvocation comes before each call of the model, so the agent is at work.
const KIND_BY_EVENT: Record<string, Kind> = {
  SessionStart: "started",
  PreInvocation: "prompted",
  Stop: "turn-ended",
};

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

// Built field by field, so nothing else in the payload (the person's last input, the transcript path, the model) leaves
// here. Antigravity sends no later idle notice, so the surface is "desktop": a turn's end waits for the person.
export function normalizeAntigravity(payload: unknown, now: number): GlanceEvent | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const p = payload as Record<string, unknown>;
  // agy before 1.5.4 did not send the event's name; two of the three events have a field of their own.
  const name = p.hookEventName === undefined
    ? Object.hasOwn(p, "invocationNum") ? "PreInvocation" : Object.hasOwn(p, "executionNum") ? "Stop" : undefined
    : text(p.hookEventName);
  if (name === undefined || !Object.hasOwn(KIND_BY_EVENT, name)) return null;
  const sessionId = text(p.conversationId);
  const cwd = (Array.isArray(p.workspacePaths) ? text(p.workspacePaths[0]) : undefined) ?? text(p.cwd);
  if (sessionId === undefined || cwd === undefined) return null;
  // A subagent has a conversation of its own, under the one the person sees.
  const root = text(p.rootConversationId);
  if (root !== undefined && root !== sessionId) return null;
  return { harness: "antigravity", sessionId, cwd, at: now, surface: "desktop", kind: KIND_BY_EVENT[name] } as GlanceEvent;
}
