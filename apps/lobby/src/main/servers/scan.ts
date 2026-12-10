// What is running (ADR 0036): every process listening on a TCP port whose working folder is inside the home folder,
// not in ~/Library and not an app, and the process tree it belongs to. Adapted from the product owner's own IDE servers
// script, without the model that names each tree. The parsing is pure, so the tests replay recorded output.
//
// A tree's top is what a stop may end, so it climbs above the listening process only to what Lobby may stop (issue
// #307): a process Lobby started is its own server from where it was started, and otherwise the climb goes up through
// package runners (`npm run dev` above `node`) and the shells they run scripts with (`sh -c`, never a top itself), and
// ends at anything else: an app, a login shell, Lobby's own line, an agent such as `claude`, or any other program. A
// note in started.json counts only for a process that started when the note says, so a pid used again is not taken
// for Lobby's. A process Lobby started that listens on nothing is listed too, with no ports. The tree is the server:
// its memory and processor summed, and all of it stopped together.
import { basename, join, sep } from "node:path";

export interface Proc { pid: number; ppid: number; rss: number; cpu: number; age: number; cmd: string }
export interface Running {
  pid: number;                 // the tree's top
  pids: number[];              // the top and every process under it
  ports: number[];
  cwd: string;                 // the listening process's working folder (for one that listens on nothing, its own)
  command: string;             // the first command in the tree that is not a shell running a command
  chain?: string[];            // the commands from the listening process up to the top, then the ones above it that
                               // started it (a package manager above a script's shell), up to a terminal's shell or an app
  rss: number;                 // bytes, summed over the tree
  cpu: number;                 // share of the whole machine, in percent, summed over the tree
  age: number;                 // seconds since the top started
  self: boolean;               // Lobby itself, or a process above it
  started?: Started;           // when Lobby started it, from a note that matches the process
}
// by: the microapp that asked for the start; a note written before issue #307 has none and belongs to no microapp.
export interface Started { folder: string; name: string; at: number; port: number | null; by?: string }

// A note belongs to a process only when the process started within this long of the note's time, either side: ps's
// elapsed time has a one-second grain, and the note is written just after the spawn.
const STARTED_SLACK_MS = 3_000;

// The output of `ps -axo pid=,ppid=,rss=,%cpu=,etime=,command=`: rss in KB, etime as [[dd-]hh:]mm:ss.
export function parsePs(out: string): Map<number, Proc> {
  const procs = new Map<number, Proc>();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    procs.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, cpu: Number(m[4]), age: seconds(m[5]), cmd: m[6] });
  }
  return procs;
}

export function seconds(etime: string): number {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime.trim());
  if (!m) return 0;
  return (Number(m[1] ?? 0) * 86_400) + (Number(m[2] ?? 0) * 3_600) + (Number(m[3]) * 60) + Number(m[4]);
}

// `lsof -F` output: a `p<pid>` line, then that process's `n<name>` lines. For listening sockets the name ends in
// `:<port>`; for `-d cwd` it is the folder.
export function parseLsof(out: string): Map<number, string[]> {
  const byPid = new Map<number, string[]>();
  let pid = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid > 0) {
      const list = byPid.get(pid) ?? [];
      list.push(line.slice(1));
      byPid.set(pid, list);
    }
  }
  return byPid;
}

export function portsOf(names: string[]): number[] {
  const ports = new Set<number>();
  for (const name of names) {
    const port = Number(/:(\d+)$/.exec(name)?.[1] ?? 0);
    if (port > 0 && port < 65_536) ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

const SHELL = /^-?(?:\/\S*\/)?(?:zsh|bash|fish|sh|dash|tcsh|ksh)$/;
const exeOf = (cmd: string) => cmd.trim().split(/\s+/)[0] ?? "";
export const isShellRun = (cmd: string) => SHELL.test(exeOf(cmd)) && /\s-\w*c\b/.test(cmd);
const isLoginShell = (cmd: string) => SHELL.test(exeOf(cmd)) && !/\s-\w*c\b/.test(cmd);
export function isApp(cmd: string, home: string): boolean {
  return /^\/(?:Applications|System)\//.test(cmd) || cmd.startsWith(join(home, "Library") + sep) || cmd.startsWith(join(home, "Applications") + sep);
}
export const inside = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

// The package runners a climb may make a top: the program itself, or node running it.
const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "npx", "bunx"]);
export function isRunner(cmd: string): boolean {
  const [first = "", second = ""] = cmd.trim().split(/\s+/).map((w) => basename(w));
  return RUNNERS.has(first) || (first === "node" && RUNNERS.has(second));
}

// The notes in started.json that belong to a live process: one that started near the note's time. now is when ps
// answered, in ms.
export function verifiedStarted(ps: Map<number, Proc>, started: Record<string, Started>, now: number): Map<number, Started> {
  const out = new Map<number, Started>();
  for (const [pid, s] of Object.entries(started)) {
    const p = ps.get(Number(pid));
    if (p && Math.abs(now - p.age * 1000 - s.at) <= STARTED_SLACK_MS) out.set(p.pid, s);
  }
  return out;
}

const listable = (cwd: string, cmd: string, home: string) =>
  cwd !== home && inside(cwd, home) && !inside(cwd, join(home, "Library")) && !isApp(cmd, home);

// The running trees, from what ps and the two lsof calls said. cores turns ps's per-core share into the machine's; now
// is when ps answered, in ms.
export function trees(input: {
  ps: Map<number, Proc>; listening: Map<number, string[]>; cwds: Map<number, string>;
  started: Record<string, Started>; home: string; self: number; cores: number; now: number;
}): Running[] {
  const { ps, listening, cwds, home, self, cores } = input;
  // (the raw notes are never read again below: only those that match their process)
  const started = verifiedStarted(ps, input.started, input.now);
  const kids = new Map<number, number[]>();
  for (const p of ps.values()) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p.pid]);
  // Lobby, every process above it and its own helpers under it, the ones that run from its app bundle: never a server to
  // stop. Anything else under it (a server it started, an agent's or a command's) is a server like any other.
  const selfLine = new Set<number>();
  for (let p = ps.get(self); p; p = ps.get(p.ppid)) {
    selfLine.add(p.pid);
    if (p.ppid <= 1) break;
  }
  const bundle = /^(.*?\.app\/)/.exec(ps.get(self)?.cmd ?? "")?.[1];
  const ofBundle = (cmd: string) => bundle === undefined || cmd.includes(bundle);
  const below = [self];
  for (let i = 0; i < below.length; i++) {
    for (const k of kids.get(below[i]) ?? []) {
      if (started.has(k) || !ofBundle(ps.get(k)?.cmd ?? "")) continue;
      selfLine.add(k);
      below.push(k);
    }
  }
  const found = new Map<number, { root: Proc; ports: Set<number>; cwd: string; chain: string[]; own: number; started?: Started }>();
  // The commands from me up to root, then the ones above root that started it, up to a terminal's shell or an app.
  const chainOf = (me: Proc, root: Proc) => {
    const chain: string[] = [];
    for (let p: Proc | undefined = me; p; p = p.pid === root.pid ? undefined : ps.get(p.ppid)) chain.push(p.cmd);
    const own = chain.length;
    for (let p = ps.get(root.ppid); p && p.pid > 1 && chain.length < own + 8; p = ps.get(p.ppid)) {
      if (isApp(p.cmd, home) || isLoginShell(p.cmd)) break;
      chain.push(p.cmd);
    }
    return { chain, own };
  };
  const stopsClimb = (p: Proc) => isApp(p.cmd, home) || isLoginShell(p.cmd) || selfLine.has(p.pid);
  for (const [pid, names] of listening) {
    const me = ps.get(pid);
    const cwd = cwds.get(pid);
    const ports = portsOf(names);
    if (!me || !cwd || ports.length === 0) continue;
    if (!listable(cwd, me.cmd, home)) continue;
    let root = me;
    let kept = started.get(me.pid);
    if (!kept && !isShellRun(me.cmd)) {
      // A process Lobby started above it, below the first app, login shell or process in Lobby's own line, is the top.
      for (let p = ps.get(me.ppid); p && p.pid > 1; p = ps.get(p.ppid)) {
        if (started.has(p.pid)) { kept = started.get(p.pid); root = p; break; }
        if (stopsClimb(p)) break;
      }
      // Else up through runners, which may each be the top, and the shells they run scripts with, which never are.
      if (!kept) {
        for (let p = ps.get(me.ppid); p && p.pid > 1; p = ps.get(p.ppid)) {
          if (stopsClimb(p)) break;
          if (isRunner(p.cmd)) root = p;
          else if (!isShellRun(p.cmd)) break;
        }
      }
    }
    const tree = found.get(root.pid) ?? { root, ports: new Set<number>(), cwd, ...chainOf(me, root), started: kept };
    for (const port of ports) tree.ports.add(port);
    found.set(root.pid, tree);
  }
  const treeOf = (root: number) => {
    const all: number[] = [];
    const walk = (pid: number) => { all.push(pid); for (const k of kids.get(pid) ?? []) walk(k); };
    walk(root);
    return all;
  };
  // A process Lobby started that listens on nothing, so a stop still reaches it: once, and not when it is already part
  // of a tree. (the ones nearest the top first, so a started process under another is in that one's tree)
  const covered = new Set([...found.keys()].flatMap(treeOf));
  const depth = (pid: number) => { let n = 0; for (let p = ps.get(pid); p && p.pid > 1; p = ps.get(p.ppid)) n++; return n; };
  for (const pid of [...started.keys()].sort((a, b) => depth(a) - depth(b))) {
    const me = ps.get(pid)!;
    const cwd = cwds.get(pid) ?? started.get(pid)!.folder;
    if (covered.has(pid) || !listable(cwd, me.cmd, home)) continue;
    found.set(pid, { root: me, ports: new Set(), cwd, ...chainOf(me, me), started: started.get(pid) });
    for (const p of treeOf(pid)) covered.add(p);
  }
  return [...found.values()].map((t) => {
    const all = treeOf(t.root.pid);
    const procs = all.map((pid) => ps.get(pid)).filter((p): p is Proc => p !== undefined);
    const command = [...t.chain.slice(0, t.own)].reverse().find((c) => !isShellRun(c)) ?? t.chain[0] ?? "";
    return {
      pid: t.root.pid, pids: all, ports: [...t.ports].sort((a, b) => a - b), cwd: t.cwd, command, chain: t.chain,
      rss: procs.reduce((s, p) => s + p.rss, 0),
      cpu: Math.round((procs.reduce((s, p) => s + p.cpu, 0) / Math.max(1, cores)) * 10) / 10,
      age: t.root.age, self: all.some((pid) => selfLine.has(pid)),
      ...(t.started ? { started: t.started } : {}),
    };
  });
}

// Runs a program and gives its standard output, or "" on any failure. Never through a shell.
export type Run = (program: string, args: string[]) => Promise<string>;

// now: the clock, read as soon as ps answers, so a slow lsof cannot push a real note outside its window.
export async function scan(opts: { run: Run; home: string; self: number; cores: number; started: Record<string, Started>; now(): number }): Promise<Running[]> {
  const [lsof, [psOut, now]] = await Promise.all([
    opts.run("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]),
    opts.run("/bin/ps", ["-axo", "pid=,ppid=,rss=,%cpu=,etime=,command="]).then((out) => [out, opts.now()] as const),
  ]);
  const listening = parseLsof(lsof);
  const ps = parsePs(psOut);
  const asked = [...new Set([...listening.keys(), ...verifiedStarted(ps, opts.started, now).keys()])];
  const cwds = new Map<number, string>();
  if (asked.length > 0) {
    const cwdOut = await opts.run("/usr/sbin/lsof", ["-a", "-d", "cwd", "-Fpn", "-p", asked.join(",")]);
    for (const [pid, names] of parseLsof(cwdOut)) if (names[0]) cwds.set(pid, names[0]);
  }
  return trees({ ps, listening, cwds, started: opts.started, home: opts.home, self: opts.self, cores: opts.cores, now });
}
