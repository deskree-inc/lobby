// Whether a microapp may start an agent task now: its switch, and the cap on starts in a rolling window that
// the person may set. The starts and caps are kept in the config folder's agent-starts.json, so the count
// survives a restart, and a file that cannot be read refuses every start until a setCap rewrites it.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writePrivate } from "../private-file";
import { MICROAPP_ID } from "./manifest";

export type AgentMode = "read-only" | "acting";
export type GateRefusal = "switched-off" | "cap-reached" | "unreadable";
export interface AgentGate {
  check(id: string, mode: AgentMode): { ok: true } | { ok: false; code: GateRefusal };          // counts nothing
  admit(id: string, mode: AgentMode): Promise<{ ok: true } | { ok: false; code: GateRefusal }>; // checks again and counts the start
  startsInWindow(id: string): number;
  capOf(id: string): number | undefined;                                                        // undefined: no cap
  setCap(id: string, cap: number | null): Promise<{ ok: true } | { ok: false; code: "out-of-range" }>;   // null: no cap
  forget(id: string): Promise<void>;
}

const FILE = "agent-starts.json";

interface Entry { cap?: number; starts: number[] }

// The record as read, or, when the file exists but could not be read, the ids it still names, which a
// setCap rewrite restores at the range's minimum: undefined when it did not parse as an object and names none.
type Read = { store: Map<string, Entry> } | { store: undefined; recoverable: Set<string> | undefined };

export async function loadAgentGate(dir: string, deps: { allowed(id: string, mode: AgentMode): boolean;
  windowMs: number; capRange: [min: number, max: number]; now(): number;
  knownIds?: () => string[] }): Promise<AgentGate> {
  const [min, max] = deps.capRange;
  const loaded = await read(dir, deps.capRange);
  let store = loaded.store;
  const recoverable = loaded.store ? new Set<string>() : loaded.recoverable;
  // Microapps removed while the file is unreadable: the rewrite leaves them out, so a later import starts afresh.
  const forgotten = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  const inWindow = (t: number, now: number) => now - t < deps.windowMs;
  const count = (id: string, now: number) => store?.get(id)?.starts.filter((t) => inWindow(t, now)).length ?? 0;

  function test(id: string, mode: AgentMode, now: number): { ok: true } | { ok: false; code: GateRefusal } {
    if (!MICROAPP_ID.test(id)) return { ok: false, code: "switched-off" };
    if (!store) return { ok: false, code: "unreadable" };
    if (!deps.allowed(id, mode)) return { ok: false, code: "switched-off" };
    const cap = store.get(id)?.cap;
    if (cap !== undefined && count(id, now) >= cap) return { ok: false, code: "cap-reached" };
    return { ok: true };
  }

  // Every write drops the starts outside the window and the entries left with no cap and no starts.
  async function save(next: Map<string, Entry>, now: number): Promise<Map<string, Entry>> {
    const kept = new Map<string, Entry>();
    for (const [id, entry] of next) {
      const starts = entry.starts.filter((t) => inWindow(t, now));
      if (entry.cap === undefined && starts.length === 0) continue;
      kept.set(id, entry.cap === undefined ? { starts } : { cap: entry.cap, starts });
    }
    await writePrivate(dir, FILE, `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`);
    return kept;
  }

  // A rewrite of a file that could not be read writes every other microapp at the minimum: those the file
  // still names and those installed. With neither list it would drop someone's cap, so it is refused.
  function rewriteIds(): Set<string> {
    if (!recoverable && !deps.knownIds) {
      throw new Error("The file of agent starts cannot be read and names no microapps, so it cannot be rewritten without losing a cap.");
    }
    const ids = new Set([...(recoverable ?? []), ...(deps.knownIds?.() ?? []).filter((k) => MICROAPP_ID.test(k))]);
    for (const f of forgotten) ids.delete(f);
    return ids;
  }

  function enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  }

  return {
    check(id, mode) {
      return test(id, mode, deps.now());
    },
    admit(id, mode) {
      return enqueue(async () => {
        const now = deps.now();
        const result = test(id, mode, now);
        if (!result.ok || !store) return result;
        const next = new Map(store);
        const entry = store.get(id);
        next.set(id, { ...entry, starts: [...(entry?.starts ?? []), now] });
        let saved: Map<string, Entry>;
        try {
          saved = await save(next, now);
        } catch {
          // The start could not be recorded, so it is not made.
          return { ok: false, code: "unreadable" };
        }
        store = saved;
        return { ok: true };
      });
    },
    startsInWindow(id) {
      if (!MICROAPP_ID.test(id)) return 0;
      return count(id, deps.now());
    },
    capOf(id) {
      if (!MICROAPP_ID.test(id)) return undefined;
      if (!store) return min;
      return store.get(id)?.cap;
    },
    setCap(id, cap) {
      return enqueue(async () => {
        if (!MICROAPP_ID.test(id)) throw new Error("That is not a microapp id.");
        if (cap !== null && (!Number.isInteger(cap) || cap < min || cap > max)) return { ok: false, code: "out-of-range" };
        const now = deps.now();
        const next = store ? new Map(store) : new Map([...rewriteIds()].map((r): [string, Entry] => [r, { cap: min, starts: [] }]));
        const starts = store?.get(id)?.starts ?? [];
        next.set(id, cap === null ? { starts } : { cap, starts });
        store = await save(next, now);
        forgotten.clear();
        return { ok: true };
      });
    },
    forget(id) {
      return enqueue(async () => {
        if (!MICROAPP_ID.test(id)) return;
        if (!store) {
          // Only setCap rewrites a damaged file; a removed microapp is just left out of that rewrite.
          forgotten.add(id);
          return;
        }
        const next = new Map(store);
        next.delete(id);
        store = await save(next, deps.now());
      });
    },
  };
}

async function read(dir: string, [min, max]: [number, number]): Promise<Read> {
  const unreadable = (ids?: string[]): Read => ({ store: undefined, recoverable: ids && new Set(ids) });
  let text: string;
  try {
    text = await readFile(join(dir, FILE), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { store: new Map() } : unreadable();
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return unreadable();
  }
  if (!isPlainObject(raw)) return unreadable();
  const ids = Object.keys(raw).filter((id) => MICROAPP_ID.test(id));
  const store = new Map<string, Entry>();
  for (const [id, value] of Object.entries(raw)) {
    if (!MICROAPP_ID.test(id) || !isPlainObject(value)) return unreadable(ids);
    if (Object.keys(value).some((k) => k !== "cap" && k !== "starts")) return unreadable(ids);
    const { cap, starts } = value;
    if (!Array.isArray(starts) || !starts.every((t) => typeof t === "number" && Number.isFinite(t))) return unreadable(ids);
    if (!Object.hasOwn(value, "cap")) {
      store.set(id, { starts });
      continue;
    }
    if (typeof cap !== "number" || !Number.isInteger(cap) || cap < min || cap > max) return unreadable(ids);
    store.set(id, { cap, starts });
  }
  return { store };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
