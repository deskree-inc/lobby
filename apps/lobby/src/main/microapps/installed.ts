// The installed microapps: the shipped folder, then the imported ones, copied into Lobby's own folder and each
// pinned by its lobby.json's SHA-256 digest (decisions 3 and 31). Start reads installed.json and each lobby.json,
// and no other file of a microapp.
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { writePrivate } from "../private-file";
import { ManifestError, MICROAPP_ID, isPlainObject, parseManifest, type Microapp } from "./manifest";
import { folderRegistry, type MicroappRegistry } from "./registry";
import { tooLarge, tooManyFiles } from "./limit-words";

// A git source's invited marks an address that came from an invitation, so its Update never uses the person's GitHub
// login (ADR 0050).
export type Source =
  | { kind: "shipped" }
  | { kind: "folder"; path: string }
  | { kind: "git"; url: string; commit?: string; subfolder?: string; invited?: true }
  | { kind: "draft"; draft: string }
  | { kind: "session"; digest?: string }
  | { kind: "artifact"; path?: string; url?: string };     // the .html file, or the claude.ai link, it was made from (ADR 0087)
export interface InstalledRecord { id: string; version: string; source: Source; approvedAt: number; manifestDigest: string }
export interface InstalledMicroapps extends MicroappRegistry {
  sourceOf(id: string): Source | undefined;
  recordOf(id: string): InstalledRecord | undefined;          // a listed imported microapp's record; undefined for a shipped one
  changedOnDisk(): { id: string; name: string }[];           // imported, manifest no longer matching its digest; not listed
  changedRecordOf(id: string): { record: InstalledRecord; dir: string } | undefined;  // one changedOnDisk lists: its record and folder
  install(fromDir: string, source: Source): Promise<void>;     // copies a checked folder in
  uninstall(id: string): Promise<void>;                        // the files and the record
  onChange(cb: () => void): () => void;
}

// An imported microapp as its record and its folder left it: listed, changed on disk since approval (its record kept
// for Review again), or neither (its manifest matches but no longer parses as the same id).
interface Imported { source: Source; microapp?: Microapp; changed?: string; record?: InstalledRecord }

// The records as they were read, those ignored included, so a rewrite keeps them. undefined when the file
// exists but could not be read.
type Records = unknown[] | undefined;

const IMPORTED_KINDS: readonly string[] = ["folder", "git", "draft", "session", "artifact"];

// Every message is fixed words: never a path, a link's target or a Node error.
export class InstallError extends Error {}

export async function loadInstalled(opts: { shippedDir: string; importedDir: string; recordsFile: string }): Promise<InstalledMicroapps> {
  const { importedDir, recordsFile } = opts;
  const shipped = await folderRegistry(opts.shippedDir);
  let records: Records = await readRecords(recordsFile);
  const imported = new Map<string, Imported>();
  for (const record of usable(records ?? [])) {
    if (!imported.has(record.id)) imported.set(record.id, await readImported(importedDir, record));
  }

  const listeners = new Set<() => void>();
  let queue: Promise<unknown> = Promise.resolve();

  // The shipped microapps in their folder order, then the imported ones by name; a shipped id always wins.
  const listedImports = (): Microapp[] => [...imported.values()]
    .map((entry) => entry.microapp)
    .filter((m): m is Microapp => m !== undefined && shipped.get(m.id) === undefined)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  function changed(): void {
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch {
        // One listener's failure never turns a saved change into a failure, nor stops the other listeners.
      }
    }
  }

  async function installNow(fromDir: string, source: Source): Promise<void> {
    if (records === undefined) throw new InstallError("The list of installed microapps cannot be read, so nothing is installed.");
    if (!IMPORTED_KINDS.includes(source.kind)) throw new InstallError("Only an imported microapp can be installed.");
    try {
      await placeIn(fromDir, source, records);
    } catch (e) {
      if (e instanceof InstallError) throw e;
      throw new InstallError("The microapp could not be copied in.");
    }
    changed();
  }

  // The copy is made in a temp folder inside importedDir, read back for its id and digest, renamed into place,
  // and only then recorded. On any failure the temp folder goes and whatever was at the id is put back.
  async function placeIn(fromDir: string, source: Source, before: unknown[]): Promise<void> {
    await mkdir(importedDir, { recursive: true, mode: 0o700 });
    const temp = await mkdtemp(join(importedDir, ".install-"));
    let m: Microapp;
    let bytes: Buffer;
    try {
      await copyIn(fromDir, temp, importedDir);
      const read = await readPlain(join(temp, "lobby.json"));
      if (read === undefined) throw new InstallError("There's no lobby.json in this folder.");
      bytes = read;
      try {
        m = parseManifest(JSON.parse(bytes.toString("utf8")), "");
      } catch (e) {
        if (e instanceof ManifestError) throw new InstallError(e.message);
        throw new InstallError("lobby.json isn't valid JSON.");
      }
    } catch (e) {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }

    const target = join(importedDir, m.id);
    // A folder already at the id, recorded or not, is moved aside and removed once the new record is saved.
    let aside: string | undefined;
    try {
      if (await exists(target)) {
        aside = join(importedDir, `.remove-${randomBytes(8).toString("hex")}`);
        await rename(target, aside);
      }
      await rename(temp, target);
      const record: InstalledRecord = { id: m.id, version: m.version, source, approvedAt: Date.now(), manifestDigest: digest(bytes) };
      const next = [...before.filter((r) => !isUsable(r) || r.id !== m.id), record];
      try {
        await writeRecords(recordsFile, next);
      } catch (e) {
        await rm(target, { recursive: true, force: true }).catch(() => undefined);
        throw e;
      }
      records = next;
      imported.set(m.id, { source, microapp: { ...m, dir: target }, record });
    } catch (e) {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined);
      if (aside !== undefined) await rename(aside, target).catch(() => undefined);
      throw e;
    }
    if (aside !== undefined) await rm(aside, { recursive: true, force: true }).catch(() => undefined);
  }

  async function uninstallNow(id: string): Promise<void> {
    if (records === undefined) throw new InstallError("The list of installed microapps cannot be read, so nothing is removed.");
    // A shipped id is never removed, though an import of the same id was recorded: only shipped files answer to it.
    if (!MICROAPP_ID.test(id) || shipped.get(id) !== undefined || !imported.has(id)) throw new InstallError("That microapp is not an imported one.");
    const next = records.filter((r) => !isUsable(r) || r.id !== id);
    try {
      await writeRecords(recordsFile, next);
    } catch {
      throw new InstallError("The list of installed microapps could not be saved, so nothing is removed.");
    }
    records = next;
    imported.delete(id);
    // The record goes first: a folder left without one is never listed.
    let removed = true;
    try {
      await rm(join(importedDir, id), { recursive: true, force: true });
    } catch {
      removed = false;
    }
    changed();
    if (!removed) throw new InstallError("The microapp's record is removed, but its files could not all be removed.");
  }

  // install and uninstall run one at a time, in the order they were called.
  function queued(run: () => Promise<void>): Promise<void> {
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  }

  return {
    list: () => [...shipped.list(), ...listedImports()],
    get: (id) => shipped.get(id) ?? listedImports().find((m) => m.id === id),
    sourceOf(id) {
      if (shipped.get(id) !== undefined) return { kind: "shipped" };
      return imported.get(id)?.source;
    },
    recordOf(id) {
      if (shipped.get(id) !== undefined || listedImports().every((m) => m.id !== id)) return undefined;
      return imported.get(id)?.record;
    },
    changedOnDisk: () => [...imported.entries()]
      .filter(([, entry]) => entry.changed !== undefined)
      .map(([id, entry]) => ({ id, name: entry.changed! })),
    changedRecordOf(id) {
      const entry = imported.get(id);
      if (shipped.get(id) !== undefined || entry?.changed === undefined || entry.record === undefined) return undefined;
      return { record: entry.record, dir: join(importedDir, id) };
    },
    install(fromDir, source) {
      return queued(() => installNow(fromDir, source));
    },
    uninstall(id) {
      return queued(() => uninstallNow(id));
    },
    onChange(cb) {
      const own = () => cb();
      listeners.add(own);
      return () => { listeners.delete(own); };
    },
  };
}

export function reloadBoardOnChange(installed: InstalledMicroapps, board: { reload(): void }): () => void {
  return installed.onChange(() => board.reload());
}

// A record is used only when its id is a microapp id and its source is an imported one; any other is ignored,
// never listed, never removed and never joined onto a path.
function isUsable(value: unknown): value is InstalledRecord {
  if (!isPlainObject(value)) return false;
  const { id, source } = value;
  return typeof id === "string" && MICROAPP_ID.test(id)
    && isPlainObject(source) && typeof source.kind === "string" && IMPORTED_KINDS.includes(source.kind);
}

function usable(records: unknown[]): InstalledRecord[] {
  return records.filter(isUsable);
}

// The one read of an imported microapp at start: its lobby.json, hashed and parsed from the same bytes.
async function readImported(importedDir: string, record: InstalledRecord): Promise<Imported> {
  const dir = join(importedDir, record.id);
  // The copy holds no link, so a folder that is now one, like a lobby.json that is, counts as missing.
  const bytes = (await isFolder(dir)) ? await readPlain(join(dir, "lobby.json")) : undefined;
  if (bytes === undefined) return { source: record.source, changed: record.id, record };
  let m: Microapp | undefined;
  try {
    m = parseManifest(JSON.parse(bytes.toString("utf8")), dir);
  } catch {
    m = undefined;
  }
  if (digest(bytes) !== record.manifestDigest) return { source: record.source, changed: m?.name ?? record.id, record };
  return m !== undefined && m.id === record.id ? { source: record.source, microapp: m, record } : { source: record.source };
}

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// A file's bytes when it is a plain file, never through a link and never blocking on a pipe; otherwise undefined.
async function readPlain(path: string): Promise<Buffer | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    return (await handle.stat()).isFile() ? await handle.readFile() : undefined;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

async function readRecords(file: string): Promise<Records> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : undefined;
  }
  try {
    const raw: unknown = JSON.parse(text);
    return Array.isArray(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

function writeRecords(file: string, records: unknown[]): Promise<void> {
  return writePrivate(dirname(file), basename(file), `${JSON.stringify(records, null, 2)}\n`);
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

// Copies fromDir into dest by check.ts's walk: an inside link becomes what it points at, only a real .git folder
// at the root is left out, and an outside link, a loop, a dangling link or a special file refuses the copy.
// Folders are made 0700 and files 0600. With limits, the copy stops as soon as it passes them, counted as
// checkFolder counts them. Used by install and by the importer's staging copy.
export async function copyIn(fromDir: string, dest: string, importedDir: string, limits?: { maxFiles: number; maxBytes: number }): Promise<void> {
  let root: string;
  try {
    root = await realpath(fromDir);
    if (!(await stat(root)).isDirectory()) throw new Error();
  } catch {
    throw new InstallError("Lobby couldn't read this folder.");
  }
  const isInside = (real: string) => real === root || real.startsWith(root + sep);
  // A folder that holds Lobby's own folder of imports would copy the copy into itself.
  if (isInside(await realpath(importedDir))) throw new InstallError("This is one of Lobby's own folders.");
  await chmod(dest, 0o700);

  const counted = { files: 0, bytes: 0, folders: 0 };
  const countFolder = () => {
    if (limits === undefined) return;
    if (++counted.folders > limits.maxFiles) throw new InstallError(tooManyFiles(limits.maxFiles));
  };
  const countFile = (size: number) => {
    if (limits === undefined) return;
    counted.files++;
    counted.bytes += size;
    if (counted.files > limits.maxFiles) throw new InstallError(tooManyFiles(limits.maxFiles));
    if (counted.bytes > limits.maxBytes) throw new InstallError(tooLarge(limits.maxBytes));
  };

  async function copyFolder(real: string, into: string, rel: string, descent: string[]): Promise<void> {
    const names = (await readdir(real)).sort();
    for (const name of names) {
      const path = join(real, name);
      const out = join(into, name);
      let entry = await lstat(path);
      if (name === ".git" && rel === "" && entry.isDirectory()) continue;
      let from = path;
      if (entry.isSymbolicLink()) {
        try {
          from = await realpath(path);
        } catch {
          throw new InstallError("A link in this folder leads in a loop or nowhere.");
        }
        if (!isInside(from)) throw new InstallError("A link in this folder points outside it.");
        entry = await lstat(from);
        if (entry.isDirectory() && descent.includes(from)) throw new InstallError("A link in this folder leads in a loop or nowhere.");
      }
      const inner = rel === "" ? name : `${rel}/${name}`;
      if (entry.isDirectory()) {
        countFolder();
        await mkdir(out, { mode: 0o700 });
        await chmod(out, 0o700);
        await copyFolder(from, out, inner, [...descent, from]);
      } else if (entry.isFile()) {
        countFile(entry.size);
        await copyFile(from, out);
      } else {
        throw new InstallError("This folder holds something that isn't a file or folder.");
      }
    }
  }

  await copyFolder(root, dest, "", [root]);
}

// Opened without following a link and checked to be a plain file on the open handle, so nothing swapped in after
// the walk looked at it is copied; written new, 0600.
async function copyFile(from: string, to: string): Promise<void> {
  const source = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await source.stat()).isFile()) throw new InstallError("This folder holds something that isn't a file or folder.");
    const target = await open(to, "wx", 0o600);
    try {
      await target.writeFile(await source.readFile());
      await target.chmod(0o600);
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}
