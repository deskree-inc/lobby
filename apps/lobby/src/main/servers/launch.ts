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

// Which running tree is which entry of one folder: one Lobby started for it first, then one whose command holds the
// entry's program and arguments, then, for the entries still without one, the one on the entry's port. Each tree is
// given to one entry at most; `used` holds the trees already given to an entry elsewhere.
export function assign(running: Running[], folder: string, place: (r: Running) => string | null, servers: LaunchServer[], used = new Set<Running>()): Map<LaunchServer, Running> {
  const match = new Map<LaunchServer, Running>();
  const owns = (r: Running, s: LaunchServer, strict: boolean): boolean => {
    if (r.started) return r.started.folder === folder && r.started.name === s.name;
    if (place(r) !== folder) return false;
    const exe = basename(s.runtimeExecutable);
    const args = s.runtimeArgs.join(" ");
    if (r.command.includes(exe) && (!args || r.command.includes(args))) return true;
    return !strict && s.port !== null && r.ports.includes(s.port);
  };
  for (const strict of [true, false]) {
    for (const s of servers) {
      if (match.has(s)) continue;
      const r = running.find((x) => !used.has(x) && owns(x, s, strict));
      if (r) { used.add(r); match.set(s, r); }
    }
  }
  return match;
}
