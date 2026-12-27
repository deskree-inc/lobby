// An app being made in Community (ADR 0104): what main tells the board about each, and the words both use. An agent's own
// words are in here (a file's name, what it assumed, what the read-through found): each was cut and cleaned by main, and
// the page sets them as text.
import type { HarnessId } from "./types";
import type { Ask } from "./community-page";

export type MakingStep = "writing" | "checking" | "trying" | "reading" | "fixing" | "changing";
export type MakingState = "working" | "ready" | "stopped" | "failed";

// Who found it: Lobby's own check, the app opened unseen, or the agent that read it through.
// "files": some of the answer's files had a name or a size Lobby doesn't take.
export interface Problem { by: "check" | "trial" | "reader" | "files"; text: string }

export interface Making {
  id: string;                  // a plain number, this app's among those being made
  state: MakingState;
  step?: MakingStep;           // while working
  again?: true;                // something was found and given back: what follows looks at the app a second time
  agent: HarnessId;            // the one it was last given to
  request?: string;            // the person's words, while Lobby runs: never written to disk
  change?: true;               // working on an app that has been ready before
  asked?: string;              // the words of the change under way
  unsent?: string;             // the change that didn't happen, to ask again: memory only, as request is
  since?: number;              // when the work under way began
  writing?: string;            // the file being written now
  files: string[];             // the files there are
  reason?: string;             // why it failed, in Lobby's words
  name?: string;               // from its lobby.json, once there is a valid one
  description?: string;
  version?: string;
  icon?: string;               // where its icon is served, when it has one
  tried: boolean;              // it was opened unseen as it is now
  picture?: string;            // where the picture taken of it then is served
  asks: Ask[];                 // what it asks for, in the review's own words
  assumed: string[];           // what the agent decided where the request didn't say
  read: "no" | "clean" | "found" | "unclear" | "failed";   // the last read-through: not done, nothing found, something, no clear answer, or it didn't finish
  readBy?: HarnessId;          // who did it
  open: Problem[];             // found and still there
  fixed: Problem[];            // found, and no longer found after a change
}

export type MakeAnswer = { ok: true; id: string } | { ok: false; reason: string };

// The agent a request would go to, and whether its program is there; `any` when some agent is, though not that one.
export interface MakeWith { agent: HarnessId; ready: boolean; any: boolean }
export interface MakingNow { list: Making[]; with: MakeWith }

// The agents' names, as Community and its messages say them. Cursor is now Grok Build (ADR 0075).
export const AGENT_NAMES: Record<HarnessId, string> = {
  "claude-code": "Claude Code", codex: "Codex", cursor: "Grok Build", opencode: "OpenCode", antigravity: "Antigravity",
};

// What an agent's own settings leave open to a task that only reads (ADR 0104), said where the agent is named. Settings
// says it in full.
export const AGENT_LIMITS: Partial<Record<HarnessId, string>> = {
  codex: "It can read any folder on this computer, but change nothing.",
  cursor: "It can read any folder on this computer, and a command you always allow in Grok Build runs without asking.",
  antigravity: "It reads only the app’s own folder, unless one of your Antigravity hooks or a read you always allow says otherwise.",
};

export const MAX_CHANGE = 1000;
