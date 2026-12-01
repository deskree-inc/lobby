// What each microapp may use, in the config folder's grants.json. Every later permission check reads this,
// so a file that cannot be read grants nothing, and nothing in it ever turns "off" back into "never seen".
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writePrivate } from "../private-file";
import type { PermissionName } from "./manifest";
import type { MicroappRegistry } from "./registry";

export interface Grants {
  has(id: string, p: PermissionName): boolean;
  set(id: string, p: PermissionName, on: boolean): Promise<void>;
  onChange(cb: (id: string, p: PermissionName, on: boolean) => void): () => void;
}

const FILE = "grants.json";

// The file's entries as they were read, ids not installed and permission names not known included, so a
// rewrite keeps them. undefined when the file exists but could not be read.
type Store = Map<string, unknown> | undefined;

export async function loadGrants(dir: string, registry: MicroappRegistry): Promise<Grants> {
  let store: Store = await read(dir);

  if (store) {
    // First sight: a microapp the file has never seen is granted what its manifest declares.
    const next = new Map(store);
    for (const m of registry.list()) {
      if (!next.has(m.id)) next.set(m.id, Object.fromEntries(m.permissions.map((p) => [p, true])));
    }
    if (next.size !== store.size) await write(dir, next);
    store = next;
  }

  const listeners = new Set<(id: string, p: PermissionName, on: boolean) => void>();
  let queue: Promise<unknown> = Promise.resolve();

  const declared = (id: string, p: PermissionName) => registry.get(id)?.permissions.includes(p) === true;

  async function apply(id: string, p: PermissionName, on: boolean): Promise<void> {
    if (!declared(id, p)) throw new Error("That microapp is not installed or does not declare that permission.");
    // A rewrite of a file that could not be read writes every other declared permission as off.
    const next: Map<string, unknown> = store
      ? new Map(store)
      : new Map(registry.list().map((m) => [m.id, Object.fromEntries(m.permissions.map((q) => [q, false]))]));
    const entry = next.get(id);
    next.set(id, { ...(isPlainObject(entry) ? entry : {}), [p]: on });
    await write(dir, next);
    store = next;
    for (const cb of [...listeners]) {
      try {
        cb(id, p, on);
      } catch {
        // One listener's failure never turns a saved change into a failure, nor stops the other listeners.
      }
    }
  }

  return {
    has(id, p) {
      if (!store || !declared(id, p)) return false;
      const entry = store.get(id);
      return isPlainObject(entry) && Object.hasOwn(entry, p) && entry[p] === true;
    },
    set(id, p, on) {
      const run = queue.then(() => apply(id, p, on));
      queue = run.catch(() => undefined);
      return run;
    },
    onChange(cb) {
      const own = (id: string, p: PermissionName, on: boolean) => cb(id, p, on);
      listeners.add(own);
      return () => { listeners.delete(own); };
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
