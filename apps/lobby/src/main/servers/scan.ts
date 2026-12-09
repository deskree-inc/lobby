// What is running (ADR 0036): every process listening on a TCP port whose working folder is inside the home folder,
// not in ~/Library and not an app, and the process tree it belongs to. Adapted from the product owner's own IDE servers
// script, without the model that names each tree. The parsing is pure, so the tests replay recorded output.
//
// A tree is climbed by how processes relate, never by what they are called: a listening process's parents are part of
// the server (`npm run dev` above `node`, a tool above the workers it forks) up to a shell running a command (`sh -c`,
// which agents and task runners start commands with), which is its top. The climb also stops under an app and under a
// login shell (a terminal's own). A process Lobby started is its own server from where it was started. The tree is the
// server: its memory and processor summed, and all of it stopped together.
import { join, sep } from "node:path";

export interface Proc { pid: number; ppid: number; rss: number; cpu: number; age: number; cmd: string }
export interface Running {
  pid: number;                 // the tree's top
  pids: number[];              // the top and every process under it
  ports: number[];
  cwd: string;                 // the listening process's working folder
  command: string;             // the first command in the tree that is not a shell running a command
  chain?: string[];            // the commands from the listening process up to the top, then the ones above it that
                               // started it (a package manager above a script's shell), up to a terminal's shell or an app
  rss: number;                 // bytes, summed over the tree
  cpu: number;                 // share of the whole machine, in percent, summed over the tree
  age: number;                 // seconds since the top started
  self: boolean;               // Lobby itself, or a process above it
  started?: Started;           // when Lobby started it
}
export interface Started { folder: string; name: string; at: number; port: number | null }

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

// The running trees, from what ps and the two lsof calls said. cores turns ps's per-core share into the machine's.
export function trees(input: {
  ps: Map<number, Proc>; listening: Map<number, string[]>; cwds: Map<number, string>;
  started: Record<string, Started>; home: string; self: number; cores: number;
}): Running[] {
  const { ps, listening, cwds, started, home, self, cores } = input;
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
      if (started[String(k)] || !ofBundle(ps.get(k)?.cmd ?? "")) continue;
      selfLine.add(k);
      below.push(k);
    }
  }
  const found = new Map<number, { root: Proc; ports: Set<number>; cwd: string; chain: string[]; own: number; started?: Started }>();
  for (const [pid, names] of listening) {
    const me = ps.get(pid);
    const cwd = cwds.get(pid);
    const ports = portsOf(names);
    if (!me || !cwd || ports.length === 0) continue;
    if (cwd === home || !inside(cwd, home) || inside(cwd, join(home, "Library")) || isApp(me.cmd, home)) continue;
    let root = me;
    let kept = started[String(me.pid)];
    if (!kept && !isShellRun(me.cmd)) {
      for (let p = ps.get(me.ppid); p && p.pid > 1; p = ps.get(p.ppid)) {
        if (started[String(p.pid)]) { kept = started[String(p.pid)]; root = p; break; }
        if (isApp(p.cmd, home) || isLoginShell(p.cmd) || selfLine.has(p.pid)) break;
        root = p;
        if (isShellRun(p.cmd)) break;
      }
    }
    const chain: string[] = [];
    for (let p: Proc | undefined = me; p; p = p.pid === root.pid ? undefined : ps.get(p.ppid)) chain.push(p.cmd);
    const own = chain.length;
    for (let p = ps.get(root.ppid); p && p.pid > 1 && chain.length < own + 8; p = ps.get(p.ppid)) {
      if (isApp(p.cmd, home) || isLoginShell(p.cmd)) break;
      chain.push(p.cmd);
    }
    const tree = found.get(root.pid) ?? { root, ports: new Set<number>(), cwd, chain, own, started: kept };
    for (const port of ports) tree.ports.add(port);
    found.set(root.pid, tree);
  }
  return [...found.values()].map((t) => {
    const all: number[] = [];
    const walk = (pid: number) => { all.push(pid); for (const k of kids.get(pid) ?? []) walk(k); };
    walk(t.root.pid);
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

export async function scan(opts: { run: Run; home: string; self: number; cores: number; started: Record<string, Started> }): Promise<Running[]> {
  const [lsof, psOut] = await Promise.all([
    opts.run("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]),
    opts.run("/bin/ps", ["-axo", "pid=,ppid=,rss=,%cpu=,etime=,command="]),
  ]);
  const listening = parseLsof(lsof);
  if (listening.size === 0) return [];
  const cwdOut = await opts.run("/usr/sbin/lsof", ["-a", "-d", "cwd", "-Fpn", "-p", [...listening.keys()].join(",")]);
  const cwds = new Map<number, string>();
  for (const [pid, names] of parseLsof(cwdOut)) if (names[0]) cwds.set(pid, names[0]);
  return trees({ ps: parsePs(psOut), listening, cwds, started: opts.started, home: opts.home, self: opts.self, cores: opts.cores });
}
