// Lobby's one list of project folders (ADRs 0036 and 0040): every folder a session ran in, as the hooks report it, and
// the folders Claude Code's and Codex's past sessions ran in, connected or not, read again at most once a minute when
// the list is asked for. That is the working folder each session file records: only the start of each file is read,
// and only its first `"cwd"` field is kept. Nothing else from those files is read or kept. Each folder counts as its
// git repository, with every worktree. Each folder also keeps which agents ran there (ADR 0058): the harness a hook
// names, or the agent whose session files named it.
import { open, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { writePrivate } from "../private-file";
import { HARNESS_IDS } from "../../shared/harness-ids";
import type { HarnessId } from "../../shared/types";
import { inside, type Run } from "./scan";

export interface Place { folder: string; branch: string | null; worktree: boolean }
// harnesses: the agents that ran in any of its places, in a fixed order.
export interface Project { id: string; name: string; places: Place[]; harnesses: HarnessId[] }
export interface Projects {
  add(cwd: unknown, harness?: HarnessId): void;            // a session's folder, from the hooks, checked here
  addPast(claudeDir: string): Promise<void>;               // the folders Claude Code's past sessions ran in
  addCodex(codexDir: string): Promise<void>;               // the folders Codex's past sessions ran in
  folders(): string[];                                     // as recorded, in the order first seen
  list(): Promise<Project[]>;                              // grouped by repository, each with its worktrees
  saved(): Promise<void>;                                  // resolves once no save of the list is queued or running
}

const FILE = "projects.json";
const HEAD_BYTES = 64 * 1024;                              // how much of a session file is read for its folder
const MAX_FOLDERS = 2_000;
const REPO_TTL_MS = 60_000;
const PAST_TTL_MS = 60_000;

// Windows takes a path's two cases as one, and an agent can write the drive "c:" where git writes "C:".
const sameAs = (path: string) => (sep === "\\" ? path.toLowerCase() : path);

// past: the agents' own folders whose session files list() reads, ~/.claude and ~/.codex as a rule.
export async function createProjects(opts: { dir: string; home: string; run: Run; now(): number; past?: { claude: string[]; codex: string[] } }): Promise<Projects> {
  const { dir, home, run, now } = opts;
  const readFiles = new Set<string>();                     // session files already read, this run
  let pastAt = -Infinity;
  const kept = await readList(dir);
  const folders = new Set<string>(kept.folders);
  const agents = new Map<string, Set<HarnessId>>(kept.agents);
  let saving: Promise<void> = Promise.resolve();
  let dirty = false;

  const accept = (cwd: unknown): string | undefined => {
    if (typeof cwd !== "string" || !isAbsolute(cwd)) return undefined;
    // A trailing separator goes (a backslash too on Windows, where normalize writes "/" as one), but never the root's own.
    const folder = normalize(cwd).replace(sep === "\\" ? /(?<=[^:\\])\\+$/ : /\/+$/, "") || "/";
    const at = sameAs(folder), top = sameAs(home);
    if (at === top || !inside(at, top) || inside(at, sameAs(join(home, sep === "\\" ? "AppData" : "Library")))) return undefined;
    return folder;
  };
  const save = () => {
    if (dirty) return;
    dirty = true;
    saving = saving.then(async () => {
      dirty = false;
      const byFolder = Object.fromEntries([...agents].filter(([f]) => folders.has(f)).map(([f, set]) => [f, [...set]]));
      await writePrivate(dir, FILE, JSON.stringify({ folders: [...folders], agents: byFolder }));
    }).catch(() => undefined);
  };
  // True when the list or a folder's agents changed. An agent is kept only for a folder on the list.
  const addOne = (cwd: unknown, harness?: HarnessId): boolean => {
    const folder = accept(cwd);
    if (folder === undefined) return false;
    let changed = false;
    if (!folders.has(folder)) {
      if (folders.size >= MAX_FOLDERS) return false;
      folders.add(folder);
      changed = true;
    }
    if (harness !== undefined && HARNESS_IDS.includes(harness)) {
      const set = agents.get(folder) ?? new Set<HarnessId>();
      if (!set.has(harness)) {
        set.add(harness);
        agents.set(folder, set);
        changed = true;
      }
    }
    return changed;
  };

  // A folder's repository and its worktrees, asked of git once a minute at most.
  const repoCache = new Map<string, { at: number; root: string; places: Place[] }>();
  async function repoOf(folder: string): Promise<{ root: string; places: Place[] }> {
    const hit = repoCache.get(folder);
    if (hit && now() - hit.at < REPO_TTL_MS) return hit;
    const lines = (await run("/usr/bin/git", ["-C", folder, "rev-parse", "--show-toplevel", "--git-common-dir"])).trim().split("\n");
    let v = { root: folder, places: [{ folder, branch: null as string | null, worktree: false }] };
    if (lines.length === 2 && lines[0]) {
      const common = resolve(folder, lines[1]);
      // (git on Windows writes every path with "/", and a session's folder has "\\": normalize makes them one)
      const main = basename(common) === ".git" ? dirname(common) : normalize(lines[0]);
      const out = await run("/usr/bin/git", ["-C", main, "worktree", "list", "--porcelain"]);
      const places: Place[] = [];
      for (const block of out.split("\n\n")) {
        const named = /^worktree (.+)$/m.exec(block)?.[1];
        const path = named && normalize(named);
        const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null;
        if (path && !/^prunable/m.test(block) && (await isDir(path))) places.push({ folder: path, branch, worktree: sameAs(path) !== sameAs(main) });
      }
      v = { root: main, places: places.length > 0 ? places : [{ folder: main, branch: null, worktree: false }] };
    }
    const entry = { at: now(), ...v };
    repoCache.set(folder, entry);
    return entry;
  }

  const self: Projects = {
    add(cwd, harness) {
      if (addOne(cwd, harness)) save();
    },
    async addPast(claudeDir) {
      let changed = false;
      const root = join(claudeDir, "projects");
      let dirs: string[] = [];
      try { dirs = await readdir(root); } catch { return; }
      for (const d of dirs) {
        if (readFiles.has(join(root, d))) continue;
        let files: string[] = [];
        try { files = (await readdir(join(root, d))).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
        // One folder per project folder is enough: every session in it ran from the same place, or a worktree of it.
        for (const f of files) {
          const cwd = await firstCwd(join(root, d, f));
          if (cwd !== undefined) {
            if (addOne(cwd, "claude-code")) changed = true;
            readFiles.add(join(root, d));
            break;
          }
        }
      }
      if (changed) save();
    },
    // Codex keeps a file per session in sessions/<year>/<month>/<day>/; each is read once.
    async addCodex(codexDir) {
      let changed = false;
      const root = join(codexDir, "sessions");
      for (const y of await names(root)) for (const m of await names(join(root, y))) for (const d of await names(join(root, y, m))) {
        for (const f of await names(join(root, y, m, d))) {
          const file = join(root, y, m, d, f);
          if (!f.endsWith(".jsonl") || readFiles.has(file)) continue;
          readFiles.add(file);
          if (addOne(await firstCwd(file), "codex")) changed = true;
        }
      }
      if (changed) save();
    },
    folders: () => [...folders],
    async list() {
      if (opts.past && now() - pastAt >= PAST_TTL_MS) {
        pastAt = now();
        for (const c of opts.past.claude) await self.addPast(c);
        for (const c of opts.past.codex) await self.addCodex(c);
      }
      const repos = new Map<string, { root: string; places: Place[]; ran: Set<HarnessId> }>();
      for (const folder of folders) {
        if (!(await isDir(folder))) continue;
        const r = await repoOf(folder);
        const seen = repos.get(sameAs(r.root));
        const ran = seen?.ran ?? new Set<HarnessId>();
        for (const h of agents.get(folder) ?? []) ran.add(h);
        repos.set(sameAs(r.root), { ...(seen ?? r), ran });
      }
      return [...repos.values()].map((r) => ({ id: r.root, name: basename(r.root), places: r.places,
        harnesses: HARNESS_IDS.filter((h) => r.ran.has(h)) }));
    },
    // A save queued while the last one was awaited replaces `saving`, so wait again until it stays the same.
    async saved() {
      let s: Promise<void>;
      do { s = saving; await s; } while (s !== saving);
    },
  };
  return self;
}

// The first `"cwd":"..."` in the start of a session file, as a JSON string, or undefined.
async function firstCwd(file: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(file, "r");
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buf, 0, HEAD_BYTES, 0);
    const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(buf.subarray(0, bytesRead).toString("utf8"));
    if (!m) return undefined;
    const value: unknown = JSON.parse(m[1]);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readList(dir: string): Promise<{ folders: string[]; agents: [string, Set<HarnessId>][] }> {
  try {
    const json = JSON.parse(await readFile(join(dir, FILE), "utf8")) as { folders?: unknown; agents?: unknown };
    const folders = Array.isArray(json.folders) ? json.folders.filter((f): f is string => typeof f === "string" && isAbsolute(f)) : [];
    const raw = json.agents !== null && typeof json.agents === "object" && !Array.isArray(json.agents) ? json.agents as Record<string, unknown> : {};
    const agents = folders.flatMap((f): [string, Set<HarnessId>][] => {
      const list = Object.hasOwn(raw, f) && Array.isArray(raw[f]) ? (raw[f] as unknown[]) : [];
      const set = new Set(HARNESS_IDS.filter((h) => list.includes(h)));
      return set.size > 0 ? [[f, set]] : [];
    });
    return { folders, agents };
  } catch {
    return { folders: [], agents: [] };
  }
}

async function isDir(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory(); } catch { return false; }
}

async function names(folder: string): Promise<string[]> {
  try { return await readdir(folder); } catch { return []; }
}
