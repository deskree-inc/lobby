// The servers service (ADR 0036, Task 118): the board Local servers shows, and starting and stopping. No Electron here;
// index.ts wires it to `window.lobby.servers` behind the `servers` permission (Task 119).
//
// The board is every project on Lobby's list that has a server in a `launch.json` or something running, each with its
// places (the main folder and every worktree), each place's entries and what runs each one, and what runs there that
// no entry names. Something running in a folder that is on no project is shown under its repository's main folder, in
// the place it runs: the main folder or a worktree. A folder deleted while something still runs in it is shown under
// the nearest folder that is still there, marked missing. One in an app's own data folder (~/.some-app/…,
// ~/.local/share/…, ~/Library/Application Support/…) is shown under that app. Lobby's own process is left out.
//
// A start Lobby has no approval for is asked about first, in Lobby's own dialog (approvals.ts, issue #294): only once
// nothing else stands in its way, and before anything holding its port is stopped. An approval includes the
// microapp's version from Lobby's registry, and the switch is read again just before the spawn (issue #303). One start
// of a microapp's entry in a folder is under way at a time (issue #307).
//
// What a microapp is told about a run (ADR 0049): the command line and folder only of a run Lobby started for that
// microapp, by its note in started.json; of anything else, only the program's name and its ports. The folder of a
// place only for a place on Lobby's project list or one where such a run runs (issue #317): every place, and every
// project not on the list, is named by a keyed hash of its path, with the secret in board-key (0600).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { availableParallelism } from "node:os";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { ServerPlace, ServerProject, ServerRun, ServersBoard, ServerStart } from "../../shared/library";
import type { Grants } from "../microapps/grants";
import { writePrivate } from "../private-file";
import { launchDigest, type Approvals } from "./approvals";
import { assign, readLaunch, runs as runsEntry, type LaunchServer } from "./launch";
import type { Projects } from "./projects";
import { inside, parseLsof, portsOf, scan, type Run, type Running } from "./scan";
import { answers, freePort, launchOf, readStarted, startServer, stopTree, usualDirs, type Launch } from "./start";

export type BoardRun = ServerRun;
export type Board = ServersBoard;
// Inside board() every place keeps its folder; the last step gives it only where the rule allows.
type BoardPlace = Omit<ServerPlace, "id" | "name" | "folder"> & { folder: string };
type BoardProject = Omit<ServerProject, "places"> & { places: BoardPlace[] };
// The project list and what runs, read once and handed on.
type Read = { list: Awaited<ReturnType<Projects["list"]>>; live: Running[] };
type Holder = { pid: number; name: string; project: string; program: string };

export interface Servers {
  board(caller: string): Promise<Board>;   // caller: the microapp asking, whose own runs are shown in full
  start(caller: string, folder: string, name: string, opts?: { port?: number; replace?: boolean }): Promise<ServerStart>;
  stop(pid: number): Promise<boolean>;
  stopAll(): Promise<number>;
  isProjectFolder(folder: string): Promise<boolean>;
}

const DAY = 86_400;
const KEY_FILE = "board-key";

// The programs the scan names by their macOS paths, where each lives on this platform. Linux keeps lsof in /usr/bin
// on most distributions; Windows has git on the PATH and no ps or lsof, so the scan finds nothing there and answers
// with an empty board (a failed run reads as no output).
export function systemProgram(program: string, platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): string {
  if (platform === "win32") return program === "/usr/bin/git" ? "git" : program;
  if (platform === "linux" && program === "/usr/sbin/lsof" && !exists(program)) return "/usr/bin/lsof";
  return program;
}

export function systemRun(env: NodeJS.ProcessEnv): Run {
  return (program, args) => new Promise((ok) => {
    execFile(systemProgram(program), args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 15_000, env }, (_e, out) => ok(String(out ?? "")));
  });
}

// Whether a microapp may use the servers service now: it holds the switch and is not being removed.
export function serversAllowed(grants: Pick<Grants, "has">, removing: (id: string) => boolean): (id: string) => boolean {
  return (id) => grants.has(id, "servers") && !removing(id);
}

// The program's name, from a command line: the first word's last part, never a folder or an argument.
export const programOf = (command: string) => basename(command.trim().split(/\s+/)[0] ?? "");

export function createServers(opts: {
  stateDir: string; home: string; projects: Projects; run: Run; now(): number;
  self: number; env: NodeJS.ProcessEnv; shell?: string;
  // false where Lobby cannot read the running processes (Windows): no server is started there, as if the switch were off.
  supported?: boolean;
  approvals: Pick<Approvals, "has" | "add">;
  confirm(caller: string, ask: { folder: string; name: string; launch: Launch }): Promise<"start" | "dont-start">;  // Lobby's dialog
  allowed(caller: string): boolean;                       // the caller still holds servers and is not being removed
  versionOf(caller: string): string | undefined;          // the caller's version, from Lobby's registry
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

  // The secret the board's keys are made from: read once, or made and kept when it is missing or not 64 hex
  // characters. A failed write still uses the new one, for this run. Never sent to a page or logged.
  let secret: Promise<Buffer> | undefined;
  const boardKey = () => (secret ??= (async () => {
    const kept = await readFile(join(stateDir, KEY_FILE), "utf8").catch(() => "");
    if (/^[0-9a-f]{64}$/.test(kept)) return Buffer.from(kept, "hex");
    const fresh = randomBytes(32);
    await writePrivate(stateDir, KEY_FILE, fresh.toString("hex")).catch(() => undefined);
    return fresh;
  })());

  const running = async () => scan({ run, home, self: opts.self, cores, started: await readStarted(stateDir), now });
  // caller: the microapp the board is for, or null when Lobby reads it for itself (which no note's by can equal).
  const mine = (r: Running, caller: string | null) => caller !== null && r.started?.by === caller;
  const view = (r: Running, caller: string | null): BoardRun => ({
    pid: r.pid, ports: r.ports, rss: r.rss, cpu: r.cpu, age: r.age, self: r.self, program: programOf(r.command),
    ...(mine(r, caller) ? { command: r.command, cwd: r.cwd } : {}),
  });
  const placeOf = (cwd: string, folders: string[]) => folders.filter((f) => inside(cwd, f)).sort((a, b) => b.length - a.length)[0] ?? null;

  async function launchesOf(folder: string): Promise<{ servers: LaunchServer[]; error: string | null }> {
    return readLaunch(folder);
  }

  // Where a process on no listed place belongs: its repository's main folder, and the place it runs in, which is the
  // repository's own top folder, a worktree's, or for a deleted folder the first missing one under the nearest that is
  // still there. A folder in no repository is its own main folder and place.
  type Home = { main: string; place: string; worktree: boolean; branch: string | null; missing: boolean };
  const homes = new Map<string, { at: number; v: Home }>();
  // (asked of git once a minute at most for each folder: the board is read every few seconds)
  // gone: the folder is not there now, so a cached answer from while it was is not used.
  async function homeOf(cwd: string, gone: boolean): Promise<Home> {
    const hit = homes.get(cwd);
    if (hit && now() - hit.at < 60_000 && hit.v.missing === gone) return hit.v;
    const found = await findHome(cwd);
    // The home folder is no project: a folder deleted right under it, or one in a home folder that is a repository,
    // is a project of its own.
    const v = found.main === home ? { ...found, main: found.place === home ? cwd : found.place, worktree: false } : found;
    if (homes.size > 500) homes.clear();
    homes.set(cwd, { at: now(), v });
    return v;
  }
  async function findHome(cwd: string): Promise<Home> {
    let at = cwd;
    let place = cwd;
    while (!(await isDir(at)) && at !== home && dirname(at) !== at) {
      place = at;
      at = dirname(at);
    }
    const missing = at !== cwd;
    const [top, common] = (await run("/usr/bin/git", ["-C", at, "rev-parse", "--show-toplevel", "--git-common-dir"])).trim().split("\n");
    if (!top) {
      const app = appFolderOf(at, home);
      if (app !== undefined) return { main: app, place: missing ? place : app, worktree: missing, branch: null, missing };
      return { main: missing ? at : cwd, place, worktree: missing, branch: null, missing };
    }
    const git = resolve(at, common ?? ".git");
    const main = basename(git) === ".git" ? dirname(git) : top;
    if (missing) return { main, place, worktree: place !== main, branch: null, missing };
    const branch = (await run("/usr/bin/git", ["-C", top, "branch", "--show-current"])).trim() || null;
    return { main, place: top, worktree: top !== main, branch, missing };
  }

  // read: the project list and what runs, when the caller has just read them.
  async function board(caller: string | null, read?: Read): Promise<Board> {
    const { list, live }: Read = read ?? await Promise.all([projects.list(), running()]).then(([list, live]) => ({ list, live }));
    const key = await boardKey();
    const keyFor = (kind: "place" | "project", path: string) =>
      `${kind}-${createHmac("sha256", key).update(`${kind}\0${path}`).digest("hex").slice(0, 24)}`;
    const allFolders = list.flatMap((p) => p.places.map((pl) => pl.folder));
    // A process whose folder was deleted is in no listed place, even inside one: it goes under its folder, missing.
    const there = await Promise.all(live.map((r) => isDir(r.cwd)));
    const gone = new Set(live.filter((_r, i) => !there[i]));
    const placeFor = (r: Running) => (gone.has(r) ? null : placeOf(r.cwd, allFolders));
    const used = new Set<Running>();
    const out: BoardProject[] = [];
    for (const p of list) {
      const places: BoardPlace[] = [];
      for (const pl of p.places) {
        const { servers, error } = await launchesOf(pl.folder);
        const match = assign(live, pl.folder, placeFor, servers, used);
        places.push({ ...pl, missing: false, error, loose: [],
          servers: servers.map((s) => ({ name: s.name, port: s.port, running: match.has(s) ? view(match.get(s)!, caller) : null })) });
      }
      out.push({ id: p.id, name: p.name, running: 0, rss: 0, places });
    }
    // What runs in a project's place with no entry: in that place. Anywhere else under the home folder: under its
    // repository's main folder, a listed project's when it is one, else a project of its own; in its own place.
    // A listed folder in no repository (a folder of projects, where a session once ran) holds a repository under it
    // only as that repository's own project.
    const outside = new Map<string, BoardProject>();
    for (const r of live) {
      if (used.has(r) || r.self) continue;
      const folder = placeFor(r);
      const at = await homeOf(r.cwd, gone.has(r));
      // (a worktree too new for the list's last read of git is its own place, not its main folder)
      const listedPlace = folder !== null && !(at.main !== folder && inside(at.main, folder)) && !(at.worktree && at.place !== folder)
        ? out.flatMap((p) => p.places).find((pl) => pl.folder === folder) : undefined;
      if (listedPlace) { listedPlace.loose.push(view(r, caller)); continue; }
      const listed = out.find((p) => p.places.some((pl) => pl.folder === at.main));
      const project = listed ?? outside.get(at.main) ?? { id: keyFor("project", at.main), name: basename(at.main).replace(/^\./, ""), running: 0, rss: 0, places: [] };
      let place = project.places.find((pl) => pl.folder === at.place);
      if (!place) {
        place = { folder: at.place, branch: at.branch, worktree: at.worktree, missing: at.missing, error: null, servers: [], loose: [] };
        project.places.push(place);
      }
      place.loose.push(view(r, caller));
      if (!listed) outside.set(at.main, project);
    }
    // A place not on the list still has its launch.json: what runs there by an entry goes by that entry's name. Its
    // stopped entries are left out, since Lobby starts only what is in a listed project.
    for (const p of outside.values()) {
      for (const pl of p.places) {
        if (pl.missing) continue;
        const { servers } = await launchesOf(pl.folder);
        const here = pl.loose.map((v) => live.find((r) => r.pid === v.pid)).filter((r): r is Running => r !== undefined);
        const match = assign(here, pl.folder, () => pl.folder, servers);
        for (const [s, r] of match) {
          pl.servers.push({ name: s.name, port: s.port, running: view(r, caller) });
          pl.loose = pl.loose.filter((v) => v.pid !== r.pid);
        }
      }
    }
    // Another copy of an entry, running on another port, goes by the entry's name, still as a loose run.
    for (const pl of [...out, ...outside.values()].flatMap((p) => p.places)) {
      if (pl.missing || pl.loose.length === 0) continue;
      const { servers } = await launchesOf(pl.folder);
      for (const v of pl.loose) {
        const r = live.find((x) => x.pid === v.pid);
        const s = r && servers.find((e) => (r.chain ?? [r.command]).some((c) => runsEntry(c, e, true)));
        if (s) v.entry = s.name;
      }
    }
    const all = [...out, ...outside.values()].map((p) => {
      const runs = p.places.flatMap((pl) => [...pl.servers.flatMap((s) => (s.running ? [s.running] : [])), ...pl.loose]);
      // The main folder first, then worktrees, then deleted folders.
      const rank = (pl: BoardPlace) => (pl.missing ? 2 : pl.worktree ? 1 : 0);
      const places = p.places.filter((pl) => pl.servers.length > 0 || pl.loose.length > 0 || pl.error !== null)
        .sort((a, b) => rank(a) - rank(b));
      return { ...p, places, running: runs.length, rss: runs.reduce((n, r) => n + r.rss, 0) };
    });
    const shown = all.filter((p) => p.places.length > 0).sort((a, b) => b.running - a.running || a.name.localeCompare(b.name));
    const runs = shown.flatMap((p) => p.places.flatMap((pl) => [...pl.servers.flatMap((s) => (s.running ? [s.running] : [])), ...pl.loose]));
    // A place's folder only on the project list, or where a run Lobby started for the caller runs (issue #317).
    const own = new Set(live.filter((r) => mine(r, caller)).map((r) => r.pid));
    const placeView = ({ folder, ...pl }: BoardPlace): ServerPlace => {
      const shows = allFolders.includes(folder) || [...pl.servers.flatMap((s) => (s.running ? [s.running] : [])), ...pl.loose].some((v) => own.has(v.pid));
      return { id: keyFor("place", folder), name: folder.split("/").filter(Boolean).at(-1) ?? folder, ...(shows ? { folder } : {}), ...pl };
    };
    return {
      projects: shown.map((p) => ({ ...p, places: p.places.map(placeView) })), quiet: all.length - shown.length,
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

  // What holds a port, when Lobby may stop it: never Lobby itself.
  const holderAt = (live: Running[], port: number) => {
    const found = live.find((r) => r.ports.includes(port));
    return found && !found.self ? found : null;
  };

  // The microapps whose start is being asked about: one dialog per microapp at a time.
  const asking = new Set<string>();
  // The starts under way, by microapp, folder and entry: a second one while the first has not answered starts nothing.
  const inFlight = new Set<string>();

  // What holds a port, as the board shows it: its project, its entry's name or "", and its program. Never its command
  // line or its folder: on no project of the board, its project is "".
  async function holderOf(r: Running, read: Read): Promise<Holder> {
    const program = programOf(r.command);
    for (const p of (await board(null, read)).projects) {
      for (const pl of p.places) {
        const s = pl.servers.find((x) => x.running?.pid === r.pid);
        if (s) return { pid: r.pid, name: s.name, project: p.name, program };
        const v = pl.loose.find((x) => x.pid === r.pid);
        if (v) return { pid: r.pid, name: v.entry ?? "", project: p.name, program };
      }
    }
    return { pid: r.pid, name: "", project: "", program };
  }

  return {
    board: (caller) => board(caller),
    isProjectFolder,
    // (the key is checked and taken before the first wait, so two calls in the same moment cannot both pass)
    async start(caller, folder, name, o = {}) {
      const key = JSON.stringify([caller, folder, name]);
      if (inFlight.has(key)) return { ok: false, reason: "declined" };
      inFlight.add(key);
      try {
        return await startOnce(caller, folder, name, o);
      } finally {
        inFlight.delete(key);
      }
    },
    async stop(pid) {
      const r = (await running()).find((x) => x.pid === pid);
      return r ? stopTree(r) : false;
    },
    async stopAll() {
      const live = (await board(null)).projects.flatMap((p) => p.places.flatMap((pl) => [...pl.servers.flatMap((s) => (s.running ? [s.running] : [])), ...pl.loose]));
      const all = await running();
      let n = 0;
      for (const v of live) {
        const r = all.find((x) => x.pid === v.pid);
        if (r && (await stopTree(r))) n++;
      }
      return n;
    },
  };

  async function startOnce(caller: string, folder: string, name: string, o: { port?: number; replace?: boolean }): Promise<ServerStart> {
    if (opts.supported === false) return { ok: false, reason: "off" };
    if (!(await isProjectFolder(folder))) return { ok: false, reason: "not-found" };
    const { servers, error } = await launchesOf(folder);
    const server = servers.find((s) => s.name === name);
    if (!server) return { ok: false, reason: error === null ? "not-found" : "unreadable" };
    const live = await running();
    const list = await projects.list();
    const allFolders = list.flatMap((p) => p.places.map((pl) => pl.folder));
    const already = assign(live, folder, (r) => placeOf(r.cwd, allFolders), servers).get(server);
    if (already && (o.port === undefined || already.ports.includes(o.port))) return { ok: true };
    const port = o.port ?? server.port;
    // A taken port is said before any ask, and nothing is stopped yet.
    if (port !== null && (await answers(port))) {
      // (Lobby itself is never offered to be stopped)
      const holder = holderAt(live, port);
      if (!(o.replace && holder)) {
        return { ok: false, reason: "taken", port, next: await freePort(port), holder: holder ? await holderOf(holder, { list, live }) : null };
      }
    }
    const pathDirs = await dirs();
    const launch = await launchOf(folder, server, port, pathDirs);
    if (launch === null) return { ok: false, reason: "no-program" };

    // Lobby's dialog, unless the person approved exactly this start before, from this version of the microapp. A
    // microapp Lobby has no version for is gone or going. "Start" is remembered only while the caller still holds
    // the switch; a failed write starts it this once and asks again next time.
    const version = opts.versionOf(caller);
    if (version === undefined) return { ok: false, reason: "off" };
    const digest = launchDigest(launch);
    if (!opts.approvals.has(caller, folder, name, digest, version)) {
      if (asking.has(caller)) return { ok: false, reason: "declined" };
      asking.add(caller);
      let answer: unknown;
      try {
        answer = await opts.confirm(caller, { folder, name, launch });
      } catch {
        answer = "dont-start";
      } finally {
        asking.delete(caller);
      }
      if (answer !== "start") return { ok: false, reason: "declined" };
      if (!opts.allowed(caller)) return { ok: false, reason: "off" };
      await opts.approvals.add(caller, folder, name, digest, version).catch(() => undefined);
    }

    // Only now is what holds the port stopped, read again, since the dialog may have been open a while.
    if (port !== null && (await answers(port))) {
      const fresh = await running();
      const holder = holderAt(fresh, port);
      if (o.replace && holder) {
        if (!(await stopTree(holder))) return { ok: false, reason: "self" };
      } else {
        return { ok: false, reason: "taken", port, next: await freePort(port), holder: holder ? await holderOf(holder, { list, live: fresh }) : null };
      }
    }
    // (a switch turned off from here on starts nothing, and what was stopped above stays stopped)
    return startServer({ stateDir, folder, server, launch, port, by: caller, baseEnv, pathDirs, now, listensOn, treeOf, holderInside,
      allowed: () => opts.allowed(caller) });
  }
}

async function isDir(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory(); } catch { return false; }
}

// The folder an app keeps for itself, when cwd is in one: a hidden folder in the home folder (~/.some-app), or the
// app's own folder in ~/.local/share, ~/.config or ~/Library/Application Support. Anything else is undefined.
export function appFolderOf(cwd: string, home: string): string | undefined {
  if (!cwd.startsWith(`${home}/`)) return undefined;
  const parts = cwd.slice(home.length + 1).split("/");
  for (const base of [[".local", "share"], [".config"], ["Library", "Application Support"]]) {
    if (parts.length > base.length && base.every((b, i) => parts[i] === b)) return [home, ...parts.slice(0, base.length + 1)].join("/");
  }
  return parts[0].startsWith(".") && parts[0] !== ".local" && parts[0] !== ".config" ? `${home}/${parts[0]}` : undefined;
}
