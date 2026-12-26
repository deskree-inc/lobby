// Which installed microapps have a newer version on Community (ADR 0074). A microapp counts as Community's when it was
// added from git at Lobby's public microapps repository, from the folder a catalog entry names, and the entry has its
// id. Its update is the entry's version when that is newer than the installed one's. Nothing here installs anything:
// the person still updates from the microapp's page, through the ordinary Check for update and its review (ADR 0023), or with
// Update all on the Microapps page, which does the same for each in turn (ADR 0078).
//
// The list is read when the board reads it for the Community tab, and on its own a few minutes after start and every
// few hours after, but only while at least one microapp came from Community: no one else's Lobby clones anything new.
import { COMMUNITY_REPO } from "../../shared/community";
import { isNewer } from "../../shared/version";
import type { Catalog } from "./catalog";
import type { Source } from "./installed";

export interface AppUpdate { id: string; name: string; version: string; to: string }
export interface InstalledApp { id: string; name: string; version: string; source: Source | undefined }

export const FIRST_READ_MS = 3 * 60_000;
export const READ_EVERY_MS = 6 * 60 * 60_000;

// An address as git would reach it: case, a trailing slash and a trailing .git make no difference.
const sameRepo = (a: string, b: string) => {
  const plain = (u: string) => u.trim().toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "");
  return plain(a) === plain(b);
};

export function fromCommunity(source: Source | undefined, repo = COMMUNITY_REPO): source is Extract<Source, { kind: "git" }> {
  return source?.kind === "git" && source.invited !== true && sameRepo(source.url, repo);
}

// The updates a catalog offers for what is installed, in the order installed. A version that needs a newer Lobby than
// this one isn't offered (ADR 0098): the one installed works, and the new one might not.
export function updatesFrom(installed: InstalledApp[], catalog: Catalog, { repo = COMMUNITY_REPO, lobby }: { repo?: string; lobby?: string | undefined } = {}): AppUpdate[] {
  if (!catalog.ok) return [];
  const out: AppUpdate[] = [];
  for (const app of installed) {
    if (!fromCommunity(app.source, repo)) continue;
    const entry = catalog.entries.find((e) => e.id === app.id
      && (app.source as { subfolder?: string }).subfolder?.replace(/\/+$/, "") === e.path.replace(/\/+$/, ""));
    if (entry === undefined || (lobby !== undefined && isNewer(entry.minLobby, lobby))) continue;
    if (isNewer(entry.version, app.version)) out.push({ id: app.id, name: app.name, version: app.version, to: entry.version });
  }
  return out;
}

export interface Timers { after(ms: number, fn: () => void): unknown; every(ms: number, fn: () => void): unknown; clear(handle: unknown): void }

export function createAppUpdates(deps: {
  installed(): InstalledApp[];
  read(): Promise<Catalog>;
  // Whether automatic update checks are on (ADR 0074); off, only the Community tab's own reads count. Left out: on.
  automatic?(): boolean;
  timers: Timers;
  repo?: string;
  lobby?: string;                    // this Lobby's version
}): {
  list(): AppUpdate[];
  updateOf(id: string): string | undefined;
  seen(catalog: Catalog): void;      // a catalog read elsewhere (the Community tab): the list follows it
  installedChanged(): void;          // a microapp installed, updated or removed
  start(): void;
  stop(): void;
  onChange(cb: () => void): () => void;
} {
  const repo = deps.repo ?? COMMUNITY_REPO;
  let last: Catalog | undefined;
  let found: AppUpdate[] = [];
  let handles: unknown[] = [];
  const listeners = new Set<() => void>();

  const key = (list: AppUpdate[]) => list.map((u) => `${u.id}@${u.version}>${u.to}`).join("\n");
  const recompute = () => {
    const next = last === undefined ? [] : updatesFrom(deps.installed(), last, { repo, lobby: deps.lobby });
    if (key(next) === key(found)) return;
    found = next;
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch {
        // one listener failing stops none of the others
      }
    }
  };
  const anyFromCommunity = () => deps.installed().some((a) => fromCommunity(a.source, repo));
  // A failed read keeps what the last good one found: being offline doesn't take a notice away.
  const readNow = () => {
    if (deps.automatic?.() === false || !anyFromCommunity()) return;
    void deps.read().then((catalog) => {
      if (catalog.ok) seen(catalog);
    }, () => undefined);
  };
  function seen(catalog: Catalog): void {
    if (!catalog.ok) return;
    last = catalog;
    recompute();
  }

  return {
    list: () => found.map((u) => ({ ...u })),
    updateOf: (id) => found.find((u) => u.id === id)?.to,
    seen,
    installedChanged: recompute,
    start() {
      if (handles.length > 0) return;
      handles = [deps.timers.after(FIRST_READ_MS, readNow), deps.timers.every(READ_EVERY_MS, readNow)];
    },
    stop() {
      for (const h of handles) deps.timers.clear(h);
      handles = [];
    },
    onChange(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
}
