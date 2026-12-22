import { mkdir } from "node:fs/promises";
import { CLAUDE_EFFORTS, type TaskAgentChoices } from "../../shared/task-agents";
import { taskFailureWords } from "../../shared/task-failure";
import type { HarnessId } from "../../shared/types";
import type { TaskChoice } from "../config";
import type { AcpAgentSpec } from "../connectors/acp-agents";

const CLAUDE_MODELS = [{ value: "sonnet", name: "Sonnet" }, { value: "opus", name: "Opus" }, { value: "haiku", name: "Haiku" }];
const EFFORT_NAMES: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const CANNOT = "This agent can't run Lobby's tasks yet.";
const KEEP_MS = 5 * 60_000;

// The model and effort menus of each agent Lobby's tasks can run on (ADR 0083): Claude Code's are Lobby's own list;
// another agent is asked through its protocol mode, and its answer kept a few minutes, so opening the menu again does
// not start the agent again. A failed ask is not kept.
export function taskChoices(deps: {
  saved(id: HarnessId): TaskChoice;
  claudeInstalled?(): Promise<boolean>;                   // absent: not looked at
  specs: Partial<Record<HarnessId, AcpAgentSpec>>;
  probeDir: string;
  probe(spec: AcpAgentSpec, cwd: string, model?: string): Promise<TaskAgentChoices>;
  now(): number;
}): (id: HarnessId) => Promise<TaskAgentChoices> {
  const kept = new Map<string, { at: number; value: TaskAgentChoices }>();
  return async (id) => {
    const saved = deps.saved(id);
    if (id === "claude-code") {
      const lacks = await deps.claudeInstalled?.() === false ? { error: taskFailureWords("not-installed"), missing: "not-installed" as const } : {};
      return { ...saved, ...lacks, models: CLAUDE_MODELS, efforts: CLAUDE_EFFORTS.map((value) => ({ value, name: EFFORT_NAMES[value]! })) };
    }
    const spec = deps.specs[id];
    if (!spec) return { models: [], efforts: [], error: CANNOT };
    const key = `${id}\n${saved.model ?? ""}`;
    const hit = kept.get(key);
    if (hit && deps.now() - hit.at < KEEP_MS) return { ...hit.value, ...saved };
    await mkdir(deps.probeDir, { recursive: true, mode: 0o700 });
    const value = await deps.probe(spec, deps.probeDir, saved.model);
    if (value.error === undefined) kept.set(key, { at: deps.now(), value });
    return { ...value, ...saved };
  };
}
