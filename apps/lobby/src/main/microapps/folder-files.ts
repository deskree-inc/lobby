// window.lobby.folders (ADR 0094): a microapp's page reads and writes files in a folder the person picked for it.
// Only a folder its manifest declares, the person picked, and whose folder:<n> key is on, as FolderGrants.forTask
// gives it, read again at every call so a switch turned off refuses the next one. Writing, moving and trashing also need the
// folder declared and granted with write: true. Every path is relative to that folder, and is resolved on disk at
// each call: a link that leads out of the folder, a hidden name (.git, .env) or a step up (..) is refused. The page
// never learns the folder's path; its reasons name the problem, never a path.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import type { FolderGrants } from "./folders";
import type { Microapp } from "./manifest";

export type FolderResult<T> = { ok: true; value: T } | { ok: false; reason: string };
export interface FolderEntry { name: string; kind: "file" | "folder"; size: number; modified: number }
export interface FolderInfo { index: number; purpose: string; write: boolean; ready: boolean; name: string | null }
export type Encoding = "utf8" | "base64";

export interface FolderFiles {
  list(id: string): FolderResult<FolderInfo[]>;
  entries(id: string, index: unknown, dir: unknown): Promise<FolderResult<FolderEntry[]>>;
  read(id: string, index: unknown, path: unknown, opts: unknown): Promise<FolderResult<string>>;
  write(id: string, index: unknown, path: unknown, data: unknown, opts: unknown): Promise<FolderResult<null>>;
  trash(id: string, index: unknown, path: unknown): Promise<FolderResult<null>>;
  move(id: string, index: unknown, from: unknown, to: unknown): Promise<FolderResult<null>>;
}

export const MAX_FILE_BYTES = 10 * 1024 * 1024;   // read or written in one call
export const MAX_ENTRIES = 2000;                 // listed by one entries call
const MAX_PATH = 1000;

const NOT_READY = "That folder is not picked, or it is switched off.";
const NOT_WRITABLE = "This microapp may only read that folder.";
const BAD_PATH = "The path is not valid: give a path inside the folder, with no hidden names and no '..'.";
const BAD_OPTIONS = "The options are not valid.";
const BAD_DATA = "The data is not a string in the encoding given.";
const OUTSIDE = "That path leads outside the folder.";
const NOT_FOUND = "There is no file at that path.";
const NOT_A_FOLDER = "There is no folder at that path.";
const TOO_BIG = "The file is larger than 10 MB.";
const NOT_READ = "The file could not be read.";
const NOT_WRITTEN = "The file could not be written.";
const NOT_TRASHED = "The file could not be moved to the Trash.";
const NOT_LISTED = "The folder could not be listed.";
const TAKEN = "A file is already at that path.";
const NOT_MOVED = "The file could not be moved.";

const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** A path relative to the folder, as its segments: forward slashes, no empty, ".", ".." or hidden segment, no backslash
 *  or control character. "" (or undefined, for entries) is the folder itself. */
export function segmentsOf(path: unknown, allowTop: boolean): string[] | undefined {
  if (path === undefined && allowTop) return [];
  if (typeof path !== "string" || path.length > MAX_PATH) return undefined;
  if (path === "") return allowTop ? [] : undefined;
  // Control characters and backslashes are never part of a name the page means.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path) || path.startsWith("/")) return undefined;
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p.startsWith(".") || p.length > 255)) return undefined;
  return parts;
}

function encodingOf(opts: unknown): Encoding | undefined {
  if (opts === undefined) return "utf8";
  if (typeof opts !== "object" || opts === null || Array.isArray(opts)) return undefined;
  const { encoding } = opts as { encoding?: unknown };
  if (encoding === undefined) return "utf8";
  return encoding === "utf8" || encoding === "base64" ? encoding : undefined;
}

const inside = (root: string, real: string) => real === root || real.startsWith(root + sep);

export function folderFiles(deps: {
  folders: Pick<FolderGrants, "forTask">;
  manifestOf(id: string): Microapp | undefined;
  trashItem(path: string): Promise<void>;
}): FolderFiles {
  const { folders } = deps;

  // The folder's real path, read again at each call: chosen, its key on, still there, not Lobby's own.
  function rootOf(id: string, index: unknown, writing: boolean): FolderResult<string> {
    if (!Number.isInteger(index)) return no(NOT_READY);
    const granted = folders.forTask(id).find((f) => f.index === index);
    if (!granted) return no(NOT_READY);
    if (writing && !granted.write) return no(NOT_WRITABLE);
    return { ok: true, value: granted.path };
  }

  // The real path of an existing file or folder at parts, which must stay inside root once every link is followed.
  async function existing(root: string, parts: string[]): Promise<FolderResult<string>> {
    let real: string;
    try {
      real = await realpath(join(root, ...parts));
    } catch {
      return no(NOT_FOUND);
    }
    return inside(root, real) ? { ok: true, value: real } : no(OUTSIDE);
  }

  // Makes each missing folder of parts one at a time, checking each existing one stays inside root, so a link inside
  // the folder never leads a write outside it. Returns the real path of the last.
  async function folderFor(root: string, parts: string[]): Promise<FolderResult<string>> {
    let at = root;
    for (const part of parts) {
      const next = join(at, part);
      try {
        const real = await realpath(next);
        if (!inside(root, real)) return no(OUTSIDE);
        if (!(await stat(real)).isDirectory()) return no(NOT_A_FOLDER);
        at = real;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return no(NOT_WRITTEN);
        try {
          await mkdir(next);
        } catch {
          return no(NOT_WRITTEN);
        }
        at = next;
      }
    }
    return { ok: true, value: at };
  }

  return {
    list(id) {
      const asks = deps.manifestOf(id)?.folders ?? [];
      const ready = new Map(folders.forTask(id).map((f) => [f.index, f]));
      return {
        ok: true,
        value: asks.map((ask, index) => {
          const granted = ready.get(index);
          // The folder's own name, so the page can say where it saves; never the path above it.
          return { index, purpose: ask.purpose, write: ask.write, ready: granted !== undefined, name: granted ? basename(granted.path) : null };
        }),
      };
    },

    async entries(id, index, dir) {
      const root = rootOf(id, index, false);
      if (!root.ok) return root;
      const parts = segmentsOf(dir, true);
      if (!parts) return no(BAD_PATH);
      const at = await existing(root.value, parts);
      if (!at.ok) return at.reason === NOT_FOUND ? no(NOT_A_FOLDER) : at;
      try {
        if (!(await stat(at.value)).isDirectory()) return no(NOT_A_FOLDER);
        const names = (await readdir(at.value)).filter((n) => !n.startsWith(".")).sort().slice(0, MAX_ENTRIES);
        const out: FolderEntry[] = [];
        for (const name of names) {
          // lstat: a link is listed as neither, since following it may lead outside.
          const s = await lstat(join(at.value, name)).catch(() => undefined);
          if (!s || !(s.isFile() || s.isDirectory())) continue;
          out.push({ name, kind: s.isDirectory() ? "folder" : "file", size: s.isFile() ? s.size : 0, modified: Math.round(s.mtimeMs) });
        }
        return { ok: true, value: out };
      } catch {
        return no(NOT_LISTED);
      }
    },

    async read(id, index, path, opts) {
      const root = rootOf(id, index, false);
      if (!root.ok) return root;
      const parts = segmentsOf(path, false);
      if (!parts) return no(BAD_PATH);
      const encoding = encodingOf(opts);
      if (!encoding) return no(BAD_OPTIONS);
      const at = await existing(root.value, parts);
      if (!at.ok) return at;
      try {
        const s = await stat(at.value);
        if (!s.isFile()) return no(NOT_FOUND);
        if (s.size > MAX_FILE_BYTES) return no(TOO_BIG);
        return { ok: true, value: (await readFile(at.value)).toString(encoding) };
      } catch {
        return no(NOT_READ);
      }
    },

    async write(id, index, path, data, opts) {
      const root = rootOf(id, index, true);
      if (!root.ok) return root;
      const parts = segmentsOf(path, false);
      if (!parts) return no(BAD_PATH);
      const encoding = encodingOf(opts);
      if (!encoding) return no(BAD_OPTIONS);
      if (typeof data !== "string" || (encoding === "base64" && !/^[A-Za-z0-9+/]*={0,2}$/.test(data))) return no(BAD_DATA);
      const bytes = Buffer.from(data, encoding);
      if (bytes.length > MAX_FILE_BYTES) return no(TOO_BIG);
      const dir = await folderFor(root.value, parts.slice(0, -1));
      if (!dir.ok) return dir;
      const target = join(dir.value, parts[parts.length - 1]!);
      // A link or a folder in the file's place is never written through or over.
      const there = await lstat(target).catch(() => undefined);
      if (there && !there.isFile()) return no(there.isSymbolicLink() ? OUTSIDE : NOT_WRITTEN);
      // A temp file beside it, renamed over it, so a reader never sees half a file. Its name is hidden, so entries
      // never lists it.
      const temp = join(dir.value, `.${parts[parts.length - 1]}.${randomBytes(6).toString("hex")}.tmp`);
      try {
        const handle = await open(temp, "wx", there ? there.mode & 0o777 : 0o644);
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        // Checked again just before: the switch may have been turned off while the file was written.
        if (!rootOf(id, index, true).ok) {
          await rm(temp, { force: true });
          return no(NOT_READY);
        }
        await rename(temp, target);
        return { ok: true, value: null };
      } catch {
        await rm(temp, { force: true });
        return no(NOT_WRITTEN);
      }
    },

    async trash(id, index, path) {
      const root = rootOf(id, index, true);
      if (!root.ok) return root;
      const parts = segmentsOf(path, false);
      if (!parts) return no(BAD_PATH);
      // The entry itself, not where a link leads: trashing a link trashes the link.
      const target = join(root.value, ...parts);
      const parent = await existing(root.value, parts.slice(0, -1));
      if (!parent.ok) return parent.reason === NOT_FOUND ? no(NOT_FOUND) : parent;
      const s = await lstat(join(parent.value, parts[parts.length - 1]!)).catch(() => undefined);
      if (!s || !s.isFile()) return no(NOT_FOUND);
      try {
        await deps.trashItem(join(parent.value, basename(target)));
        return { ok: true, value: null };
      } catch {
        return no(NOT_TRASHED);
      }
    },

    async move(id, index, from, to) {
      const root = rootOf(id, index, true);
      if (!root.ok) return root;
      const src = segmentsOf(from, false), dst = segmentsOf(to, false);
      if (!src || !dst) return no(BAD_PATH);
      // The file itself, never where a link leads, and only a file.
      const parent = await existing(root.value, src.slice(0, -1));
      if (!parent.ok) return parent.reason === NOT_FOUND ? no(NOT_FOUND) : parent;
      const source = join(parent.value, src[src.length - 1]!);
      const s = await lstat(source).catch(() => undefined);
      if (!s || !s.isFile()) return no(NOT_FOUND);
      const dir = await folderFor(root.value, dst.slice(0, -1));
      if (!dir.ok) return dir;
      const target = join(dir.value, dst[dst.length - 1]!);
      // Never over another file; the same file under another case of its name (on a case-blind disk) is not another.
      const there = await lstat(target).catch(() => undefined);
      if (there && !(there.ino === s.ino && there.dev === s.dev)) return no(TAKEN);
      if (!rootOf(id, index, true).ok) return no(NOT_READY);
      try {
        await rename(source, target);
        return { ok: true, value: null };
      } catch {
        return no(NOT_MOVED);
      }
    },
  };
}
