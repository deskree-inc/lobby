// The servers service (ADR 0036, Task 118): the board Local servers shows, and starting and stopping. No Electron here;
// index.ts wires it to `window.lobby.servers` behind the `servers` permission (Task 119).
//
// The board is every project on Lobby's list that has a server in a `launch.json` or something running, each with its
// places (the main folder and every worktree), each place's entries and what runs each one, and what runs there that
// no entry names. Something running in a folder that is on no project is shown under its own repository.
import { execFile } from "node:child_process";
import { availableParallelism } from "node:os";
import { basename } from "node:path";
import { assign, readLaunch, type LaunchServer } from "./launch";
import type { Projects } from "./projects";
import { inside, parseLsof, portsOf, scan, type Run, type Running } from "./scan";
import { answers, freePort, readStarted, startServer, stopTree, usualDirs } from "./start";

export interface BoardRun { pid: number; ports: number[]; rss: number; cpu: number; age: number; self: boolean; command: string; cwd: string }
export interface BoardServer { name: string; port: number | null; running: BoardRun | null }
export interface BoardPlace { folder: string; branch: string | null; worktree: boolean; error: string | null; servers: BoardServer[]; loose: BoardRun[] }
export interface BoardProject { id: string; name: string; running: number; rss: number; places: BoardPlace[] }
export interface Board { projects: BoardProject[]; quiet: number; totals: { running: number; over24h: number; rss: number; cpu: number } }

export interface Holder { pid: number; name: string; project: string }
export type StartAnswer =
  | { ok: true }
  | { ok: false; reason: "taken"; port: number; next: number | null; holder: Holder | null }
  | { ok: false; reason: "quit" | "timeout" | "elsewhere" | "no-program" | "not-found" | "self" };

export interface Servers {
  board(): Promise<Board>;
  start(folder: string, name: string, opts?: { port?: number; replace?: boolean }): Promise<StartAnswer>;
  stop(pid: number): Promise<boolean>;
  stopAll(): Promise<number>;
  isProjectFolder(folder: string): Promise<boolean>;
}

const DAY = 86_400;

export function systemRun(env: NodeJS.ProcessEnv): Run {
  return (program, args) => new Promise((ok) => {
    execFile(program, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 15_000, env }, (_e, out) => ok(String(out ?? "")));
  });
}

export function createServers(opts: {
  stateDir: string; home: string; projects: Projects; run: Run; now(): number;
  self: number; env: NodeJS.ProcessEnv; shell?: string;
}): Servers {
  const { stateDir, home, projects, run, now } = opts;
  const cores = Math.max(1, availableParallelism());

  // The person's PATH, read once from their login shell, then the usual install folders.
  let pathDirs: Promise<string[]> | undefined;
  const dirs = () => (pathDirs ??= (async () => {
    const shell = opts.shell ?? opts.env.SHELL;
    const fromShell = shell ? (await run(shell, ["-lic", 'printf "\\n%s" "$PATH"'])).split("\n").at(-1) ?? "" : "";
    return [...new Set([...fromShell.split(":"), ...(opts.env.PATH ?? "").split(":"), ...usualDirs(home)].filter((d) => d.startsWith("/")))];
  })());

  // Electron's and Lobby's own variables never reach a server.
  const baseEnv = Object.fromEntries(Object.entries(opts.env).filter(([k]) => !k.startsWith("ELECTRON_") && !k.startsWith("LOBBY_")));

  const running = async () => scan({ run, home, self: opts.self, cores, started: await readStarted(stateDir) });
  const view = (r: Running): BoardRun => ({ pid: r.pid, ports: r.ports, rss: r.rss, cpu: r.cpu, age: r.age, self: r.self, command: r.command, cwd: r.cwd });
  const placeOf = (cwd: string, folders: string[]) => folders.filter((f) => inside(cwd, f)).sort((a, b) => b.length - a.length)[0] ?? null;

  async function launchesOf(folder: string): Promise<{ servers: LaunchServer[]; error: string | null }> {
    return readLaunch(folder);
  }

  async function board(): Promise<Board> {
    const [list, live] = await Promise.all([projects.list(), running()]);
    const allFolders = list.flatMap((p) => p.places.map((pl) => pl.folder));
    const placeFor = (r: Running) => placeOf(r.cwd, allFolders);
    const used = new Set<Running>();
    const out: BoardProject[] = [];
    for (const p of list) {
      const places: BoardPlace[] = [];
      for (const pl of p.places) {
        const { servers, error } = await launchesOf(pl.folder);
        const match = assign(live, pl.folder, placeFor, servers, used);
        places.push({ ...pl, error, loose: [],
          servers: servers.map((s) => ({ name: s.name, port: s.port, running: match.has(s) ? view(match.get(s)!) : null })) });
      }
      out.push({ id: p.id, name: p.name, running: 0, rss: 0, places });
    }
    // What runs in a project's place with no entry: in that place. Anywhere else under the home folder: under its own
    // folder, as a project of its own.
    const outside = new Map<string, BoardProject>();
    for (const r of live) {
      if (used.has(r)) continue;
      const folder = placeFor(r);
      const place = out.flatMap((p) => p.places).find((pl) => pl.folder === folder);
      if (place) { place.loose.push(view(r)); continue; }
      const root = (await run("/usr/bin/git", ["-C", r.cwd, "rev-parse", "--show-toplevel"])).trim() || r.cwd;
      const project = outside.get(root) ?? { id: root, name: basename(root), running: 0, rss: 0,
        places: [{ folder: root, branch: null, worktree: false, error: null, servers: [], loose: [] }] };
      project.places[0].loose.push(view(r));
      outside.set(root, project);
    }
    const all = [...out, ...outside.values()].map((p) => {
      const runs = p.places.flatMap((pl) => [...pl.servers.flatMap((s) => (s.running ? [s.running] : [])), ...pl.loose]);
      const places = p.places.filter((pl) => pl.servers.length > 0 || pl.loose.length > 0 || pl.error !== null);
      return { ...p, places, running: runs.length, rss: runs.reduce((n, r) => n + r.rss, 0) };
    });
    const shown = all.filter((p) => p.places.length > 0).sort((a, b) => b.running - a.running || a.name.localeCompare(b.name));
    const runs = shown.flatMap((p) => p.places.flatMap((pl) => [...pl.servers.flatMap((s) => (s.running ? [s.running] : [])), ...pl.loose]));
    return {
      projects: shown, quiet: all.length - shown.length,
      totals: { running: runs.length, over24h: runs.filter((r) => r.age >= DAY).length, rss: runs.reduce((n, r) => n + r.rss, 0),
        cpu: Math.round(runs.reduce((n, r) => n + r.cpu, 0) * 10) / 10 },
    };
  }

  async function isProjectFolder(folder: string): Promise<boolean> {
    return (await projects.list()).some((p) => p.places.some((pl) => pl.folder === folder));
  }

  async function treeOf(root: number): Promise<number[]> {
    const kids = new Map<number, number[]>();
    for (const line of (await run("/bin/ps", ["-axo", "pid=,ppid="])).split("\n")) {
      const [p, pp] = line.trim().split(/\s+/).map(Number);
      if (p) kids.set(pp, [...(kids.get(pp) ?? []), p]);
    }
    const all = [root];
    for (let i = 0; i < all.length; i++) all.push(...(kids.get(all[i]) ?? []));
    return all;
  }
  async function listensOn(pids: number[]): Promise<number[]> {
    const out = await run("/usr/sbin/lsof", ["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-Fpn", "-p", pids.join(",")]);
    return portsOf([...parseLsof(out).values()].flat());
  }
  async function holderInside(port: number, folder: string): Promise<boolean> {
    const pids = (await run("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"])).split("\n").map(Number).filter(Boolean);
    if (pids.length === 0) return true;
    const cwds = parseLsof(await run("/usr/sbin/lsof", ["-a", "-d", "cwd", "-Fpn", "-p", pids.join(",")]));
    return [...cwds.values()].some((names) => names[0] !== undefined && inside(names[0], folder));
  }

  async function holderOf(r: Running): Promise<Holder> {
    const list = await projects.list();
    const project = list.find((p) => p.places.some((pl) => inside(r.cwd, pl.folder)));
    let name = r.started?.name ?? basename(r.command.trim().split(/\s+/)[0] ?? "");
    for (const p of list) {
      for (const pl of p.places) {
        const { servers } = await launchesOf(pl.folder);
        const s = assign([r], pl.folder, (x) => placeOf(x.cwd, [pl.folder]), servers).keys().next().value;
        if (s) name = s.name;
      }
    }
    return { pid: r.pid, name, project: project?.name ?? basename(r.cwd) };
  }

  return {
    board,
    isProjectFolder,
    async start(folder, name, o = {}) {
      if (!(await isProjectFolder(folder))) return { ok: false, reason: "not-found" };
      const { servers } = await launchesOf(folder);
      const server = servers.find((s) => s.name === name);
      if (!server) return { ok: false, reason: "not-found" };
      const live = await running();
      const allFolders = (await projects.list()).flatMap((p) => p.places.map((pl) => pl.folder));
      const already = assign(live, folder, (r) => placeOf(r.cwd, allFolders), servers).get(server);
      if (already && (o.port === undefined || already.ports.includes(o.port))) return { ok: true };
      const port = o.port ?? server.port;
      if (port !== null && (await answers(port))) {
        const holder = live.find((r) => r.ports.includes(port)) ?? null;
        if (o.replace && holder) {
          if (!(await stopTree(holder))) return { ok: false, reason: "self" };
        } else {
          return { ok: false, reason: "taken", port, next: await freePort(port), holder: holder ? await holderOf(holder) : null };
        }
      }
      return startServer({ stateDir, folder, server, port, baseEnv, pathDirs: await dirs(), now, listensOn, treeOf, holderInside });
    },
    async stop(pid) {
      const r = (await running()).find((x) => x.pid === pid);
      return r ? stopTree(r) : false;
    },
    async stopAll() {
      const live = (await board()).projects.flatMap((p) => p.places.flatMap((pl) => [...pl.servers.flatMap((s) => (s.running ? [s.running] : [])), ...pl.loose]));
      const all = await running();
      let n = 0;
      for (const v of live) {
        const r = all.find((x) => x.pid === v.pid);
        if (r && (await stopTree(r))) n++;
      }
      return n;
    },
  };
}
