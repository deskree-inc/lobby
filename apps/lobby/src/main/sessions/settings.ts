// What the person set for shared sessions, in sessions.json in Lobby's folder, mode 0600: the relay, its access key,
// relay-only, the address-discovery service, the name a guest joins with, each microapp the person allowed to open
// sessions, with the install of it they allowed (decision 17), and hostNoticeSeen: that the person accepted the address
// notice before hosting (issue #305). Only sawHostNotice writes it, and nothing clears it. Reading it contacts nothing. A relay address
// is checked by relayAddressProblem before it is saved and again when it is read back, so a hand-edited file cannot
// name one Lobby would refuse. An access key belongs to the person's own relay: one is saved only with a relay of
// theirs that Lobby allows, clearing the relay clears its key, and a saved key is given only while their relay is the
// one in effect, so a key is never sent to the default relay.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writePrivate } from "../private-file";
import { relayAddressProblem } from "./invitation";

export interface SessionSettings {
  relay(): string | undefined;  accessKey(): string | undefined;  relayOnly(): boolean;
  ownRelay(): boolean;                                             // a relay the person saved, and Lobby allows, is in effect
  discovery(): string | undefined;  name(): string;
  set(patch: { relay?: string; accessKey?: string; relayOnly?: boolean; discovery?: string; name?: string }): Promise<{ ok: true } | { ok: false; reason: string }>;
  openAllowed(id: string, install: string): boolean;               // the person said Allow for this install of the microapp
  allowOpen(id: string, install: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  forgetOpen(id: string): Promise<void>;
  hostNoticeSeen(): boolean;                                       // the person accepted the address notice for hosts
  sawHostNotice(): Promise<{ ok: true } | { ok: false; reason: string }>;
}
export const DEFAULT_DISCOVERY = "stun:stun.l.google.com:19302";   // decision 9; the person can change or empty it
export const MAIN_RELAY = "wss://relay.lobby.deskree.com";          // Task 106: the main relay, docs/relay/main-relay.md

// openAllowed: microapp id to the install identity the person allowed to open sessions.
interface Saved {
  relay?: string; accessKey?: string; relayOnly?: boolean; discovery?: string; name?: string; openAllowed?: Record<string, string>;
  hostNoticeSeen?: true;
}

const FILE = "sessions.json";
const MAX_NAME = 32;                                               // code points
const NOT_TEXT = "A session setting must be text.";
const NOT_SWITCH = "Relay-only is on or off.";
const NAME_LONG = "A name cannot be longer than 32 characters.";
const NOT_SAVED = "The session settings could not be saved.";
const NO_OWN_RELAY = "Set your own relay first.";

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
  // A malformed entry is left out, so that microapp asks again.
  if (isPlainObject(value.openAllowed)) {
    saved.openAllowed = Object.fromEntries(Object.entries(value.openAllowed).filter(([, install]) => typeof install === "string")) as Record<string, string>;
  }
  if (value.hostNoticeSeen === true) saved.hostNoticeSeen = true;
  return saved;
}

export async function loadSessionSettings(dir: string, opts: { defaultRelay?: string; defaultDiscovery?: string; allowLoopback: boolean }): Promise<SessionSettings> {
  let saved = await read(dir);
  let queue: Promise<unknown> = Promise.resolve();
  const allowed = (relay: string | undefined) =>
    relay !== undefined && relay !== "" && relayAddressProblem(relay, { allowLoopback: opts.allowLoopback }) === undefined ? relay : undefined;

  // Memory changes only once the file is written. Each write waits for the one before it.
  const queued = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work);
    queue = result;
    return result;
  };
  async function save(next: Saved): Promise<{ ok: true } | { ok: false; reason: string }> {
    try {
      await writePrivate(dir, FILE, JSON.stringify(next));
    } catch {
      return { ok: false, reason: NOT_SAVED };
    }
    saved = next;
    return { ok: true };
  }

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
    // A key needs a relay of the person's own, saved before or in the same change.
    const relayAfter = patch.relay === undefined ? saved.relay : patch.relay;
    if (patch.accessKey !== undefined && patch.accessKey !== "" && allowed(relayAfter) === undefined) return { ok: false, reason: NO_OWN_RELAY };

    const next: Saved = { ...saved };
    if (patch.relay !== undefined) {
      if (patch.relay === "") {
        delete next.relay;
        delete next.accessKey;                                     // its key goes with it
      } else {
        next.relay = patch.relay;
      }
    }
    if (patch.accessKey !== undefined) {
      if (patch.accessKey === "") delete next.accessKey;
      else next.accessKey = patch.accessKey;
    }
    if (patch.relayOnly !== undefined) next.relayOnly = patch.relayOnly;
    if (patch.discovery !== undefined) next.discovery = patch.discovery;   // "" is kept: the person emptied it
    if (name !== undefined) next.name = name;
    return save(next);
  }

  const allowedOf = (id: string): string | undefined =>
    saved.openAllowed !== undefined && Object.hasOwn(saved.openAllowed, id) ? saved.openAllowed[id] : undefined;

  return {
    relay: () => allowed(saved.relay ?? opts.defaultRelay),
    // A key is given only while the relay in effect is one the person saved, never with the default.
    accessKey: () => (saved.accessKey === "" || allowed(saved.relay) === undefined ? undefined : saved.accessKey),
    ownRelay: () => allowed(saved.relay) !== undefined,
    relayOnly: () => saved.relayOnly ?? false,
    discovery: () => {
      const value = saved.discovery ?? opts.defaultDiscovery ?? DEFAULT_DISCOVERY;
      return value === "" ? undefined : value;
    },
    name: () => saved.name ?? "",
    set: (patch) => queued(() => apply(patch)),
    openAllowed: (id, install) => typeof id === "string" && typeof install === "string" && allowedOf(id) === install,
    allowOpen(id, install) {
      if (typeof id !== "string" || typeof install !== "string") return Promise.resolve({ ok: false, reason: NOT_TEXT });
      return queued(() => save({ ...saved, openAllowed: { ...saved.openAllowed, [id]: install } }));
    },
    async forgetOpen(id) {
      await queued(async () => {
        if (allowedOf(id) === undefined) return;
        const openAllowed = { ...saved.openAllowed };
        delete openAllowed[id];
        await save({ ...saved, openAllowed });
      });
    },
    hostNoticeSeen: () => saved.hostNoticeSeen === true,
    sawHostNotice: () => queued(() => save({ ...saved, hostNoticeSeen: true })),
  };
}

// The end-to-end tests' stand-ins: an answer for the first-open dialog, a file that gets one "asked" line each time
// it is asked, and leave to reach a ws:// relay on loopback. A packaged app never has them, whatever its environment
// holds.
export function testSessionSettings(isPackaged: boolean, env: NodeJS.ProcessEnv):
  { answer?: "allow" | "not-now"; askedFile?: string; allowLoopback: boolean } | undefined {
  if (isPackaged) return undefined;
  const given = env.LOBBY_TEST_SESSION_ANSWER;
  const answer = given === "allow" || given === "not-now" ? given : undefined;
  const allowLoopback = env.LOBBY_TEST_RELAY_LOOPBACK === "1";
  if (answer === undefined) return allowLoopback ? { allowLoopback } : undefined;
  const askedFile = env.LOBBY_TEST_SESSION_ASKED;
  return askedFile ? { answer, askedFile, allowLoopback } : { answer, allowLoopback };
}
