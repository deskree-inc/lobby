// The header of an open microapp in a shared session (stage 4 Task 102): the decisions that need no page.
import type { SharedSession } from "../../shared/types";

// The board reads the sessions only while a microapp is open inside and its window is visible.
export function readsSessions(tabs: number, visibility: string): boolean {
  return tabs > 0 && visibility === "visible";
}

// The control's words, and its dot's colour.
export function sessionStatus(state: SharedSession["state"]): { words: string; dot: "success" | "warning" } {
  return state === "reconnecting" ? { words: "Reconnecting…", dot: "warning" } : { words: "In a session", dot: "success" };
}

// The host is always participant 0.
const host = (s: SharedSession) => s.people.find((p) => p.participant === 0);

// Under the microapp's name: hosting it, or joined and hosted by whom.
export function headLine(s: SharedSession): string {
  return s.role === "host" ? "Hosting" : `Joined · hosted by ${host(s)?.name ?? ""}`;
}

// After a person's name: "You · host" for the host on the host's side, "Host" on a guest's, nothing for anyone else.
// A guest is not told which participant it is, so it has no "You".
export function trail(s: SharedSession, participant: number): string | undefined {
  if (participant !== 0) return undefined;
  return s.role === "host" ? "You · host" : "Host";
}

// Only the host removes, and never itself.
export function canRemove(s: SharedSession, participant: number): boolean {
  return s.role === "host" && participant !== 0;
}

// One letter for a person: the first character of the name, upper-cased.
export function letterOf(name: string): string {
  return (Array.from(name)[0] ?? "").toUpperCase();
}
