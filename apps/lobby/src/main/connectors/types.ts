import { isAbsolute, relative } from "node:path";
import type { TaskFailure } from "../../shared/task-failure";
import type { HarnessId } from "../../shared/types";

export interface SessionRequest {
  cwd: string;                 // absolute; the one folder the session's tasks may work in
  mode: "read-only" | "acting";
  title?: string;              // the session record's title, from Lobby
  extraFolders?: { path: string; write: boolean }[]; // real paths the task may also reach
  lobbyTools?: { url: string };  // the task's own scope on the Lobby connector's server; a secret, never on a command line
}
// done.failure: why a failed task failed, in a word Lobby has its own sentence for (ADR 0066); error is the harness's
// own text and stays in the main process. text.message: which of the turn's messages the text is part of, numbered
// from 0 in the order they began. Every piece of one message carries the same number, and a later message a higher
// one. Absent: the harness did not say.
export type TaskEvent =
  | { type: "text"; text: string; message?: number }
  | { type: "tool"; id: string; name: string; status: "started" | "completed" | "failed" }
  | { type: "done"; outcome: "completed" | "cancelled" | "failed"; error?: string; failure?: TaskFailure };
export interface PermissionAsk { id: string; taskId: string; toolName: string; summary: string; startedBy?: string } // a microapp's name; absent: the person
export interface TaskHandlers {
  onEvent(e: TaskEvent): void;
  onPermission(ask: PermissionAsk): Promise<{ allow: boolean }>;
}
export interface TaskHandle { id: string; cancel(): Promise<void>; done: Promise<void> } // one task = one turn
export class SessionClosedError extends Error {}
export class SessionBusyError extends Error {}
export interface ConnectorSession {
  readonly id: string;          // Lobby's own id for the session
  readonly sessionId?: string;  // the harness's session id, once known
  prompt(text: string, handlers: TaskHandlers): TaskHandle;
  close(): Promise<void>;
}
export interface HarnessConnector {
  readonly id: HarnessId;
  available(): Promise<{ installed: boolean; version?: string; reason?: string }>;
  openSession(req: SessionRequest): ConnectorSession;
}

const SUMMARY_LIMIT = 500;

// What the person needs in order to decide on an ask. It is shown in the prompt, never stored or logged.
export function summarizeToolInput(toolName: string, input: unknown, cwd?: string): string {
  const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  if ((toolName === "Write" || toolName === "Edit") && typeof fields.file_path === "string") {
    if (cwd === undefined) return fields.file_path;
    const rel = relative(cwd, fields.file_path);
    return rel.startsWith("..") || isAbsolute(rel) ? fields.file_path : rel;
  }
  if (toolName === "Bash" && typeof fields.command === "string") return fields.command;
  // A list, such as the files of one edit, is shown whole: nothing the person allows is left out.
  if (Array.isArray(input) && input.every((line) => typeof line === "string")) return input.join("\n");
  return (JSON.stringify(input) ?? "").slice(0, SUMMARY_LIMIT);
}

const MIN_PIECE = 8;
const HEX_RUN = /[0-9a-f]+/gi;

// Every piece of the token of MIN_PIECE characters.
const piecesOf = (token: string) => Array.from({ length: Math.max(0, token.length - MIN_PIECE + 1) }, (_, i) => token.slice(i, i + MIN_PIECE));

// The text with an address, and then the token at its end, replaced by a placeholder wherever they appear, and so is
// every run of hex characters that holds a piece of 8 or more of the token, such as a half of a token that a line
// break or a space in the program's own output split. Run before any cut, so a cut can never leave part of a token
// behind. A piece of fewer than 8 characters that the program itself split off is left.
export function hideAddress(text: string, url: string | undefined, placeholder: string): string {
  if (url === undefined) return text;
  const token = url.slice(url.lastIndexOf("/") + 1).toLowerCase();
  const hidden = text.split(url).join(placeholder);
  if (token === "") return hidden;
  const pieces = piecesOf(token);
  return hidden.split(token).join(placeholder)
    .replace(HEX_RUN, (run) => (pieces.some((piece) => run.toLowerCase().includes(piece)) ? placeholder : run));
}

// The tail of a stream whose start was cut off while it was collected, without what is left of the line the cut fell
// in. With no line break, a leading run of fewer than 8 hex characters that is part of one of the addresses' tokens
// is taken off; a longer one is hideAddress's.
export function dropCutStart(text: string, urls: (string | undefined)[]): string {
  const at = text.indexOf("\n");
  if (at >= 0) return text.slice(at + 1);
  const lead = /^[0-9a-f]{1,7}(?![0-9a-f])/i.exec(text)?.[0];
  if (lead === undefined) return text;
  const tokens = urls.flatMap((url) => (url === undefined ? [] : [url.slice(url.lastIndexOf("/") + 1).toLowerCase()]));
  return tokens.some((token) => token.includes(lead.toLowerCase())) ? text.slice(lead.length) : text;
}
