// Why a task failed, in Lobby's own words, with what the person can do about it (ADR 0066). A microapp's task that
// fails gives its page one of these sentences, never the harness's own text, which may name a path or carry what the
// task read.
export type TaskFailure = "not-installed" | "signed-out" | "limit" | "billing" | "model" | "offline" | "service" | "stopped" | "unknown";

export const TASK_FAILURE_WORDS: Record<TaskFailure, string> = {
  "not-installed": "Claude Code is not installed. Install it, then try again.",
  "signed-out": "Claude Code is not signed in. Run claude in a terminal and type /login, then try again.",
  limit: "Your Claude usage limit is reached. Try again once it resets.",
  billing: "Your Anthropic account is out of credit. Add credit, then try again.",
  model: "Claude Code does not know the model Lobby asks for. Pick another under Settings, Agents, then try again.",
  offline: "Claude Code could not reach Anthropic. Check your internet connection or proxy, then try again.",
  service: "Anthropic's service had a problem. Try again in a minute.",
  stopped: "Lobby stopped the task before it finished. Try again.",
  unknown: "Your agent stopped before it finished. Try again; if it stops again, run claude in a terminal to see why.",
};
