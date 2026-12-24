// What each microapp may use, in the config folder's grants.json. Every later permission check reads this,
// so a file that cannot be read grants nothing, and nothing in it ever turns "off" back into "never seen".
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writePrivate } from "../private-file";
import { permissionsOf, type Microapp, type PermissionKey } from "./manifest";
import type { MicroappRegistry } from "./registry";

export interface Grants {
  has(id: string, p: PermissionKey): boolean;
  set(id: string, p: PermissionKey, on: boolean): Promise<void>;
  onChange(cb: (id: string, p: PermissionKey, on: boolean) => void): () => void;
  approve(id: string, on: PermissionKey[]): Promise<void>;     // every declared key written: those in `on` on, the rest off
  keys(id: string): { key: PermissionKey; on: boolean }[];     // every declared key, in permissionsOf's order
  stored(id: string): { key: string; on: boolean }[] | undefined;  // the id's entry as the file holds it, listed or not
  forget(id: string): Promise<void>;
}

const FILE = "grants.json";

// The file's entries as they were read, ids not installed and permission names not known included, so a
// rewrite keeps them. undefined when the file exists but could not be read.
type Store = Map<string, unknown> | undefined;

type Change = [id: string, p: PermissionKey, on: boolean];

// Never held at first sight, even from the shipped folder: these act for the person, a folder needs them to pick
// it (decisions 6 and 7), a shared session lets other people in (stage 4, decision 6), and servers start programs
// (ADR 0036), "local" sends requests, as the person, to programs on this Mac, and "background" runs it unseen (ADR 0068).
const NEVER_AT_FIRST_SIGHT: readonly PermissionKey[] = ["commands", "servers", "agent-act", "agent-projects", "outside-tools", "shared-sessions", "local", "background", "desk"];
const heldAtFirstSight = (key: PermissionKey) => !NEVER_AT_FIRST_SIGHT.includes(key) && !key.startsWith("folder:");

export async function loadGrants(dir: string, registry: MicroappRegistry, opts?: { firstSightGrant(id: string): boolean }): Promise<Grants> {
  let store: Store = await read(dir);

  // Without opts, only the names a grant could hold before Task 39 are written, exactly as then.
  const written = (m: Microapp): PermissionKey[] => (opts ? permissionsOf(m) : m.permissions);

  if (store) {
    // First sight: a microapp the file has never seen. Without opts it is granted what its manifest declares;
    // with opts, only when firstSightGrant says so, and never the keys that act for the person.
    const next = new Map(store);
    for (const m of registry.list()) {
      if (next.has(m.id)) continue;
      const grant = opts ? opts.firstSightGrant(m.id) : true;
      next.set(m.id, Object.fromEntries(written(m).map((p) => [p, grant && (!opts || heldAtFirstSight(p))])));
    }
    if (next.size !== store.size) await write(dir, next);
    store = next;
  }

  const listeners = new Set<(id: string, p: PermissionKey, on: boolean) => void>();
  let queue: Promise<unknown> = Promise.resolve();

  const declaredKeys = (id: string): PermissionKey[] => {
    const m = registry.get(id);
    return m ? permissionsOf(m) : [];
  };
  const declared = (id: string, p: PermissionKey) => declaredKeys(id).includes(p);

  function has(id: string, p: PermissionKey): boolean {
    if (!store || !declared(id, p)) return false;
    const entry = store.get(id);
    return isPlainObject(entry) && Object.hasOwn(entry, p) && entry[p] === true;
  }

  // A rewrite of a file that could not be read starts from every listed microapp with everything off.
  function base(): Map<string, unknown> {
    return store
      ? new Map(store)
      : new Map(registry.list().map((m) => [m.id, Object.fromEntries(written(m).map((q) => [q, false]))]));
  }

  function merge(next: Map<string, unknown>, id: string, values: Record<string, boolean>): void {
    const entry = next.get(id);
    next.set(id, { ...(isPlainObject(entry) ? entry : {}), ...values });
  }

  // Memory changes only once the write succeeded, then every listener hears every change.
  async function commit(next: Map<string, unknown>, changes: Change[]): Promise<void> {
    await write(dir, next);
    store = next;
    for (const [id, p, on] of changes) {
      for (const cb of [...listeners]) {
        try {
          cb(id, p, on);
        } catch {
          // One listener's failure never turns a saved change into a failure, nor stops the other listeners.
        }
      }
    }
  }

  async function apply(id: string, p: PermissionKey, on: boolean): Promise<void> {
    if (!declared(id, p)) throw new Error("That microapp is not installed or does not declare that permission.");
    const next = base();
    merge(next, id, { [p]: on });
    await commit(next, [[id, p, on]]);
  }

  async function approveNow(id: string, on: PermissionKey[]): Promise<void> {
    const keys = declaredKeys(id);
    // The message names neither the key, which can be the author's text, nor a path.
    if (!registry.get(id) || !on.every((p) => keys.includes(p))) {
      throw new Error("That microapp is not installed or does not declare one of those permissions.");
    }
    const next = base();
    merge(next, id, Object.fromEntries(keys.map((p) => [p, on.includes(p)])));
    await commit(next, keys.map((p): Change => [id, p, on.includes(p)]));
  }

  async function forgetNow(id: string): Promise<void> {
    if (store && !store.has(id)) return;
    const held = declaredKeys(id).filter((p) => has(id, p));
    const next = base();
    next.delete(id);
    await commit(next, held.map((p): Change => [id, p, false]));
  }

  // set, approve and forget run one at a time, in the order they were called.
  function queued(run: () => Promise<void>): Promise<void> {
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  }

  return {
    has,
    set(id, p, on) {
      return queued(() => apply(id, p, on));
    },
    onChange(cb) {
      const own = (id: string, p: PermissionKey, on: boolean) => cb(id, p, on);
      listeners.add(own);
      return () => { listeners.delete(own); };
    },
    approve(id, on) {
      return queued(() => approveNow(id, on));
    },
    keys(id) {
      return declaredKeys(id).map((key) => ({ key, on: has(id, key) }));
    },
    // Read only, so a microapp changed on disk can be reviewed against the switches it had; has still grants it nothing.
    // [] when the file holds no entry for the id, undefined when the file could not be read.
    stored(id) {
      if (!store) return undefined;
      const entry = store.get(id);
      return isPlainObject(entry) ? Object.entries(entry).map(([key, value]) => ({ key, on: value === true })) : [];
    },
    forget(id) {
      return queued(() => forgetNow(id));
    },
  };
}

async function read(dir: string): Promise<Store> {
  let text: string;
  try {
    text = await readFile(join(dir, FILE), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? new Map() : undefined;
  }
  try {
    const raw: unknown = JSON.parse(text);
    return isPlainObject(raw) ? new Map(Object.entries(raw)) : undefined;
  } catch {
    return undefined;
  }
}

function write(dir: string, store: Map<string, unknown>): Promise<void> {
  return writePrivate(dir, FILE, `${JSON.stringify(Object.fromEntries(store), null, 2)}\n`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
