// A folder's `.claude/launch.json` (ADR 0036): the servers a project says it has, in the shape Claude Code writes.
// Only the fields Lobby uses are read; an entry without a name or a program is left out, and a file that cannot be
// read says so in one line, never with what it holds.
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Running } from "./scan";

export interface LaunchServer {
  name: string;
  runtimeExecutable: string;
  runtimeArgs: string[];
  port: number | null;
  cwd: string;                         // relative to the folder; "" for the folder itself
  env: Record<string, string>;
}

const MAX_BYTES = 256 * 1024;
const NAME = /^[^\u0000-\u001f]{1,100}$/;

export async function readLaunch(folder: string): Promise<{ servers: LaunchServer[]; error: string | null }> {
  let text: string;
  try {
    text = await readFile(join(folder, ".claude", "launch.json"), "utf8");
  } catch (error) {
    return { servers: [], error: (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "Its .claude/launch.json couldn't be read." };
  }
  if (text.length > MAX_BYTES) return { servers: [], error: "Its .claude/launch.json is too large to read." };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { servers: [], error: "Its .claude/launch.json isn't valid JSON." };
  }
  const list = (json as { configurations?: unknown })?.configurations;
  if (!Array.isArray(list)) return { servers: [], error: null };
  const servers: LaunchServer[] = [];
  const seen = new Set<string>();
  for (const c of list) {
    const s = parseEntry(c);
    if (s && !seen.has(s.name)) { seen.add(s.name); servers.push(s); }
  }
  return { servers, error: null };
}

function parseEntry(c: unknown): LaunchServer | undefined {
  if (typeof c !== "object" || c === null) return undefined;
  const o = c as Record<string, unknown>;
  if (typeof o.name !== "string" || !NAME.test(o.name)) return undefined;
  if (typeof o.runtimeExecutable !== "string" || o.runtimeExecutable.trim() === "") return undefined;
  const args = Array.isArray(o.runtimeArgs) ? o.runtimeArgs.map(String) : [];
  const port = typeof o.port === "number" && Number.isInteger(o.port) && o.port > 0 && o.port < 65_536 ? o.port : null;
  // A cwd is a folder under the project: no absolute path, and no step up out of it.
  const cwd = typeof o.cwd === "string" && !o.cwd.startsWith("/") && !o.cwd.split(/[\\/]/).includes("..") ? o.cwd : "";
  const env: Record<string, string> = {};
  if (typeof o.env === "object" && o.env !== null) {
    for (const [k, v] of Object.entries(o.env as Record<string, unknown>)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) env[k] = String(v);
  }
  return { name: o.name, runtimeExecutable: o.runtimeExecutable, runtimeArgs: args, port, cwd, env };
}

// Which running tree is which entry of one folder: one Lobby started for it first, or one with a command, anywhere in
// the tree, that runs the entry's program with its arguments; then, for the entries still without one, the same with
// another port in the arguments; then the one on the entry's port. Each tree is given to one entry at most; `used`
// holds the trees already given to an entry elsewhere.
export function assign(running: Running[], folder: string, place: (r: Running) => string | null, servers: LaunchServer[], used = new Set<Running>()): Map<LaunchServer, Running> {
  const match = new Map<LaunchServer, Running>();
  const owns = (r: Running, s: LaunchServer, pass: 0 | 1 | 2): boolean => {
    if (r.started) return r.started.folder === folder && r.started.name === s.name;
    if (place(r) !== folder) return false;
    if ((r.chain ?? [r.command]).some((c) => runs(c, s, pass > 0))) return true;
    return pass === 2 && s.port !== null && r.ports.includes(s.port);
  };
  for (const pass of [0, 1, 2] as const) {
    for (const s of servers) {
      if (match.has(s)) continue;
      const r = running.find((x) => !used.has(x) && owns(x, s, pass));
      if (r) { used.add(r); match.set(s, r); }
    }
  }
  return match;
}

// Whether a command line runs an entry: its program by name, any version or case ("python3" is
// ".../Python.app/Contents/MacOS/Python"), as the first word or the second (an interpreter running it), then the
// entry's arguments together and in order; with otherPort, a number in them may be another, for an entry run once on a
// free port.
export function runs(command: string, s: LaunchServer, otherPort = false): boolean {
  const plain = (w: string) => basename(w).toLowerCase().replace(/[\d.]+$/, "");
  const words = command.trim().split(/\s+/);
  const exe = plain(s.runtimeExecutable);
  const at = words.slice(0, 2).findIndex((w) => plain(w) === exe);
  if (at === -1) return false;
  const rest = words.slice(at + 1);
  const want = s.runtimeArgs.flatMap((a) => a.trim().split(/\s+/)).filter(Boolean);
  const same = (w: string, a: string) => w === a || (otherPort && /^\d{2,5}$/.test(w) && /^\d{2,5}$/.test(a));
  for (let from = 0; from + want.length <= rest.length; from++) {
    if (want.every((a, k) => same(rest[from + k], a))) return true;
  }
  return want.length === 0;
}
