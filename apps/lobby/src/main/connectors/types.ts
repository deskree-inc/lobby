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
