// MOCK DATA. The parts of settings that have no backend yet show these sample values, copied from
// docs/mockups/settings.html. A control that shows one changes only this page: nothing is saved, nothing is sent,
// and the next time settings opens they are back as written here. Replace each part with real calls when its task is
// built, and delete it from this file then.

export type StartAs = "Read-only" | "Can change files";

export interface SampleHarness { id: string; logo: string; name: string; detail: string }

export const SAMPLES = {
  // Agents: the harnesses Lobby can't connect yet (each shows only while the real list lacks it), and the parts of a
  // task's settings beyond its agent, model and effort.
  agents: {
    // Codex and Cursor are real since ADR 0075, so none is left here.
    harnesses: [] as SampleHarness[],
    startAs: "Read-only" as StartAs,
  },
};
