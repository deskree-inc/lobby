// What the person set for shared sessions, in sessions.json in Lobby's folder, mode 0600: the relay, its access key,
// relay-only, the address-discovery service and the name a guest joins with. Reading it contacts nothing. A relay address
// is checked by relayAddressProblem before it is saved and again when it is read back, so a hand-edited file cannot
// name one Lobby would refuse.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writePrivate } from "../private-file";
import { relayAddressProblem } from "./invitation";

export interface SessionSettings {
  relay(): string | undefined;  accessKey(): string | undefined;  relayOnly(): boolean;
  discovery(): string | undefined;  name(): string;
  set(patch: { relay?: string; accessKey?: string; relayOnly?: boolean; discovery?: string; name?: string }): Promise<{ ok: true } | { ok: false; reason: string }>;
}
export const DEFAULT_DISCOVERY = "stun:stun.l.google.com:19302";   // decision 9; the person can change or empty it

interface Saved { relay?: string; accessKey?: string; relayOnly?: boolean; discovery?: string; name?: string }

const FILE = "sessions.json";
const MAX_NAME = 32;                                               // code points
const NOT_TEXT = "A session setting must be text.";
const NOT_SWITCH = "Relay-only is on or off.";
const NAME_LONG = "A name cannot be longer than 32 characters.";
const NOT_SAVED = "The session settings could not be saved.";

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// A missing or unreadable file, or a field of the wrong type, means nothing is saved for it.
async function read(dir: string): Promise<Saved> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(join(dir, FILE), "utf8"));
  } catch {
    return {};
  }
  if (!isPlainObject(value)) return {};
  const saved: Saved = {};
  for (const key of ["relay", "accessKey", "discovery", "name"] as const) {
    if (typeof value[key] === "string") saved[key] = value[key];
  }
  if (typeof value.relayOnly === "boolean") saved.relayOnly = value.relayOnly;
  return saved;
}

export async function loadSessionSettings(dir: string, opts: { defaultRelay?: string; defaultDiscovery?: string; allowLoopback: boolean }): Promise<SessionSettings> {
  let saved = await read(dir);
  let queue: Promise<unknown> = Promise.resolve();
  const allowed = (relay: string | undefined) =>
    relay !== undefined && relay !== "" && relayAddressProblem(relay, { allowLoopback: opts.allowLoopback }) === undefined ? relay : undefined;

  // Memory changes only once the file is written. Each set waits for the one before it.
  async function apply(patch: Parameters<SessionSettings["set"]>[0]): Promise<{ ok: true } | { ok: false; reason: string }> {
    for (const key of ["relay", "accessKey", "discovery", "name"] as const) {
      if (patch[key] !== undefined && typeof patch[key] !== "string") return { ok: false, reason: NOT_TEXT };
    }
    if (patch.relayOnly !== undefined && typeof patch.relayOnly !== "boolean") return { ok: false, reason: NOT_SWITCH };
    if (patch.relay !== undefined && patch.relay !== "") {
      const problem = relayAddressProblem(patch.relay, { allowLoopback: opts.allowLoopback });
      if (problem !== undefined) return { ok: false, reason: problem };
    }
    const name = patch.name?.trim();
    if (name !== undefined && [...name].length > MAX_NAME) return { ok: false, reason: NAME_LONG };

    const next: Saved = { ...saved };
    if (patch.relay !== undefined) {
      if (patch.relay === "") delete next.relay;
      else next.relay = patch.relay;
    }
    if (patch.accessKey !== undefined) {
      if (patch.accessKey === "") delete next.accessKey;
      else next.accessKey = patch.accessKey;
    }
    if (patch.relayOnly !== undefined) next.relayOnly = patch.relayOnly;
    if (patch.discovery !== undefined) next.discovery = patch.discovery;   // "" is kept: the person emptied it
    if (name !== undefined) next.name = name;
    try {
      await writePrivate(dir, FILE, JSON.stringify(next));
    } catch {
      return { ok: false, reason: NOT_SAVED };
    }
    saved = next;
    return { ok: true };
  }

  return {
    relay: () => allowed(saved.relay ?? opts.defaultRelay),
    accessKey: () => (saved.accessKey === "" ? undefined : saved.accessKey),
    relayOnly: () => saved.relayOnly ?? false,
    discovery: () => {
      const value = saved.discovery ?? opts.defaultDiscovery ?? DEFAULT_DISCOVERY;
      return value === "" ? undefined : value;
    },
    name: () => saved.name ?? "",
    set(patch) {
      const result = queue.then(() => apply(patch));
      queue = result;
      return result;
    },
  };
}
