// Starting and stopping a server (ADR 0036). A server is started from its `launch.json` entry alone: its program, its
// arguments and its environment, in its folder, detached in a process group of its own so it outlives Lobby, with its
// output in a log in Lobby's own folder. The loader and runtime variables in the entry's environment (DYLD_*, LD_*,
// NODE_OPTIONS and the like) are dropped first, since they change what an otherwise harmless program loads. Lobby notes what it started, so the scan knows it after a restart. Stopping
// sends SIGTERM to the whole tree, then SIGKILL to what is left after 3 s, and never reaches Lobby or anything above it.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import { connect } from "node:net";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { writePrivate } from "../private-file";
import type { LaunchServer } from "./launch";
import type { Running, Started } from "./scan";

const STARTED = "started.json";
const WAIT_MS = 60_000;
const POLL_MS = 300;
const STOP_GRACE_MS = 3_000;

// Something answers on this port on loopback, IPv4 or IPv6 (a dev server may take either as localhost).
export async function answers(port: number): Promise<boolean> {
  const on = (host: string) => new Promise<boolean>((ok) => {
    const c = connect({ host, port }, () => { c.destroy(); ok(true); });
    c.on("error", () => ok(false));
    c.setTimeout(400, () => { c.destroy(); ok(false); });
  });
  return (await on("127.0.0.1")) || on("::1");
}

export async function freePort(from: number): Promise<number | null> {
  for (let p = from + 1; p < Math.min(from + 200, 65_536); p++) if (!(await answers(p))) return p;
  return null;
}

export async function readStarted(dir: string): Promise<Record<string, Started>> {
  try {
    const json = JSON.parse(await readFile(join(dir, STARTED), "utf8")) as Record<string, unknown>;
    const out: Record<string, Started> = {};
    for (const [pid, v] of Object.entries(json)) {
      const s = v as Partial<Started>;
      if (/^\d+$/.test(pid) && typeof s?.folder === "string" && typeof s.name === "string" && typeof s.at === "number") {
        out[pid] = { folder: s.folder, name: s.name, at: s.at, port: typeof s.port === "number" ? s.port : null };
      }
    }
    return out;
  } catch {
    return {};
  }
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// The program, from a launch.json entry: a path is taken in the server's folder, a bare name is looked for on the
// person's PATH and then where it is usually installed, since an app opened from the Dock has a short PATH.
export async function findProgram(name: string, cwd: string, pathDirs: string[]): Promise<string | null> {
  const isFile = async (p: string) => { try { return (await stat(p)).isFile(); } catch { return false; } };
  if (name.includes("/")) {
    const p = isAbsolute(name) ? name : resolve(cwd, name);
    return (await isFile(p)) ? p : null;
  }
  for (const d of pathDirs) {
    if (!d) continue;
    const p = join(d, name);
    if (await isFile(p)) return p;
  }
  return null;
}

export function usualDirs(home: string): string[] {
  return [join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", join(home, ".npm-global/bin"), join(home, ".bun/bin"),
    join(home, ".volta/bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
}

// The entry's arguments and environment, with its own port moved to `port` when it runs elsewhere this once.
export function moved(s: LaunchServer, port: number | null): { args: string[]; env: Record<string, string> } {
  const want = s.port;
  const swap = (v: string) => (port !== null && want !== null && port !== want ? v.replace(new RegExp(`(^|[^\\d])${want}(?!\\d)`, "g"), `$1${port}`) : v);
  const env = Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, swap(v)]));
  if (port !== null && port !== want) env.PORT = String(port);
  return { args: s.runtimeArgs.map(swap), env };
}

// Variables that change how a program loads or what it runs first, dropped from an entry's env (issue #294): these
// names, and every name starting with one of the prefixes. Matched case-sensitively.
const LOADER_ENV = new Set(["NODE_OPTIONS", "NODE_PATH", "BASH_ENV", "ENV", "PYTHONSTARTUP", "PYTHONPATH", "PYTHONHOME", "PYTHONINSPECT",
  "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS"]);
const LOADER_PREFIXES = ["DYLD_", "LD_", "PERL5", "RUBY", "GIT_"];

export function dropLoaderEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !LOADER_ENV.has(k) && !LOADER_PREFIXES.some((p) => k.startsWith(p))));
}

// What Lobby will start for an entry: the program found, the arguments and environment on this port, and the folder.
// It is worked out once; the same value is asked about, remembered and started.
export type Launch = { program: string; args: string[]; env: Record<string, string>; cwd: string };

export async function launchOf(folder: string, server: LaunchServer, port: number | null, pathDirs: string[]): Promise<Launch | null> {
  const cwd = server.cwd ? join(folder, server.cwd) : folder;
  const program = await findProgram(server.runtimeExecutable, cwd, pathDirs);
  if (program === null) return null;
  const { args, env } = moved(server, port);
  return { program, args, env: dropLoaderEnv(env), cwd };
}

// log: the last lines the server wrote, when it did not get ready. off: the caller lost the switch before the spawn.
export type StartResult = { ok: true } | { ok: false; reason: "quit" | "timeout" | "elsewhere"; log?: string } | { ok: false; reason: "off" };

// The last 8 lines of a log, its colour codes taken out, at most 1200 characters. Only its last 16 KB is read: a server
// left running after a timeout may have written a great deal.
async function tailOf(log: string): Promise<string> {
  const TAIL = 16 * 1024;
  try {
    const file = await open(log, "r");
    try {
      const { size } = await file.stat();
      const buf = Buffer.alloc(Math.min(size, TAIL));
      await file.read(buf, 0, buf.length, size - buf.length);
      const lines = buf.toString("utf8").split("\n");
      if (size > TAIL) lines.shift();                       // (the first line read is cut)
      const text = lines.join("\n").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
      return text.split("\n").slice(-8).join("\n").slice(-1200);
    } finally {
      await file.close();
    }
  } catch {
    return "";
  }
}

export async function startServer(input: {
  stateDir: string; folder: string; server: LaunchServer; launch: Launch; port: number | null;
  baseEnv: NodeJS.ProcessEnv; pathDirs: string[]; now(): number;
  listensOn(pids: number[]): Promise<number[]>; treeOf(pid: number): Promise<number[]>;
  holderInside(port: number, folder: string): Promise<boolean>;
  allowed(): boolean;                                     // the caller still holds the switch
}): Promise<StartResult> {
  const { stateDir, folder, server, launch, port } = input;
  const logs = join(stateDir, "logs");
  await mkdir(logs, { recursive: true, mode: 0o700 });
  // The switch, read again after the last wait before the spawn (issue #303): off opens, starts and notes nothing.
  if (!input.allowed()) return { ok: false, reason: "off" };
  const log = join(logs, `${createHash("sha1").update(JSON.stringify([folder, server.name])).digest("hex").slice(0, 16)}.log`);
  const fd = openSync(log, "w", 0o600);
  const pathEnv = [dirname(launch.program), ...input.pathDirs].join(":");
  let child;
  try {
    child = spawn(launch.program, launch.args, { cwd: launch.cwd, env: { ...input.baseEnv, ...launch.env, PATH: pathEnv }, detached: true, stdio: ["ignore", fd, fd] });
  } finally {
    closeSync(fd);
  }
  let gone = false;
  child.on("exit", () => { gone = true; });
  child.on("error", () => { gone = true; });
  child.unref();
  const pid = child.pid;
  if (pid === undefined) return { ok: false, reason: "quit" };

  const kept = await readStarted(stateDir);
  for (const k of Object.keys(kept)) if (!alive(Number(k))) delete kept[k];
  kept[String(pid)] = { folder, name: server.name, at: input.now(), port };
  await writePrivate(stateDir, STARTED, JSON.stringify(kept));
  if (port === null) return { ok: true };

  // Done when the port answers from what was just started, or, for a tool that hands its server to another process,
  // from a process in this folder. Listening on another port instead is said once it is clear.
  let elsewhereSince: number | null = null;
  for (let waited = 0; waited < WAIT_MS; waited += POLL_MS) {
    const tree = await input.treeOf(pid);
    const ports = await input.listensOn(tree);
    if (ports.includes(port)) return { ok: true };
    if ((await answers(port)) && (await input.holderInside(port, folder))) return { ok: true };
    // (Node's inspector, 9229 to 9240, opens first and says nothing of where the server will listen)
    if (ports.some((p) => p < 9229 || p > 9240)) {
      elsewhereSince ??= waited;
      if (waited - elsewhereSince >= 5_000) { await stopPids(tree); return { ok: false, reason: "elsewhere", log: await tailOf(log) }; }
    }
    if (gone) return { ok: false, reason: "quit", log: await tailOf(log) };
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  return { ok: false, reason: "timeout", log: await tailOf(log) };
}

// Ends a tree: SIGTERM to each, deepest first, then SIGKILL to whatever is left after the grace.
export async function stopPids(pids: number[]): Promise<void> {
  const send = (sig: NodeJS.Signals) => { for (const p of [...pids].reverse()) { try { process.kill(p, sig); } catch { /* gone */ } } };
  send("SIGTERM");
  for (let t = 0; t < STOP_GRACE_MS; t += 200) {
    await new Promise((r) => setTimeout(r, 200));
    if (!pids.some(alive)) return;
  }
  send("SIGKILL");
}

export async function stopTree(r: Running): Promise<boolean> {
  if (r.self) return false;
  await stopPids(r.pids);
  return true;
}
