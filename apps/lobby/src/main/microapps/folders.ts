// The folder the person picked for each folder a microapp declares, and whether it was granted for writing, in the
// config folder's folder-grants.json. A folder reaches a task only while its folder:<n> key is on, so a file that
// cannot be read grants no folder.
import { realpathSync, statSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { writePrivate } from "../private-file";
import type { Grants } from "./grants";
import type { Microapp } from "./manifest";
import type { MicroappRegistry } from "./registry";

export interface GrantedFolder { index: number; path: string; write: boolean }
export interface FolderGrants {
  choose(id: string, index: number, path: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  chosen(id: string): { index: number; path: string }[];
  forTask(id: string): GrantedFolder[];          // chosen, and its folder:<n> key on
  forget(id: string): Promise<void>;
}

const FILE = "folder-grants.json";

// The file's entries as they were read, ids not installed included, so a rewrite keeps them. undefined when the
// file exists but could not be read.
type Store = Map<string, unknown> | undefined;

type Answer = { ok: true } | { ok: false; reason: string };

// None names the path, the id or the folder's purpose, which is the author's text.
const NOT_DECLARED: Answer = { ok: false, reason: "That microapp is not installed or does not declare that folder." };
const NOT_A_FOLDER: Answer = { ok: false, reason: "That is not a folder that exists." };
const LOBBYS_OWN: Answer = { ok: false, reason: "Lobby's own folder cannot be given to a microapp" };

// What choose stored for one declared folder: the real path, and whether the manifest asked to write then.
interface Stored { path: string; write: boolean }

export async function loadFolderGrants(dir: string, deps: { registry: MicroappRegistry; grants: Grants }): Promise<FolderGrants> {
  const { registry, grants } = deps;
  let store: Store = await read(dir);
  let queue: Promise<unknown> = Promise.resolve();

  const declares = (m: Microapp | undefined, index: number): m is Microapp =>
    m !== undefined && Number.isInteger(index) && index >= 0 && index < (m.folders?.length ?? 0);

  // Only the indexes the manifest still declares, so a folder it no longer declares is never given.
  function stored(id: string): (Stored & { index: number })[] {
    const m = registry.get(id);
    const entry = store?.get(id);
    if (!m || !isPlainObject(entry)) return [];
    const out: (Stored & { index: number })[] = [];
    for (let index = 0; index < (m.folders?.length ?? 0); index++) {
      const value = Object.hasOwn(entry, String(index)) ? entry[String(index)] : undefined;
      if (isPlainObject(value) && typeof value.path === "string" && typeof value.write === "boolean") {
        out.push({ index, path: value.path, write: value.write });
      }
    }
    return out;
  }

  function chosen(id: string): { index: number; path: string }[] {
    return stored(id).map(({ index, path }) => ({ index, path }));
  }

  // Read at each call, the switch from grants, so a key switched off is left out next time. Write needs both the
  // grant and the current manifest: a folder whose manifest now asks to write what was granted read-only is left
  // out until the person chooses it again.
  function forTask(id: string): GrantedFolder[] {
    const asks = registry.get(id)?.folders ?? [];
    return stored(id).flatMap(({ index, path, write }) => {
      const ask = asks[index];
      if (!ask || !grants.has(id, `folder:${index}`) || (ask.write && !write) || !stillThere(path)) return [];
      return [{ index, path, write: write && ask.write }];
    });
  }

  // The folder is checked again on disk: one since removed, replaced by a link, or now around Lobby's own folder
  // is left out.
  function stillThere(path: string): boolean {
    try {
      return realpathSync.native(path) === path && statSync(path).isDirectory() && !touchesOwn(dir, path);
    } catch {
      return false;
    }
  }

  // A rewrite of a file that could not be read starts from nothing.
  const base = (): Map<string, unknown> => new Map(store ?? []);

  async function chooseNow(id: string, index: number, path: string): Promise<Answer> {
    const m = registry.get(id);
    if (!declares(m, index)) return NOT_DECLARED;
    if (!isAbsolute(path)) return NOT_A_FOLDER;
    let real: string;
    try {
      real = await realpath(path);
      if (!(await stat(real)).isDirectory()) return NOT_A_FOLDER;
    } catch {
      return NOT_A_FOLDER;
    }
    // A microapp given Lobby's own folder, or one around it, could rewrite its own grants.
    if (touchesOwn(dir, real)) return LOBBYS_OWN;
    const next = base();
    const entry = next.get(id);
    const granted: Stored = { path: real, write: m.folders?.[index]?.write === true };
    next.set(id, { ...(isPlainObject(entry) ? entry : {}), [String(index)]: granted });
    // The path is stored before the key goes on, so turning it on never re-grants an older path.
    await write(dir, next);
    store = next;
    await grants.set(id, `folder:${index}`, true);
    return { ok: true };
  }

  async function forgetNow(id: string): Promise<void> {
    if (store && !store.has(id)) return;
    const next = base();
    next.delete(id);
    await write(dir, next);
    store = next;
  }

  // choose and forget run one at a time, in the order they were called.
  function queued<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  }

  return {
    choose(id, index, path) {
      return queued(() => chooseNow(id, index, path));
    },
    chosen,
    forTask,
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

// macOS gives every folder on the Data volume a second path under this one, and realpath leaves either as it is.
const DATA_VOLUME = "/System/Volumes/Data";

// True when folder, a real path, is Lobby's data folder, lies inside it or contains it. Folders are compared by
// device and inode, never by path, so a second path to the same folder is caught; the folders around the data
// folder are taken from both of its paths.
export function touchesOwn(dir: string, folder: string): boolean {
  const own = realpathSync.native(dir);
  const ownId = identity(own);
  const around = new Set(upFrom(own).map(identity));
  const second = own.startsWith(`${DATA_VOLUME}/`) ? own.slice(DATA_VOLUME.length) : join(DATA_VOLUME, own);
  if (sameFolder(second, ownId)) for (const up of upFrom(second)) around.add(identity(up));
  return around.has(identity(folder)) || upFrom(folder).some((up) => identity(up) === ownId);
}

// The path and every folder above it, up to the root.
function upFrom(path: string): string[] {
  const out = [path];
  for (let up = dirname(path); up !== out[out.length - 1]; up = dirname(up)) out.push(up);
  return out;
}

// As bigints: an inode can be larger than a number holds exactly.
function identity(path: string): string {
  const { dev, ino } = statSync(path, { bigint: true });
  return `${dev}:${ino}`;
}

function sameFolder(path: string, id: string): boolean {
  try {
    return identity(path) === id;
  } catch {
    return false;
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
