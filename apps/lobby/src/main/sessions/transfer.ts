// A guest without the host's copy of the microapp (decision 8). prepareJoin gets that copy to the normal import review and
// never installs, grants or runs anything itself: from the invitation's git source when it names one, otherwise from the
// host's Lobby, which sends the folder through the session. The stream is the folder's files in folderDigest's path order,
// each as a 4-byte big-endian path length, the path's UTF-8 bytes, an 8-byte big-endian content length and the content,
// then a 4-byte zero as the end marker. Its length prefixes let the guest's side check every limit at each header, before
// any of that entry's bytes are written. Every reason is fixed words that hold no path and no byte that arrived.
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { Importer, Staged } from "../microapps/importer";
import type { InstalledMicroapps } from "../microapps/installed";
import type { Invitation } from "./invitation";

export type JoinStep =
  | { step: "ready" }                                         // installed at the host's version
  | { step: "review"; staged: Staged }                        // approve it the normal way, then join again
  | { step: "refused"; reason: string };
export type FetchFromHost = (invitation: Invitation, intoDir: string) => Promise<{ ok: true } | { ok: false; reason: string }>;

const CHUNK_BYTES = 32_768;
const MAX_PATH_BYTES = 4_096;
const PATH_LENGTH_BYTES = 4;
const CONTENT_LENGTH_BYTES = 8;

const NO_DIGEST = "Lobby could not read that microapp's files.";
const NOT_UPDATABLE = "Your copy of this microapp cannot be updated from a session.";
const NOT_NAMED = "What arrived is not the microapp this invitation names.";
const NOT_FETCHED = "The microapp could not be fetched from the host.";
const NOT_PLAIN = "A microapp folder can hold only files and folders.";
const CHANGED = "A file of the microapp changed while it was sent.";
// copyIn's own sentences, so a folder over the limits is refused in the same words however it arrives.
const TOO_MANY = "The folder holds more files than the limit allows.";
const TOO_BIG = "The folder holds more bytes than the limit allows.";
const BAD_PATH = "The folder that arrived holds a path that is not a plain relative path.";
const TWICE = "The folder that arrived holds the same path twice.";
const THROUGH_FILE = "The folder that arrived holds a path that runs through a file.";
const AFTER_END = "Something arrived after the end of the folder.";
const NOT_WRITTEN = "The folder that arrived could not be written.";

const refused = (reason: string): JoinStep => ({ step: "refused", reason });

export async function prepareJoin(deps: { installed: InstalledMicroapps; importer: Importer; digestOf(id: string): Promise<string>;
  fetch: FetchFromHost; stagingDir: string }, invitation: Invitation): Promise<JoinStep> {
  const { id, digest } = invitation.microapp;
  let updates: string | undefined;
  if (deps.installed.get(id) !== undefined) {
    let mine: string;
    try {
      mine = await deps.digestOf(id);
    } catch {
      return refused(NO_DIGEST);
    }
    if (mine === digest) return { step: "ready" };
    // Only an imported copy is updated by import: a shipped one never is, and a draft is updated from its draft folder.
    const kind = deps.installed.sourceOf(id)?.kind;
    if (kind !== "folder" && kind !== "git" && kind !== "session") return refused(NOT_UPDATABLE);
    updates = id;
  }
  const opts = updates === undefined ? undefined : { updates };

  let staged: Staged;
  const from = invitation.microapp.from;
  if (from !== undefined) {
    // Recorded as invited, so neither this fetch nor a later Update uses the person's GitHub login (ADR 0050).
    staged = await deps.importer.stageGit(from.git, from.subfolder, { ...opts, invited: true });
  } else {
    let dir: string;
    try {
      await mkdir(deps.stagingDir, { recursive: true, mode: 0o700 });
      dir = await mkdtemp(join(deps.stagingDir, "session-"));
    } catch {
      return refused(NOT_FETCHED);
    }
    // The review keeps its own copy, so what arrived goes whatever came of it.
    try {
      let fetched: Awaited<ReturnType<FetchFromHost>>;
      try {
        fetched = await deps.fetch(invitation, dir);
      } catch {
        return refused(NOT_FETCHED);
      }
      if (!fetched.ok) return refused(fetched.reason);
      staged = await deps.importer.stageFolder(dir, { kind: "session", digest }, opts);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  if (staged.refusal !== undefined) return refused(staged.refusal);
  // The id is checked too, so an invitation cannot name one microapp and bring another with the digest it gives.
  if (staged.id !== id || (await deps.importer.stagedDigest(staged.token)) !== digest) {
    await deps.importer.discard(staged.token);
    return refused(NOT_NAMED);
  }
  return { step: "review", staged };
}

// The relative paths of every file under dir, walked as folderDigest walks it, as UTF-8 bytes in its order.
async function filesOf(dir: string, prefix: string, into: Buffer[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await filesOf(join(dir, entry.name), path, into);
    else if (entry.isFile()) into.push(Buffer.from(path, "utf8"));
    else throw new Error(NOT_PLAIN);
  }
}

// The host's side: the folder as one stream, in chunks of at most 32 KB, each sent before the next is made.
export async function sendFolder(dir: string, send: (chunk: Uint8Array) => Promise<void>): Promise<void> {
  const paths: Buffer[] = [];
  await filesOf(dir, "", paths);
  paths.sort(Buffer.compare);
  let chunk = new Uint8Array(CHUNK_BYTES);
  let used = 0;
  const flush = async () => {
    const full = chunk.subarray(0, used);
    chunk = new Uint8Array(CHUNK_BYTES);
    used = 0;
    await send(full);
  };
  const put = async (bytes: Uint8Array) => {
    for (let at = 0; at < bytes.length;) {
      const n = Math.min(bytes.length - at, CHUNK_BYTES - used);
      chunk.set(bytes.subarray(at, at + n), used);
      used += n;
      at += n;
      if (used === CHUNK_BYTES) await flush();
    }
  };

  for (const path of paths) {
    // Opened without following a link and checked to be a plain file on the open handle.
    const file = await open(join(dir, path.toString("utf8")), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Error(NOT_PLAIN);
      const size = info.size;
      const head = Buffer.alloc(PATH_LENGTH_BYTES + path.length + CONTENT_LENGTH_BYTES);
      head.writeUInt32BE(path.length, 0);
      path.copy(head, PATH_LENGTH_BYTES);
      head.writeBigUInt64BE(BigInt(size), PATH_LENGTH_BYTES + path.length);
      await put(head);
      // Read straight into the chunk, so no more than one chunk is held.
      for (let left = size; left > 0;) {
        const want = Math.min(left, CHUNK_BYTES - used);
        const { bytesRead } = await file.read(chunk, used, want, null);
        if (bytesRead === 0) throw new Error(CHANGED);
        used += bytesRead;
        left -= bytesRead;
        if (used === CHUNK_BYTES) await flush();
      }
    } finally {
      await file.close();
    }
  }
  await put(new Uint8Array(PATH_LENGTH_BYTES));
  if (used > 0) await flush();
}

// The rule of plainSubfolder in importer.ts: not empty, no empty, `.` or `..` name, no leading `/`, no backslash, no NUL.
function plainPath(path: string): boolean {
  return path !== "" && !path.includes("\\") && !path.includes("\0")
    && path.split("/").every((name) => name !== "" && name !== "." && name !== "..");
}

// The guest's side: the stream written into intoDir as it arrives, with the import limits counted as copyIn counts them.
// Only the header being read and the chunk being written are held. Writes are taken one at a time, in the order given.
export function receiveFolder(intoDir: string, limits: { maxFiles: number; maxBytes: number }): {
  write(chunk: Uint8Array): Promise<{ ok: true; done: boolean } | { ok: false; reason: string }>;
} {
  type Result = { ok: true; done: boolean } | { ok: false; reason: string };
  const counted = { files: 0, folders: 0, bytes: 0 };
  // What the next bytes are: a header part being gathered, a file's content, or nothing more.
  let reading: "path-length" | "path" | "content-length" | "content" | "done" = "path-length";
  let header = Buffer.alloc(PATH_LENGTH_BYTES);
  let have = 0;
  let path = "";
  let file: FileHandle | undefined;
  let left = 0;
  let failed: string | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const fail = async (reason: string): Promise<Result> => {
    failed = reason;
    await file?.close().catch(() => undefined);
    file = undefined;
    return { ok: false, reason };
  };
  const expect = (bytes: number) => {
    header = Buffer.alloc(bytes);
    have = 0;
  };

  // The folders a path needs, made 0700, counted against the limit before any is made. undefined when all are made.
  async function folders(names: string[]): Promise<string | undefined> {
    const missing: string[] = [];
    for (let i = 1; i < names.length; i++) {
      const at = join(intoDir, ...names.slice(0, i));
      let isFolder: boolean | undefined;
      try {
        isFolder = (await lstat(at)).isDirectory();
      } catch {
        isFolder = undefined;
      }
      if (isFolder === false) return THROUGH_FILE;
      if (isFolder === undefined) missing.push(at);
    }
    if (counted.folders + missing.length > limits.maxFiles) return TOO_MANY;
    for (const at of missing) {
      await mkdir(at, { mode: 0o700 });
      counted.folders++;
    }
    return undefined;
  }

  // A whole header has arrived: every check passes before the file is made.
  async function begin(length: bigint): Promise<string | undefined> {
    if (counted.files + 1 > limits.maxFiles) return TOO_MANY;
    if (length > BigInt(limits.maxBytes - counted.bytes)) return TOO_BIG;
    const names = path.split("/");
    const problem = await folders(names);
    if (problem !== undefined) return problem;
    try {
      file = await open(join(intoDir, ...names), "wx", 0o600);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return code === "EEXIST" || code === "EISDIR" ? TWICE : code === "ENOTDIR" ? THROUGH_FILE : NOT_WRITTEN;
    }
    counted.files++;
    counted.bytes += Number(length);
    left = Number(length);
    if (left === 0) await finish();
    return undefined;
  }

  async function finish(): Promise<void> {
    const done = file!;
    file = undefined;
    await done.close();
    reading = "path-length";
    expect(PATH_LENGTH_BYTES);
  }

  async function take(chunk: Uint8Array): Promise<Result> {
    if (failed !== undefined) return { ok: false, reason: failed };
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    try {
      for (let at = 0; at < bytes.length;) {
        if (reading === "done") return await fail(AFTER_END);
        if (reading === "content") {
          const n = Math.min(left, bytes.length - at);
          for (let written = 0; written < n;) written += (await file!.write(bytes, at + written, n - written)).bytesWritten;
          at += n;
          left -= n;
          if (left === 0) await finish();
          continue;
        }
        const n = Math.min(header.length - have, bytes.length - at);
        bytes.copy(header, have, at, at + n);
        have += n;
        at += n;
        if (have < header.length) continue;
        if (reading === "path-length") {
          const length = header.readUInt32BE(0);
          if (length === 0) {
            reading = "done";
            continue;
          }
          if (length > MAX_PATH_BYTES) return await fail(BAD_PATH);
          reading = "path";
          expect(length);
        } else if (reading === "path") {
          try {
            path = new TextDecoder("utf-8", { fatal: true }).decode(header);
          } catch {
            return await fail(BAD_PATH);
          }
          if (!plainPath(path)) return await fail(BAD_PATH);
          reading = "content-length";
          expect(CONTENT_LENGTH_BYTES);
        } else {
          reading = "content";
          const problem = await begin(header.readBigUInt64BE(0));
          if (problem !== undefined) return await fail(problem);
        }
      }
    } catch {
      return await fail(NOT_WRITTEN);
    }
    return { ok: true, done: reading === "done" };
  }

  return {
    write(chunk) {
      const result = queue.then(() => take(chunk));
      queue = result;
      return result;
    },
  };
}
