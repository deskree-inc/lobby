// A microapp's own Join (ADR 0062): on the person's click or key press, a microapp asks Lobby to show its join box, a
// dialog of Lobby's own where the person pastes an invitation and gives their name. The text never reaches the page:
// the box is Lobby's window, and this module reads, checks and joins it in the main process. The page only learns
// whether it joined. The invitation must be for the microapp that asked. A refusal is shown in the box, with what the
// person typed kept, until they join or cancel. When the host's copy differs from the person's, the box closes and the
// invitation goes to Lobby's join page, whose normal review comes first (links.ts's pending invitation). No Electron
// here: index.ts hands in the dialog and the services.
import type { JoinStep } from "./transfer";
import { readInvitation, type Invitation } from "./invitation";

// What the box shows: the title, what the person typed and why the last try was refused. It shows no address notice
// (ADR 0064).
export interface JoinBoxDetails { kind: "join"; title: string; text: string; name: string; error: string }
export type JoinBoxAnswer = { text: string; name: string } | "cancel";

export interface JoinBoxDeps {
  name(id: string): string | undefined;                        // the microapp's name, as installed; undefined once gone or being removed
  ask(details: JoinBoxDetails): Promise<JoinBoxAnswer>;        // Lobby's own dialog
  savedName(): string;                                         // the name the person joins with, from settings (never changed here)
  prepare(invitation: Invitation): Promise<JoinStep>;
  discard(token: string): Promise<void>;                       // a staged review nobody will look at
  join(invitation: Invitation, name: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  review(text: string): void;                                  // hands the invitation to Lobby's join page
  allowLoopback: boolean;
}

// Fixed words: none holds the invitation or anything the person typed.
export const CANCELLED = "The person did not join.";
export const TO_REVIEW = "Lobby opened its join page to review the host's version of this microapp first.";
export const OTHER_MICROAPP = "That invitation is for another microapp.";
const EMPTY = "Paste the invitation someone sent you.";
const FAILED = "Lobby could not do that. Try again.";
const NOT_INSTALLED = "That microapp is not installed.";

export async function joinFromPage(id: string, deps: JoinBoxDeps): Promise<{ ok: true } | { ok: false; reason: string }> {
  const microapp = deps.name(id);
  if (microapp === undefined) return { ok: false, reason: NOT_INSTALLED };
  let text = "";
  let name = deps.savedName();
  let error = "";
  for (;;) {
    const answer = await deps.ask({ kind: "join", title: `Join a session of ${microapp}`, text, name, error });
    if (answer === "cancel") return { ok: false, reason: CANCELLED };
    // Removed while the box was up: join nothing, and never hand its invitation to the join page to be added again.
    if (deps.name(id) === undefined) return { ok: false, reason: NOT_INSTALLED };
    text = answer.text;
    name = answer.name.trim();
    if (text.trim() === "") {
      error = EMPTY;
      continue;
    }
    const read = readInvitation(text, { allowLoopback: deps.allowLoopback });
    if (!read.ok) {
      error = read.reason;
      continue;
    }
    if (read.invitation.microapp.id !== id) {
      error = OTHER_MICROAPP;
      continue;
    }
    let step: JoinStep;
    try {
      step = await deps.prepare(read.invitation);
    } catch {
      error = FAILED;
      continue;
    }
    if (step.step === "refused") {
      error = step.reason;
      continue;
    }
    if (step.step === "review") {
      await deps.discard(step.staged.token).catch(() => undefined);
      deps.review(text);
      return { ok: false, reason: TO_REVIEW };
    }
    let joined: { ok: true } | { ok: false; reason: string };
    try {
      joined = await deps.join(read.invitation, name);
    } catch {
      joined = { ok: false, reason: FAILED };
    }
    if (!joined.ok) {
      error = joined.reason;
      continue;
    }
    return { ok: true };
  }
}
