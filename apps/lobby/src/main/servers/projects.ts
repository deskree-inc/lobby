// Lobby's one list of project folders (ADR 0036): every folder a session of a connected harness ran in, as the hooks
// report it, and, when a harness is connected, the folders its past sessions ran in. For Claude Code that is the
// working folder each session file records: only the start of each file is read, and only its first `"cwd"` field is
// kept. Nothing else from those files is read or kept. Each folder counts as its git repository, with every worktree.
import { open, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { writePrivate } from "../private-file";
import { inside, type Run } from "./scan";

export interface Place { folder: string; branch: string | null; worktree: boolean }
export interface Project { id: string; name: string; places: Place[] }
export interface Projects {
  add(cwd: unknown): void;                                 // a session's folder, from the hooks, checked here
  addPast(claudeDir: string): Promise<void>;               // the folders Claude Code's past sessions ran in
  folders(): string[];                                     // as recorded, in the order first seen
  list(): Promise<Project[]>;                              // grouped by repository, each with its worktrees
}

const FILE = "projects.json";
const HEAD_BYTES = 64 * 1024;                              // how much of a session file is read for its folder
const MAX_FOLDERS = 2_000;
const REPO_TTL_MS = 60_000;

export async function createProjects(opts: { dir: string; home: string; run: Run; now(): number }): Promise<Projects> {
  const { dir, home, run, now } = opts;
  const folders = new Set<string>(await readList(dir));
  let saving: Promise<void> = Promise.resolve();
  let dirty = false;

  const accept = (cwd: unknown): string | undefined => {
    if (typeof cwd !== "string" || !isAbsolute(cwd)) return undefined;
    const folder = normalize(cwd).replace(/\/+$/, "") || "/";
    if (folder === home || !inside(folder, home) || inside(folder, join(home, "Library"))) return undefined;
    return folder;
  };
  const save = () => {
    if (dirty) return;
    dirty = true;
    saving = saving.then(async () => {
      dirty = false;
      await writePrivate(dir, FILE, JSON.stringify({ folders: [...folders] }));
    }).catch(() => undefined);
  };
  const addOne = (cwd: unknown): boolean => {
    const folder = accept(cwd);
    if (folder === undefined || folders.has(folder) || folders.size >= MAX_FOLDERS) return false;
    folders.add(folder);
    return true;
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
      const main = basename(common) === ".git" ? dirname(common) : lines[0];
      const out = await run("/usr/bin/git", ["-C", main, "worktree", "list", "--porcelain"]);
      const places: Place[] = [];
      for (const block of out.split("\n\n")) {
        const path = /^worktree (.+)$/m.exec(block)?.[1];
        const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null;
        if (path && !/^prunable/m.test(block) && (await isDir(path))) places.push({ folder: path, branch, worktree: path !== main });
      }
      v = { root: main, places: places.length > 0 ? places : [{ folder: main, branch: null, worktree: false }] };
    }
    const entry = { at: now(), ...v };
    repoCache.set(folder, entry);
    return entry;
  }

  return {
    add(cwd) {
      if (addOne(cwd)) save();
    },
    async addPast(claudeDir) {
      let changed = false;
      const root = join(claudeDir, "projects");
      let dirs: string[] = [];
      try { dirs = await readdir(root); } catch { return; }
      for (const d of dirs) {
        let files: string[] = [];
        try { files = (await readdir(join(root, d))).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
        // One folder per project folder is enough: every session in it ran from the same place, or a worktree of it.
        for (const f of files) {
          const cwd = await firstCwd(join(root, d, f));
          if (cwd !== undefined) {
            if (addOne(cwd)) changed = true;
            break;
          }
        }
      }
      if (changed) save();
    },
    folders: () => [...folders],
    async list() {
      const repos = new Map<string, { root: string; places: Place[] }>();
      for (const folder of folders) {
        if (!(await isDir(folder))) continue;
        const r = await repoOf(folder);
        repos.set(r.root, r);
      }
      return [...repos.values()].map((r) => ({ id: r.root, name: basename(r.root), places: r.places }));
    },
  };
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

async function readList(dir: string): Promise<string[]> {
  try {
    const json = JSON.parse(await readFile(join(dir, FILE), "utf8")) as { folders?: unknown };
    return Array.isArray(json.folders) ? json.folders.filter((f): f is string => typeof f === "string" && isAbsolute(f)) : [];
  } catch {
    return [];
  }
}

async function isDir(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory(); } catch { return false; }
}
