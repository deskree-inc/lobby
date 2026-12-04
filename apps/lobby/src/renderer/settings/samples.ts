// MOCK DATA. The parts of settings that have no backend yet show these sample values, copied from
// docs/mockups/settings.html. A control that shows one changes only this page: nothing is saved, nothing is sent,
// and the next time settings opens they are back as written here. Replace each part with real calls when its task is
// built, and delete it from this file then.

export type Theme = "System" | "Light" | "Dark";
export type Effort = "Low" | "Medium" | "High";
export type StartAs = "Read-only" | "Can change files";

export interface SampleHarness {
  id: string; logo: string; name: string; maker?: string; status: string; cls: "" | "on" | "wait"; detail: string;
  action: "Connect…" | "Disconnect"; disabled?: boolean;
}
export interface SampleOperator { key: string; name: string; detail?: string; on: boolean }
export interface SampleShared { name: string; role: "Hosting" | "Joined"; detail: string; people: string[]; action: "End" | "Leave" }
export interface SampleRelease { version: string; onThisMac: boolean; detail: string }

export const SAMPLES = {
  // General: no setting here is stored yet.
  general: {
    openAtLogin: true,
    menuBar: true,
    sound: true,
    dockBadge: true,
    theme: "Dark" as Theme,
  },
  // Agents: the harnesses Lobby can't connect yet (each shows only while the real list lacks it), who can operate
  // Lobby, and the parts of a task's settings beyond its model.
  agents: {
    harnesses: [
      { id: "codex", logo: "CX", name: "Codex", maker: "OpenAI", status: "Connected", cls: "wait", detail: "Waiting for its first session.", action: "Disconnect" },
      { id: "cursor", logo: "CU", name: "Cursor", status: "Not connected", cls: "", detail: "Shows running and finished only. Cursor doesn't say when it waits for you.", action: "Connect…" },
      { id: "gemini", logo: "GE", name: "Gemini CLI", status: "Not installed", cls: "", detail: "Install it on this Mac, then connect it here.", action: "Connect…", disabled: true },
    ] as SampleHarness[],
    operators: [
      { key: "claude-code", name: "Claude Code", detail: "It can open microapps, arrange Home and see who needs you.", on: true },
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
  // Shared sessions: Lobby's own relay settings (sessions.json in the stage 4 plan), and two sessions open now.
  shared: {
    name: "Alex",
    relay: "main" as "main" | "own",
    ownAddress: "wss://relay.example.com",
    reachable: { checked: "Checked just now · 42 ms." },
    stayOnRelay: false,
    discovery: "stun:stun.l.google.com:19302",
    openLinks: true,
    open: [
      { name: "Proof game", role: "Hosting", detail: "Direct · 38 ms", people: ["A", "B", "C"], action: "End" },
      { name: "Sketch", role: "Joined", detail: "Relay · 96 ms · hosted by Dana", people: ["D", "A"], action: "Leave" },
    ] as SampleShared[],
  },
  // Privacy: where Lobby keeps its files. The opened-days count on this section is real.
  privacy: {
    folder: "~/Library/Application Support/Lobby",
  },
  // Updates: Lobby has no updater yet.
  updates: {
    version: "0.4.0",
    checked: "Checked today at 9:12.",
    automatic: true,
    releases: [
      { version: "0.4.0", onThisMac: true, detail: "1 December. Settings, with a page for every microapp." },
      { version: "0.3.0", onThisMac: false, detail: "24 November. Home is a board of widgets you arrange." },
      { version: "0.2.0", onThisMac: false, detail: "17 November. Claude Code sessions that need you, on Home." },
    ] as SampleRelease[],
  },
};
