// What each permission says: the words of decision 4, as plain text for a page to put on as text.
// Author text (a name, a purpose, a host, an id) is passed through as it is, never escaped or interpreted.
import type { Microapp, PermissionKey, PermissionName } from "./manifest";

export type Weight = "normal" | "strong" | "strongest";
export interface PermissionWords { key: PermissionKey; text: string; weight: Weight }

const NAMED: Record<Exclude<PermissionName, "shared-sessions">, { text: string; weight: Weight }> = {
  sessions: {
    text: "See your agent sessions: their folders, titles and status, and the name of a tool that is waiting. Never what a tool was asked to do.",
    weight: "strong",
  },
  "agent-read": { text: "Ask your agent to read and answer, in this microapp's own folder. Each task uses your plan.", weight: "normal" },
  "agent-act": {
    text: "Ask your agent to change files and run commands in this microapp's own folder. Your harness still asks you before each change.",
    weight: "strong",
  },
  commands: {
    text: "Run programs on this Mac without your agent. A program can do anything your account can. Lobby asks you before each one, unless you choose to always run it.",
    weight: "strongest",
  },
  "outside-tools": { text: "Offer its tools to agent sessions you run outside Lobby. What its tools say is written by its author.", weight: "strong" },
  camera: { text: "Use the camera, and it can send what it captures to other machines.", weight: "strong" },
  microphone: { text: "Use the microphone, and it can send what it captures to other machines.", weight: "strong" },
};

export function wordsFor(
  key: PermissionKey,
  ctx: { microapp: Microapp; lookup(id: string): { name: string } | undefined; cap?: number },
): PermissionWords {
  if (key === "shared-sessions") {
    const text = `${ctx.microapp.name} can open sessions that other people join, and join theirs. People in a session see what it sends them, and the relay sees your network address.`;
    return { key, text, weight: "strong" };
  }
  if (key.startsWith("domain:")) return { key, text: `Connect to ${key.slice("domain:".length)}.`, weight: "normal" };
  if (key.startsWith("uses:")) {
    const id = key.slice("uses:".length);
    return { key, text: `Use the tools of "${ctx.lookup(id)?.name ?? id}".`, weight: "normal" };
  }
  if (key.startsWith("folder:")) {
    const folder = ctx.microapp.folders?.[Number(key.slice("folder:".length))];
    if (folder === undefined) throw new Error("The microapp declares no folder for this key.");
    return { key, text: `${folder.write ? "Read and change" : "Read"} a folder you choose: ${folder.purpose}.`, weight: "strong" };
  }
  const { text, weight } = NAMED[key as keyof typeof NAMED];
  if (key === "agent-read" && ctx.cap !== undefined) return { key, text: `${text} Up to ${ctx.cap} an hour.`, weight };
  return { key, text, weight };
}

export function importHeading(m: Pick<Microapp, "name">, asks: PermissionKey[]): string {
  return asks.length === 0
    ? `${m.name} asks for nothing. It can show its page and keep its own notes.`
    : `${m.name} was written by someone else. It asks for:`;
}

// Decision 7: a microapp in a session keeps its acting tasks and commands, so this says so. These words carry the
// strongest weight ("strongest"), and the import review and a microapp's settings show them above the switches whenever
// they apply (stage 3 Tasks 64 and 65, stage 4 Task 101).
export function mixWords(m: Pick<Microapp, "name">, asks: PermissionKey[]): string | undefined {
  if (!asks.includes("shared-sessions") || !(asks.includes("agent-act") || asks.includes("commands"))) return undefined;
  return `${m.name} can be in a session with other people while it runs tasks that change files, or commands. What those people send it could steer that work.`;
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

// The sentences for what a manifest declares that this version does not run yet; each only when declared.
export function laterWords(m: Microapp): { localProgram?: string } {
  const words: { localProgram?: string } = {};
  if (m.later?.localProgram !== undefined) words.localProgram = `${m.name} has a local program, which Lobby cannot run yet.`;
  return words;
}

// Design 6.8: said before a person joins a session that may go direct (stage 4 Task 97), unless they stay on the relay.
export function directWords(): string {
  return "If you connect directly, the other people in this session, and the service that helps machines find each other, can see your network address. You can stay on the relay in settings.";
}
