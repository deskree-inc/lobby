// Community without git (ADR 0080): Lobby's public microapps repository, fetched as the archive GitHub serves of its
// default branch, so the Community list, an install from it and an update of an app that came from it need no git
// program. It stands in for git's clone of that one address only: any other address is refused here, and Add from git
// still runs git (git.ts).
//
// The archive is GitHub's gzip tarball from codeload.github.com, the one fixed host, over https, with redirects refused,
// a time limit, and a cap on the bytes downloaded and unpacked. It is unpacked here, never by a tar program: only plain
// files and folders are written, under the folder handed in, each path plain names (no "", ".", "..", backslash, colon or
// control character) below the archive's one top folder. A link is written as a small plain file holding its target,
// as git's core.symlinks=false does; anything else (a device, a hard link) is left out. No attribute, filter or hook
// exists here: the bytes written are the bytes in the archive. The commit is the one git archive names in the archive's
// own header ("comment"), and an archive without one is refused.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { COMMUNITY_REPO } from "../../shared/community";
import { GitError, type GitRunner } from "./git";

// Fixed words, as git.ts's: none holds the address, a path or an error.
export const NOT_DOWNLOADED = "Lobby couldn't download the community apps. Check your connection and try again.";
const NOT_READ = "Lobby couldn't read the community apps' download.";
const NOT_COMMUNITY = "Lobby couldn't find this repository. Check the address, and that it's public.";

export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
export const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
export const MAX_ARCHIVE_FILES = 20_000;
const COMMIT = /^[0-9a-f]{40}$/;
const BLOCK = 512;

type Fetch = (url: string, init: { redirect: "error"; signal: AbortSignal }) => Promise<Response>;

// An address as git would reach it: case, a trailing slash and a trailing .git make no difference.
export const isCommunityRepo = (url: string, repo = COMMUNITY_REPO) => {
  const plain = (u: string) => u.trim().toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "");
  return plain(url) === plain(repo);
};

export function archiveUrl(repo = COMMUNITY_REPO): string {
  const path = new URL(repo).pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  return `https://codeload.github.com${path}/tar.gz/HEAD`;
}

export function communityArchive(deps: { fetch: Fetch; timeoutMs: number; repo?: string }): GitRunner {
  const repo = deps.repo ?? COMMUNITY_REPO;
  return {
    async clone(url, dir) {
      if (!isCommunityRepo(url, repo)) throw new GitError(NOT_COMMUNITY);
      const gz = await download(deps.fetch, archiveUrl(repo), deps.timeoutMs);
      let tar: Buffer;
      try {
        tar = gunzipSync(gz, { maxOutputLength: MAX_UNPACKED_BYTES + MAX_ARCHIVE_FILES * 2 * BLOCK });
      } catch {
        throw new GitError(NOT_READ);
      }
      return unpack(tar, dir);
    },
  };
}

async function download(fetch: Fetch, url: string, timeoutMs: number): Promise<Buffer> {
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok || response.body === null) throw new Error("not ok");
    const length = Number(response.headers.get("content-length") ?? "0");
    if (length > MAX_ARCHIVE_BYTES) throw new Error("too big");
    const parts: Buffer[] = [];
    let total = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ARCHIVE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("too big");
      }
      parts.push(Buffer.from(value));
    }
    return Buffer.concat(parts);
  } catch {
    throw new GitError(NOT_DOWNLOADED);
  }
}

// A path from the archive, below its top folder, as plain names; undefined when it is the top folder itself.
function plainPath(raw: string): string[] | undefined {
  const names = raw.replace(/\/+$/, "").split("/");
  names.shift();
  if (names.length === 0) return undefined;
  for (const name of names) {
    if (name === "" || name === "." || name === ".." || /[\\:\p{Cc}]/u.test(name)) throw new GitError(NOT_READ);
  }
  return names;
}

// Records of a pax header: "<length> <key>=<value>\n", each.
function paxRecords(data: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space < 0) break;
    const length = Number(data.subarray(at, space).toString("ascii"));
    if (!Number.isInteger(length) || length <= 0 || at + length > data.length) throw new GitError(NOT_READ);
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) out.set(record.slice(0, eq), record.slice(eq + 1));
    at += length;
  }
  return out;
}

const text = (block: Buffer, start: number, length: number) => {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? length : end).toString("utf8");
};
const octal = (block: Buffer, start: number, length: number) => {
  const raw = text(block, start, length).trim();
  if (!/^[0-7]*$/.test(raw)) throw new GitError(NOT_READ);
  return raw === "" ? 0 : parseInt(raw, 8);
};

export async function unpack(tar: Buffer, dir: string): Promise<{ commit: string }> {
  let commit: string | undefined;
  let next: Map<string, string> | undefined;   // the next entry's own pax records
  let longName: string | undefined;            // a GNU long name for the next entry
  let files = 0;
  let bytes = 0;
  let at = 0;
  const made = new Set<string>();
  const folder = async (names: string[]) => {
    const path = join(dir, ...names);
    if (made.has(path)) return;
    await mkdir(path, { recursive: true });
    made.add(path);
  };
  while (at + BLOCK <= tar.length) {
    const header = tar.subarray(at, at + BLOCK);
    if (header.every((b) => b === 0)) break;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const start = at + BLOCK;
    if (start + size > tar.length) throw new GitError(NOT_READ);
    const data = tar.subarray(start, start + size);
    at = start + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "g") {
      const sha = paxRecords(data).get("comment");
      if (sha !== undefined) commit = sha;
      continue;
    }
    if (type === "x") {
      next = paxRecords(data);
      continue;
    }
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    const prefix = text(header, 345, 155);
    const name = next?.get("path") ?? longName ?? (prefix === "" ? text(header, 0, 100) : `${prefix}/${text(header, 0, 100)}`);
    const link = next?.get("linkpath") ?? text(header, 157, 100);
    next = undefined;
    longName = undefined;
    const names = plainPath(name);
    if (names === undefined) continue;
    if (++files > MAX_ARCHIVE_FILES) throw new GitError(NOT_READ);
    if (type === "5") {
      await folder(names);
    } else if (type === "0" || type === "\0" || type === "7" || type === "2") {
      const content = type === "2" ? Buffer.from(link, "utf8") : data;
      bytes += content.length;
      if (bytes > MAX_UNPACKED_BYTES) throw new GitError(NOT_READ);
      await folder(names.slice(0, -1));
      // "wx": a path written twice, or through a folder that is a file, fails rather than replaces.
      await writeFile(join(dir, ...names), content, { flag: "wx" }).catch(() => { throw new GitError(NOT_READ); });
    }
    // Any other kind (a hard link, a device, a fifo) is left out.
  }
  if (commit === undefined || !COMMIT.test(commit)) throw new GitError(NOT_READ);
  return { commit };
}
