import type { HarnessId } from "./types";

// Why a task failed, in Lobby's own words, with what the person can do about it (ADR 0066). A microapp's task that
// fails gives its page one of these sentences, never the harness's own text, which may name a path or carry what the
// task read.
export type TaskFailure = "not-installed" | "signed-out" | "login-unused" | "limit" | "billing" | "model" | "offline" | "service" | "stopped" | "setting" | "unknown";

export const TASK_FAILURE_WORDS: Record<TaskFailure, string> = {
  "not-installed": "Claude Code is not installed. Install it, then try again.",
  "signed-out": "Claude Code is not signed in. Run claude in a terminal and type /login, then try again.",
  "login-unused": "Claude Code is signed in, but it does not use that sign-in for tasks Lobby starts. Check for a Lobby update, or pick another agent under Settings, Agents, then try again.",
  limit: "Your Claude usage limit is reached. Try again once it resets.",
  billing: "Your Anthropic account is out of credit. Add credit, then try again.",
  model: "Claude Code cannot use the model Lobby asks for. Pick another under Settings, Agents, then try again.",
  offline: "Claude Code could not reach Anthropic. Check your internet connection or proxy, then try again.",
  service: "Anthropic's service had a problem. Try again in a minute.",
  stopped: "Lobby stopped the task before it finished. Try again.",
  setting: "Claude Code's settings keep Lobby from running a task on it safely.",
  unknown: "Your agent stopped before it finished. Try again; if it stops again, run claude in a terminal to see why.",
};

// The web address each agent's words name, without its https://. Settings shows it as a link, which opens this address
// and no other: the page sends the agent's id, never an address.
export const AGENT_PAGES: Partial<Record<HarnessId, string>> = { antigravity: "antigravity.google/docs/cli/install" };

// What another agent needs before Lobby can run a task on it (ADR 0086), as Settings and a failed task both say it.
interface AgentWords { name: string; install: string; signIn: string; program: string; setting?: string }
const AGENTS: Record<Exclude<HarnessId, "claude-code">, AgentWords> = {
  codex: {
    name: "Codex", program: "codex",
    install: "Lobby could not find Codex's program. Install the ChatGPT app, which includes it, or run npm install -g @openai/codex in a terminal.",
    signIn: "Codex is not signed in. Sign in to Codex in the ChatGPT app, or run codex login in a terminal.",
    setting: "Codex has saved rules that let some commands run without asking, even in a read-only task, so Lobby doesn't run tasks on it. Remove the allow rules from the .rules files in ~/.codex/rules, and in .codex/rules of the task's project if it has any.",
  },
  cursor: {
    name: "Grok Build", program: "agent",
    install: "Lobby could not find Grok Build's command-line program, agent. The desktop app alone can't run Lobby's tasks: install the command-line agent too.",
    signIn: "Grok Build is not signed in. Run agent login in a terminal.",
  },
  opencode: {
    name: "OpenCode", program: "opencode",
    install: "Lobby could not find OpenCode's program, opencode. Install it with npm install -g opencode-ai in a terminal.",
    signIn: "OpenCode is not signed in. Run opencode auth login in a terminal.",
  },
  antigravity: {
    name: "Antigravity", program: "agy",
    install: `Lobby could not find Antigravity's command-line program, agy, which the desktop app doesn't include. Install it from ${AGENT_PAGES.antigravity}, then run agy login in a terminal.`,
    signIn: "Antigravity's command-line program is not signed in. Run agy login in a terminal.",
    setting: "Antigravity is set to run some commands or edits without asking, so Lobby doesn't run tasks on it. Set toolPermission to request-review in ~/.gemini/antigravity-cli/settings.json, remove the allow lists there, in ~/.gemini/config/config.json and in ~/.gemini/config/projects, and take .agents/hooks.json out of the task's project if it has one.",
  },
};

export function taskFailureWords(failure: TaskFailure, id: HarnessId = "claude-code"): string {
  if (id === "claude-code") return TASK_FAILURE_WORDS[failure];
  const a = AGENTS[id];
  switch (failure) {
    case "not-installed": return a.install;
    case "signed-out":
    case "login-unused": return a.signIn; // only Claude Code's connector tells the two apart (ADR 0102)
    case "limit": return `Your ${a.name} usage limit is reached. Try again once it resets.`;
    case "billing": return `Your ${a.name} account is out of credit. Add credit, then try again.`;
    case "model": return `${a.name} no longer offers the model or effort Lobby asks for. Choose again under Settings, Agents.`;
    case "offline": return `${a.name} could not reach its service. Check your internet connection or proxy, then try again.`;
    case "service": return `${a.name}'s service had a problem. Try again in a minute.`;
    case "stopped": return TASK_FAILURE_WORDS.stopped;
    case "setting": return a.setting ?? `${a.name}'s settings keep Lobby from running a task on it safely.`;
    case "unknown": return `${a.name} stopped before it finished. Try again; if it stops again, run ${a.program} in a terminal to see why.`;
  }
}
