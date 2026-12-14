// Community apps (ADR 0054): the list of microapps in Lobby's public microapps repository, read for the settings view.
// The repository is fixed here, never taken from a page, a setting or a microapp. It is cloned with the same git rules
// as any import (git.ts), with no login: it is public. Its catalog.json names each microapp's folder; each folder's
// lobby.json gives the name, description, version and permissions shown. The clone is removed once read. Adding one
// is the ordinary Add from git of that address and folder, with its review (ADR 0023): the list grants nothing.
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { GitRunner } from "./git";
import { parseManifest, permissionsOf } from "./manifest";

export const COMMUNITY_REPO = "https://github.com/deskree-inc/lobby-microapps";

export interface CatalogEntry { path: string; id: string; name: string; description: string; version: string; permissions: number }
// A list that can't be read is said in fixed words, never thrown, so the page shows them as they are.
export type Catalog = { ok: true; url: string; entries: CatalogEntry[] } | { ok: false; reason: string };
export interface Community { read(): Promise<Catalog> }

// Fixed words: none holds a path or git's output.
const NOT_READ = "Lobby couldn't reach the community apps. Check your connection and try again.";
const NO_LIST = "The community apps list couldn't be read. Try again later.";

// A catalog or a manifest is a small file; anything bigger is not read.
const MAX_FILE_BYTES = 64 * 1024;
const MAX_ENTRIES = 200;

export function createCommunity(deps: { git: GitRunner; tempDir: string; url?: string }): Community {
  const url = deps.url ?? COMMUNITY_REPO;
  return {
    async read() {
      let dir: string | undefined;
      try {
        try {
          dir = await mkdtemp(join(deps.tempDir, "catalog-"));
          await deps.git.clone(url, dir);
        } catch {
          return { ok: false, reason: NOT_READ };
        }
        const paths = pathsOf(await readJson(join(dir, "catalog.json")));
        if (paths === undefined) return { ok: false, reason: NO_LIST };
        const entries: CatalogEntry[] = [];
        const ids = new Set<string>();
        for (const path of paths) {
          // A folder that isn't a microapp is left off the list, not the whole list.
          const entry = await entryAt(dir, path);
          if (entry === undefined || ids.has(entry.id)) continue;
          ids.add(entry.id);
          entries.push(entry);
        }
        return { ok: true, url, entries };
      } finally {
        if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}

// catalog.json: { "microapps": [{ "path": "rocket/dist" }, ...] }. Other fields are for later (ADR 0054) and ignored.
function pathsOf(json: unknown): string[] | undefined {
  if (typeof json !== "object" || json === null || !Array.isArray((json as { microapps?: unknown }).microapps)) return undefined;
  const out: string[] = [];
  for (const item of (json as { microapps: unknown[] }).microapps.slice(0, MAX_ENTRIES)) {
    const path = typeof item === "object" && item !== null ? (item as { path?: unknown }).path : undefined;
    if (typeof path === "string" && plainSubfolder(path)) out.push(path);
  }
  return out;
}

async function entryAt(root: string, path: string): Promise<CatalogEntry | undefined> {
  // Each step a real folder, never a link, as fetchFromGit walks a subfolder.
  let dir = root;
  for (const name of path.split("/")) {
    dir = join(dir, name);
    if (!(await lstat(dir).then((s) => s.isDirectory(), () => false))) return undefined;
  }
  try {
    const m = parseManifest(await readJson(join(dir, "lobby.json")), dir);
    return { path, id: m.id, name: m.name, description: m.description, version: m.version, permissions: permissionsOf(m).length };
  } catch {
    return undefined;
  }
}

// A plain file of at most MAX_FILE_BYTES, parsed. Anything else is undefined.
async function readJson(path: string): Promise<unknown> {
  try {
    const found = await lstat(path);
    if (!found.isFile() || found.size > MAX_FILE_BYTES) return undefined;
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

// The same rule as git.ts's and importer.ts's.
function plainSubfolder(path: string): boolean {
  return path !== "" && !path.includes("\\") && !path.includes("\0")
    && path.split("/").every((name) => name !== "" && name !== "." && name !== "..");
}
