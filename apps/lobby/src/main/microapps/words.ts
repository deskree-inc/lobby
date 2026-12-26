// What each permission says: the words of decision 4 as amended by ADR 0035, as plain text for a page to put on as text.
// The shared-sessions text is amended by the product owner's decision of 2026-12-09 (issue #305): it names everyone
// who can see the person's network address.
// Author text (a name, a purpose, a host, an id) is passed through as it is, never escaped or interpreted.
import type { Microapp, PermissionKey, PermissionName } from "./manifest";

export type Weight = "normal" | "strong" | "strongest";
// `label` says what the permission lets the microapp do, as an action; `text` says it plainly underneath. A domain and
// another microapp's tools are said in the label alone, and their text is the same sentence.
export interface PermissionWords { key: PermissionKey; label: string; text: string; weight: Weight }

const NAMED: Record<Exclude<PermissionName, "shared-sessions">, { label: string; text: string; weight: Weight }> = {
  sessions: {
    label: "See your agent sessions",
    text: "See each session's folder, title and status.",
    weight: "strong",
  },
  "agent-read": {
    label: "Read files with your agent",
    text: "Your agent reads this app's folder and answers.",
    weight: "normal",
  },
  "agent-act": {
    label: "Edit files with your agent",
    text: "Your agent edits files and runs commands in this app's folder.",
    weight: "strong",
  },
  "agent-projects": {
    label: "Read your projects with your agent",
    text: "Your agent reads the project you click in this app and answers. It never changes it.",
    weight: "strong",
  },
  commands: {
    label: "Run programs",
    text: "Run any program on this Mac as you.",
    weight: "strongest",
  },
  servers: {
    label: "Start and stop local servers",
    text: "It starts and stops the dev servers in your projects.",
    weight: "strong",
  },
  "outside-tools": {
    label: "Share tools with your agents",
    text: "Agent sessions outside Lobby can use this app's tools.",
    weight: "strong",
  },
  camera: { label: "Use the camera", text: "It can send the video to other machines.", weight: "strong" },
  microphone: { label: "Use the microphone", text: "It can send the audio to other machines.", weight: "strong" },
  screen: { label: "Show your screen", text: "macOS asks which screen or window each time. It can send the picture to other machines.", weight: "strong" },
  // ADR 0097.
  "peer-connections": {
    label: "Connect directly to other people",
    text: "It can send anything it has to any machine. Lobby can't see where.",
    weight: "strong",
  },
  // ADR 0090.
  speech: { label: "Transcribe and speak", text: "Turns audio into text and text into a voice, on this Mac. One-time downloads: 270 MB and 170 MB.", weight: "normal" },
  // ADR 0095.
  desk: {
    label: "Share your mouse and keyboard",
    text: "Use one mouse and keyboard, and what you copy, across computers you pair with a code. It never sees what you type.",
    weight: "strong",
  },
  // ADR 0068.
  notifications: { label: "Show notifications", text: "It can show you notifications, even when it is not open.", weight: "normal" },
  background: { label: "Run on its own", text: "Lobby opens it unseen every so often, even when you have not opened it.", weight: "strong" },
};

export function wordsFor(
  key: PermissionKey,
  ctx: { microapp: Microapp; lookup(id: string): { name: string } | undefined; cap?: number },
): PermissionWords {
  if (key === "shared-sessions") {
    return { key, label: "Shared sessions", weight: "strong",
      text: "Start or join sessions with other people. They see what it sends and, unless you stay on the relay, your network address." };
  }
  if (key.startsWith("domain:")) {
    const label = `Connect to ${key.slice("domain:".length)}`;
    return { key, label, text: `${label}.`, weight: "normal" };
  }
  if (key === "local") {
    const ports = ctx.microapp.local ?? [];
    const where = ports.length === 1 ? `port ${ports[0]}` : `ports ${ports.slice(0, -1).join(", ")} and ${ports.at(-1)}`;
    return { key, label: "Talk to programs on this Mac", weight: "strongest",
      text: `Send requests, as you, to what listens on ${where} of this Mac.` };
  }
  if (key.startsWith("uses:")) {
    const id = key.slice("uses:".length);
    const name = ctx.lookup(id)?.name ?? id;
    const use = ctx.microapp.uses?.find((u) => u.microapp === id);
    const tools = (use?.tools.length ?? 1) > 0, events = (use?.events?.length ?? 0) > 0;
    // An entry may ask for tools, events or both (ADR 0068).
    const label = tools && events ? `Use the tools of "${name}" and hear its events`
      : events ? `Hear the events of "${name}"` : `Use the tools of "${name}"`;
    return { key, label, text: `${label}.`, weight: "normal" };
  }
  if (key.startsWith("folder:")) {
    const folder = ctx.microapp.folders?.[Number(key.slice("folder:".length))];
    if (folder === undefined) throw new Error("The microapp declares no folder for this key.");
    return { key, label: folder.write ? "Read and edit a folder" : "Read a folder", text: `You pick which one, for ${folder.purpose}.`,
      weight: "strong" };
  }
  const { label, text, weight } = NAMED[key as keyof typeof NAMED];
  if (key === "agent-read" && ctx.cap !== undefined) return { key, label, text: `${text} Up to ${ctx.cap} an hour.`, weight };
  return { key, label, text, weight };
}

export function importHeading(m: Pick<Microapp, "name">, asks: PermissionKey[]): string {
  return asks.length === 0
    ? `${m.name} asks for nothing. It can show its page and keep its own notes.`
    : `${m.name} was written by someone else. It asks for:`;
}

// Decision 7: a microapp in a session keeps its acting tasks and commands, so this says so. These words carry the
// strongest weight ("strongest"); since ADR 0035 the import review and a microapp's settings show them in a dialog that
// asks before the switch completing the pair goes on (stage 3 Tasks 64 and 65, stage 4 Task 101).
export function mixWords(m: Pick<Microapp, "name">, asks: PermissionKey[]): string | undefined {
  if (!asks.includes("shared-sessions") || !(asks.includes("agent-act") || asks.includes("commands") || asks.includes("local"))) return undefined;
  const reach = asks.includes("local") ? "change files, run commands or talk to programs on this Mac" : "change files or run commands";
  return `Anyone in a shared session with ${m.name} could get it to ${reach}.`;
}

export function gateWords(code: "switched-off" | "cap-reached" | "unreadable", cap?: number): string {
  switch (code) {
    case "switched-off":
      return "Agent tasks are switched off for this microapp";
    case "cap-reached":
      if (cap === undefined) throw new Error("A cap-reached refusal needs the cap.");
      return `This microapp has started ${cap} agent tasks in the last hour`;
    case "unreadable":
      return "Lobby could not read its record of agent tasks. Set this microapp's cap again to go on.";
  }
}

// The sentences for what a manifest declares that this version does not run yet; each only when declared. Shown inside
// the add dialog, so short and without the name, whose length would break the line anywhere.
export function laterWords(m: Microapp): { localProgram?: string } {
  const words: { localProgram?: string } = {};
  if (m.later?.localProgram !== undefined) words.localProgram = "This app needs a local program, which Lobby can't run yet.";
  return words;
}

// Design 6.8: said before a person first hosts a session that may go direct (ADR 0048), unless they stay on the relay. A
// joiner is not shown it (ADR 0064).
export function directWords(): string {
  return "If you connect directly, the other people in this session, and the service that helps machines find each other, can see your network address. You can stay on the relay in settings.";
}
