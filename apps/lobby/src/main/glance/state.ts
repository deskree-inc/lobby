import type { HarnessId, SessionRecord, SessionStatus } from "../../shared/types";

// One harness hook event, already normalised (plan Task 9 maps the payloads).
export type GlanceEvent = {
  harness: HarnessId; sessionId: string; cwd: string;
  title?: string; at: number;
  surface?: "desktop" | "terminal"; // Claude Code only (Task 9); absent counts as "terminal"
} & (
  | { kind: "started" } | { kind: "prompted" }
  | { kind: "permission-asked"; toolName?: string }
  | { kind: "permission-settled" } | { kind: "idle" }
  | { kind: "turn-ended" } | { kind: "ended" }
);
export type GlanceState = ReadonlyMap<string, SessionRecord>;

const STALE_AFTER_MS = 30 * 60_000;

// Every function here is pure: records are replaced, never changed, and time comes only from the arguments.
export function reduce(state: GlanceState, e: GlanceEvent, origin: "outside" | "lobby" = "outside"): GlanceState {
  const key = `${e.harness}:${e.sessionId}`;
  const next = new Map(state);
  if (e.kind === "ended") {
    next.delete(key);
    return next;
  }

  // An unknown session starts as running, then the event applies to it.
  const prev: SessionRecord = state.get(key) ?? {
    key, harness: e.harness, sessionId: e.sessionId, cwd: e.cwd, origin, status: "running", lastEventAt: e.at,
  };
  // A rejected prompt sends no event, so only permission-asked keeps waitingTool.
  const { waitingTool, ...rest } = prev;
  const record: SessionRecord = { ...rest, cwd: e.cwd, status: statusAfter(prev.status, e), lastEventAt: e.at };
  if (e.title !== undefined) record.title = e.title;
  if (e.kind === "permission-asked") {
    // Claude Code's later permission_prompt notification carries no tool name; keep the one already shown.
    const tool = e.toolName ?? (prev.status === "waiting" ? waitingTool : undefined);
    if (tool !== undefined) record.waitingTool = tool;
  }
  next.set(key, record);
  return next;
}

function statusAfter(status: SessionStatus, e: Exclude<GlanceEvent, { kind: "ended" }>): SessionStatus {
  switch (e.kind) {
    case "started":
    case "idle":
      return "idle";
    case "prompted":
      return "running";
    case "permission-asked":
      return "waiting";
    case "permission-settled":
      return status === "waiting" || status === "stale" ? "running" : status;
    case "turn-ended":
      // The desktop app never sends the idle notification, so its turn end already waits for the person.
      return e.surface === "desktop" ? "idle" : "finished";
  }
}

export function sweep(state: GlanceState, now: number, staleAfterMs: number = STALE_AFTER_MS): GlanceState {
  const next = new Map(state);
  for (const [key, r] of state) {
    if (r.status === "running" && now - r.lastEventAt > staleAfterMs) next.set(key, { ...r, status: "stale" });
  }
  return next;
}

export function needsYou(r: SessionRecord): boolean {
  return r.status === "waiting" || r.status === "idle" || r.status === "finished";
}

// A microapp's agent task runs in its work folder: microapp-data/<id>/work, in this Lobby's folder or another's.
const MICROAPP_WORK = /[\\/]microapp-data[\\/][^\\/]+[\\/]work(?:[\\/]|$)/;

// Whether a session rings, badges and counts in the menu bar. A microapp shows its own task's answer, so one that ended
// is not waiting on the person; one stopped at a permission is, whoever started it.
export function callsPerson(r: SessionRecord): boolean {
  return needsYou(r) && (r.status === "waiting" || !MICROAPP_WORK.test(r.cwd));
}
