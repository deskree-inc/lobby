// MOCK DATA. The parts of settings that have no backend yet show these sample values, copied from
// docs/mockups/settings.html. A control that shows one changes only this page: nothing is saved, nothing is sent,
// and the next time settings opens they are back as written here. Replace each part with real calls when its task is
// built, and delete it from this file then.

export type Effort = "Low" | "Medium" | "High";
export type StartAs = "Read-only" | "Can change files";

export interface SampleHarness { id: string; logo: string; name: string; detail: string }
export interface SampleOperator { key: string; name: string; detail?: string; on: boolean }

export const SAMPLES = {
  // Agents: the harnesses Lobby can't connect yet (each shows only while the real list lacks it), who can operate
  // Lobby, and the parts of a task's settings beyond its model.
  agents: {
    harnesses: [
      // Neither can be connected yet, so neither claims to be (the product owner, 2026-12-16: testers read Codex's sample
      // "Connected" as real, and Cursor's Connect… did nothing): each says so, and its button is off.
      { id: "codex", logo: "CX", name: "Codex", detail: "Coming soon" },
      { id: "cursor", logo: "CU", name: "Cursor", detail: "Coming soon" },
    ] as SampleHarness[],
    operators: [
      { key: "claude-code", name: "Claude Code", on: true },
      { key: "codex", name: "Codex", on: false },
    ] as SampleOperator[],
    taskAgents: ["Claude Code", "Codex"],
    taskAgent: "Claude Code",
    // The models each agent offers. Claude Code's are saved for real (as sonnet, opus, haiku); the others are not.
    models: { "Claude Code": ["Sonnet", "Opus", "Haiku"], Codex: ["GPT-5 Codex", "GPT-5 Codex Mini"] } as Record<string, string[]>,
    efforts: ["Low", "Medium", "High"] as Effort[],
    effort: "Medium" as Effort,
    startAs: "Read-only" as StartAs,
  },
};
