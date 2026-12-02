import { isAbsolute, relative } from "node:path";
import type { HarnessId } from "../../shared/types";

export interface SessionRequest {
  cwd: string;                 // absolute; the one folder the session's tasks may work in
  mode: "read-only" | "acting";
  title?: string;              // the glance row's title, from Lobby
  extraFolders?: { path: string; write: boolean }[]; // real paths given with --add-dir; only the Claude Code connector uses it
  lobbyTools?: { url: string };  // the task's own scope on the Lobby connector's server; a secret, never on a command line
}
export type TaskEvent =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; status: "started" | "completed" | "failed" }
  | { type: "done"; outcome: "completed" | "cancelled" | "failed"; error?: string };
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
  return (JSON.stringify(input) ?? "").slice(0, SUMMARY_LIMIT);
}

// The text with an address, and then the token at its end, replaced by a placeholder wherever they appear. Run before
// any cut, so a cut can never leave part of a token behind.
export function hideAddress(text: string, url: string | undefined, placeholder: string): string {
  if (url === undefined) return text;
  const token = url.slice(url.lastIndexOf("/") + 1);
  const hidden = text.split(url).join(placeholder);
  return token === "" ? hidden : hidden.split(token).join(placeholder);
}

const MIN_FRAGMENT = 8;

// The tail of a stream whose start was cut off while it was collected, without what is left of the line the cut fell
// in, so no fragment of an address that line held is left for hideAddress to miss. With no line break, a leading
// piece of 8 or more characters that ends one of the addresses, its token included, is taken off instead.
export function dropCutStart(text: string, urls: (string | undefined)[]): string {
  const at = text.indexOf("\n");
  if (at >= 0) return text.slice(at + 1);
  for (const url of urls) {
    if (url === undefined) continue;
    for (let n = url.length; n >= MIN_FRAGMENT; n--) {
      if (text.startsWith(url.slice(-n))) {
        text = text.slice(n);
        break;
      }
    }
  }
  return text;
}
