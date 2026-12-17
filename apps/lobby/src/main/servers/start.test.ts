// Starts the stand-in server (test/fake-server.mjs) for real, through ps and lsof, in a temp "home" folder.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApprovals } from "./approvals";
import { createServers, serversAllowed, systemProgram, systemRun } from "./index";
import type { Projects } from "./projects";
import { answers, type Launch } from "./start";
import { expectMode } from "../../../test/mode";

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fake-server.mjs");

let root: string;
let home: string;
let folder: string;
let state: string;
// The folders on the project list: orbit, unless a test takes it off.
let listed: string[];
// The stand-in dialog: how many times it was asked, and what it answers.
let asks: number;
let answer: "start" | "dont-start";

async function freeTcpPort(): Promise<number> {
  return new Promise((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); });
  });
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "lobby-servers-")));
  home = join(root, "home");
  folder = join(home, "orbit");
  state = join(root, "state");
  await mkdir(join(folder, ".claude"), { recursive: true });
  await mkdir(state);
  listed = [folder];
  asks = 0;
  answer = "start";
});
afterEach(async () => {
  // A server a test started outlives it by design; the test ends it.
  try {
    for (const pid of Object.keys(JSON.parse(await readFile(join(state, "started.json"), "utf8")))) {
      try { process.kill(Number(pid), "SIGKILL"); } catch { /* gone */ }
    }
  } catch { /* none started */ }
  await rm(root, { recursive: true, force: true });
});

const projects = (): Projects => ({
  add() {}, async addPast() {}, async addCodex() {}, folders: () => listed,
  list: async () => listed.map((f) => ({ id: f, name: basename(f), places: [{ folder: f, branch: null, worktree: false }], harnesses: [] })),
  async saved() {},
});
type Confirm = Parameters<typeof createServers>[0]["confirm"];
const make = (over: { confirm?: Confirm; allowed?: () => boolean; versionOf?: () => string | undefined } = {}) => createServers({ stateDir: state, home, projects: projects(),
  run: systemRun(process.env), now: Date.now, self: process.pid, env: { PATH: dirname(process.execPath) }, shell: "/usr/bin/false",
  approvals: createApprovals({ dir: state, grants: { onChange: () => () => undefined } }),
  confirm: over.confirm ?? (async () => { asks++; return answer; }),
  allowed: over.allowed ?? (() => true), versionOf: over.versionOf ?? (() => "1.0.0") });
const approved = async () => (existsSync(join(state, "approved.json")) ? JSON.parse(await readFile(join(state, "approved.json"), "utf8")).probe ?? [] : []);

async function launch(entries: unknown[]) {
  await writeFile(join(folder, ".claude", "launch.json"), JSON.stringify({ configurations: entries }));
}

// A server of the person's own on the port, in a folder on no project, started from a shell that leaves at once, so
// it is no child of this process and is gone, not a zombie, once it exits. more: extra arguments on its command line.
async function holdPort(port: number, more: string[] = []): Promise<number> {
  const elsewhere = join(home, "elsewhere");
  await mkdir(elsewhere, { recursive: true });
  const args = [process.execPath, FAKE, String(port), ...more];
  const line = `${args.map((_a, i) => `"$${i}"`).join(" ")} >/dev/null 2>&1 & echo $!`;
  const pid = Number(execFileSync("/bin/sh", ["-c", line, ...args], { cwd: elsewhere, encoding: "utf8" }).trim());
  await expect.poll(() => answers(port), { timeout: 10_000 }).toBe(true);
  return pid;
}
// (as start.ts judges it: replace's stop returns, short of its SIGKILL, only once this is false for the holder)
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const startedPids = async () => (existsSync(join(state, "started.json")) ? Object.keys(JSON.parse(await readFile(join(state, "started.json"), "utf8"))) : []);
const runsOf = (board: Awaited<ReturnType<ReturnType<typeof make>["board"]>>) =>
  board.projects.flatMap((p) => p.places).flatMap((pl) => [...pl.servers.flatMap((x) => (x.running ? [x.running] : [])), ...pl.loose]);

describe("servers", () => {
  it("starts a launch.json entry detached, lists it on the board, and stops its tree", async () => {
    const port = await freeTcpPort();
    await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port }]);
    const s = make();
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    const kept = JSON.parse(await readFile(join(state, "started.json"), "utf8"));
    expect(Object.values(kept)).toEqual([expect.objectContaining({ folder, name: "web", port })]);
    const server = (await s.board("probe")).projects[0].places[0].servers[0];
    expect(server.name).toBe("web");
    expect(server.running?.ports).toContain(port);
    expect(server.running?.self).toBe(false);
    expect(await s.stop(server.running!.pid)).toBe(true);
    expect(await answers(port)).toBe(false);
  }, 30_000);

  it("a taken port names what holds it and the next free one", async () => {
    const port = await freeTcpPort();
    const holder = createServer().listen(port, "127.0.0.1");
    try {
      await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port }]);
      const answer = await make().start("probe", folder, "web");
      expect(answer).toMatchObject({ ok: false, reason: "taken", port });
      if (!answer.ok && answer.reason === "taken") expect(answer.next).toBeGreaterThan(port);
    } finally {
      holder.close();
    }
  }, 30_000);

  it("a server that quits before it is ready says so, and what it wrote stays in Lobby's log", async () => {
    const port = await freeTcpPort();
    await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port, env: { QUIT_AT_ONCE: "1" } }]);
    expect(await make().start("probe", folder, "web")).toEqual({ ok: false, reason: "quit" });
    const logs = (await readdir(join(state, "logs"))).filter((f) => f.endsWith(".log"));
    const written = await Promise.all(logs.map((f) => readFile(join(state, "logs", f), "utf8")));
    expect(written.some((text) => text.includes("Cannot find module 'made-up'"))).toBe(true);
  }, 30_000);

  it("a folder not on the project list, or an entry not in its launch.json, is refused", async () => {
    await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE], port: 1 }]);
    expect(await make().start("probe", join(home, "elsewhere"), "web")).toEqual({ ok: false, reason: "not-found" });
    expect(await make().start("probe", folder, "nope")).toEqual({ ok: false, reason: "not-found" });
  });

  it("a server on no listed project shows under its repository's main folder: a worktree as its place, a deleted folder marked missing", async () => {
    const atlas = join(home, "atlas");
    const worktree = join(home, "atlas-wt");
    const gone = join(atlas, ".wt", "gone");
    await mkdir(join(gone, "apps"), { recursive: true });
    const git = (...args: string[]) => execFileSync("/usr/bin/git", ["-C", atlas, ...args], { stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first");
    git("worktree", "add", "-q", worktree, "-b", "feature");
    // (each from a shell that leaves at once, as an agent's command does: not under this process, each a tree of its own)
    const pids: number[] = [];
    try {
      for (const cwd of [worktree, join(gone, "apps")]) {
        const port = await freeTcpPort();
        pids.push(Number(execFileSync("/bin/sh", ["-c", `"$0" "$1" "$2" >/dev/null 2>&1 & echo $!`, process.execPath, FAKE, String(port)], { cwd, encoding: "utf8" }).trim()));
        await expect.poll(() => answers(port), { timeout: 10_000 }).toBe(true);
      }
      await rm(gone, { recursive: true, force: true });
      const board = await make().board("probe");
      const project = board.projects.find((p) => p.name === "atlas");
      expect(project?.id).toMatch(/^project-[0-9a-f]{24}$/);
      expect(project?.places.map((pl) => ({ name: pl.name, worktree: pl.worktree, branch: pl.branch, missing: pl.missing, loose: pl.loose.length })))
        .toEqual([
          { name: "atlas-wt", worktree: true, branch: "feature", missing: false, loose: 1 },
          { name: "gone", worktree: true, branch: null, missing: true, loose: 1 },
        ]);
      for (const pl of project?.places ?? []) expect(pl).not.toHaveProperty("folder");
      for (const path of [atlas, worktree, gone]) expect(JSON.stringify(board)).not.toContain(path);
    } finally {
      for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("never stops the process that asks", async () => {
    const port = await freeTcpPort();
    // (an entry that runs it, so the board lists it and Stop all reaches it)
    await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port }]);
    const child = spawn(process.execPath, [FAKE, String(port)], { cwd: folder, stdio: "ignore" });
    try {
      await expect.poll(() => answers(port), { timeout: 10_000 }).toBe(true);
      const s = make();
      const listed = (await s.board("probe")).projects[0].places[0].servers[0].running;
      expect(listed?.pid).toBe(child.pid);
      expect(listed?.self).toBe(true);
      const stopped = await s.stop(child.pid!);
      await s.stopAll();
      // (what is left running is checked first: without the guard, this is where it fails)
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
      expect(await answers(port)).toBe(true);
      expect(stopped).toBe(false);
      expect(await s.stop(process.pid)).toBe(false);
    } finally {
      child.kill("SIGKILL");
    }
  }, 30_000);

  it("an entry with no port whose process never listens is listed, started once, and stopped", async () => {
    await launch([{ name: "idle", runtimeExecutable: process.execPath, runtimeArgs: ["-e", "setInterval(() => {}, 1000)"] }]);
    const s = make();
    expect(await s.start("probe", folder, "idle")).toEqual({ ok: true });
    const entry = (await s.board("probe")).projects[0].places[0].servers[0];
    expect(entry.name).toBe("idle");
    expect(entry.running?.ports).toEqual([]);
    expect(await s.start("probe", folder, "idle")).toEqual({ ok: true });
    expect(await startedPids()).toHaveLength(1);
    const pid = entry.running!.pid;
    expect(await s.stop(pid)).toBe(true);
    await expect.poll(() => alive(pid)).toBe(false);
  }, 30_000);
});

describe("what a microapp is told about a run", () => {
  const web = (port: number) => ({ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port });

  it("a run Lobby started for one microapp is shown in full only to that microapp", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const s = make();
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    const own = (await s.board("probe")).projects[0].places[0].servers[0].running;
    expect(own).toMatchObject({ program: basename(process.execPath), command: expect.stringContaining(FAKE), cwd: folder });
    const other = await s.board("other");
    const run = other.projects[0].places[0].servers[0].running;
    expect(run).toMatchObject({ program: basename(process.execPath), ports: [port] });
    expect(run).not.toHaveProperty("command");
    expect(run).not.toHaveProperty("cwd");
    expect(JSON.stringify(other)).not.toContain(FAKE);
  }, 30_000);

  it("a stranger's process is shown by its program and ports, never its arguments, and holds a port by its program", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const holder = await holdPort(port, ["--api-key=made-up-secret"]);
    try {
      const s = make();
      const board = await s.board("probe");
      expect(JSON.stringify(board)).not.toContain("made-up-secret");
      const run = runsOf(board).find((r) => r.pid === holder);
      expect(run).toMatchObject({ program: basename(process.execPath), ports: [port] });
      expect(run).not.toHaveProperty("command");
      expect(run).not.toHaveProperty("cwd");
      const answer = await s.start("probe", folder, "web");
      expect(answer).toMatchObject({ ok: false, reason: "taken", port });
      expect(JSON.stringify(answer)).not.toContain("made-up-secret");
      const held = answer.ok === false && answer.reason === "taken" ? answer.holder : null;
      expect(Object.keys(held ?? {}).sort()).toEqual(["name", "pid", "program", "project"]);
      expect(held?.program).toBe(basename(process.execPath));
    } finally {
      try { process.kill(holder, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("a run whose note in started.json names no microapp is shown in full to none", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const s = make();
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    const kept = JSON.parse(await readFile(join(state, "started.json"), "utf8")) as Record<string, { by?: string }>;
    for (const note of Object.values(kept)) delete note.by;
    await writeFile(join(state, "started.json"), JSON.stringify(kept));
    const run = (await s.board("probe")).projects[0].places[0].servers[0].running;
    expect(run?.ports).toEqual([port]);
    expect(run).not.toHaveProperty("command");
    expect(run).not.toHaveProperty("cwd");
  }, 30_000);

  it("a stranger's process outside every project and repository gives a microapp no folder, in any field", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const holder = await holdPort(port);
    const elsewhere = join(home, "elsewhere");
    try {
      const s = make();
      const board = await s.board("probe");
      expect(JSON.stringify(board)).not.toContain(elsewhere);
      expect(JSON.stringify(await s.board("other"))).not.toContain(elsewhere);
      const project = board.projects.find((p) => runsOf({ ...board, projects: [p] }).some((r) => r.pid === holder));
      expect(project?.name).toBe("elsewhere");
      expect(project?.id).toMatch(/^project-[0-9a-f]{24}$/);
      const place = project?.places[0];
      expect(place).not.toHaveProperty("folder");
      expect(place?.name).toBe("elsewhere");
      expect(place?.id).toMatch(/^place-[0-9a-f]{24}$/);
      const answer = await s.start("probe", folder, "web");
      expect(answer).toMatchObject({ ok: false, reason: "taken", port });
      expect(JSON.stringify(answer)).not.toContain(elsewhere);
    } finally {
      try { process.kill(holder, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("a microapp keeps the folder of a listed place and of a place where its own run runs, and no other microapp gets the latter", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const s = make();
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    for (const caller of ["probe", "other"]) {
      const orbit = (await s.board(caller)).projects.find((p) => p.name === "orbit");
      expect(orbit?.id).toBe(folder);
      expect(orbit?.places[0].folder).toBe(folder);
    }
    // (off the list, the run keeps running: its place is now on no listed project)
    listed = [];
    const own = (await s.board("probe")).projects.find((p) => p.name === "orbit")?.places[0];
    expect(own?.folder).toBe(folder);
    expect(own?.servers[0].running).toMatchObject({ cwd: folder, command: expect.stringContaining(FAKE) });
    const other = await s.board("other");
    const theirs = other.projects.find((p) => p.name === "orbit")?.places[0];
    expect(theirs?.servers[0].running?.ports).toEqual([port]);
    expect(theirs).not.toHaveProperty("folder");
    expect(JSON.stringify(other)).not.toContain(folder);
  }, 30_000);

  it("the keys of places and projects off the list stay the same across reads and after a restart, from a 0600 key file", async () => {
    const holder = await holdPort(await freeTcpPort());
    const ids = (board: Awaited<ReturnType<ReturnType<typeof make>["board"]>>) => board.projects.flatMap((p) => [p.id, ...p.places.map((pl) => pl.id)]);
    try {
      const s = make();
      const [a, b] = await Promise.all([s.board("probe"), s.board("probe")]);
      const first = ids(a);
      expect(first).toEqual([expect.stringMatching(/^project-[0-9a-f]{24}$/), expect.stringMatching(/^place-[0-9a-f]{24}$/)]);
      expect(ids(b)).toEqual(first);
      expect(ids(await s.board("probe"))).toEqual(first);
      expect(ids(await make().board("probe"))).toEqual(first);
      expectMode((await stat(join(state, "board-key"))), 0o600);
      await rm(join(state, "board-key"));
      const after = ids(await make().board("probe"));
      expect(after).toHaveLength(2);
      expect(after[0]).not.toBe(first[0]);
      expect(after[1]).not.toBe(first[1]);
    } finally {
      try { process.kill(holder, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("serversAllowed is false while the switch is off or the microapp is being removed, and true otherwise", () => {
    const on = new Set(["probe"]);
    const removing = new Set<string>();
    const allowed = serversAllowed({ has: (id, p) => p === "servers" && on.has(id) }, (id) => removing.has(id));
    expect(allowed("probe")).toBe(true);
    expect(allowed("other")).toBe(false);
    removing.add("probe");
    expect(allowed("probe")).toBe(false);
    removing.delete("probe");
    on.delete("probe");
    expect(allowed("probe")).toBe(false);
  });
});

describe("asking before a start", () => {
  const web = (port: number, more: Record<string, unknown> = {}) =>
    ({ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port, ...more });

  it("the first start of an entry asks, and an unchanged second start does not", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const s = make();
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    await s.stopAll();
    expect(await answers(port)).toBe(false);
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    expect(asks).toBe(1);
  }, 30_000);

  it("a changed program, argument, environment or folder asks again", async () => {
    const port = await freeTcpPort();
    await mkdir(join(folder, "sub"));
    await mkdir(join(root, "bin"));
    await symlink(process.execPath, join(root, "bin", "node"));
    const s = make();
    const changes = [{}, { runtimeArgs: [FAKE, String(port), "more"] }, { env: { CHANGED: "1" } }, { cwd: "sub" },
      { runtimeExecutable: join(root, "bin", "node") }];
    for (const [i, change] of changes.entries()) {
      await launch([web(port, change)]);
      expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
      expect(asks).toBe(i + 1);
      await s.stopAll();
      await expect.poll(() => answers(port)).toBe(false);
    }
  }, 60_000);

  it("a start on another port asks again", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const s = make();
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    await s.stopAll();
    const other = await freeTcpPort();
    expect(await s.start("probe", folder, "web", { port: other })).toEqual({ ok: true });
    expect(asks).toBe(2);
    expect(await answers(other)).toBe(true);
  }, 30_000);

  it("Don't start starts nothing and stops nothing, and remembers nothing", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const elsewhere = join(home, "elsewhere");
    await mkdir(elsewhere);
    // (a server of the person's own, in a folder on no project, started from a shell that leaves at once)
    const pid = Number(execFileSync("/bin/sh", ["-c", `"$0" "$1" "$2" >/dev/null 2>&1 & echo $!`, process.execPath, FAKE, String(port)], { cwd: elsewhere, encoding: "utf8" }).trim());
    try {
      await expect.poll(() => answers(port), { timeout: 10_000 }).toBe(true);
      answer = "dont-start";
      const s = make();
      expect(await s.start("probe", folder, "web", { replace: true })).toEqual({ ok: false, reason: "declined" });
      expect(asks).toBe(1);
      expect(await answers(port)).toBe(true);
      expect(await approved()).toEqual([]);
      expect(await s.start("probe", folder, "web", { replace: true })).toEqual({ ok: false, reason: "declined" });
      expect(asks).toBe(2);
    } finally {
      try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("an entry already running, a taken port without replace, or a missing program asks nothing", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    expect(await make().start("probe", folder, "web")).toEqual({ ok: true });
    expect(asks).toBe(1);
    // (its approval gone, so only the running entry can keep it from asking)
    await rm(join(state, "approved.json"));
    expect(await make().start("probe", folder, "web")).toEqual({ ok: true });
    expect(asks).toBe(1);
    await make().stopAll();

    const taken = await freeTcpPort();
    const holder = createServer().listen(taken, "127.0.0.1");
    try {
      await launch([web(taken)]);
      expect(await make().start("probe", folder, "web")).toMatchObject({ ok: false, reason: "taken", port: taken });
    } finally {
      holder.close();
    }
    expect(asks).toBe(1);

    await launch([web(await freeTcpPort(), { runtimeExecutable: "no-such-program-anywhere" })]);
    expect(await make().start("probe", folder, "web")).toEqual({ ok: false, reason: "no-program" });
    expect(asks).toBe(1);
  }, 30_000);

  it("a switch turned off while the dialog is open starts nothing and remembers nothing", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    let on = true;
    const s = make({ confirm: async () => { asks++; on = false; return "start"; }, allowed: () => on });
    expect(await s.start("probe", folder, "web")).toEqual({ ok: false, reason: "off" });
    expect(asks).toBe(1);
    expect(await answers(port)).toBe(false);
    expect(await approved()).toEqual([]);
  }, 30_000);

  it("a switch turned off between replace's stop and the start starts nothing, and what was stopped stays stopped", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const holder = await holdPort(port);
    try {
      const before = await startedPids();
      // (the switch goes off once the holder is gone: after the stop, before the spawn)
      const s = make({ allowed: () => alive(holder) });
      expect(await s.start("probe", folder, "web", { replace: true })).toEqual({ ok: false, reason: "off" });
      expect(asks).toBe(1);
      expect(alive(holder)).toBe(false);
      expect(await answers(port)).toBe(false);
      expect(await startedPids()).toEqual(before);
    } finally {
      try { process.kill(holder, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("with a remembered approval, a switch turned off between replace's stop and the start starts nothing and asks nothing", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    expect(await make().start("probe", folder, "web")).toEqual({ ok: true });
    await make().stopAll();
    await expect.poll(() => answers(port)).toBe(false);
    expect(asks).toBe(1);
    const holder = await holdPort(port);
    try {
      const before = await startedPids();
      const s = make({ allowed: () => alive(holder) });
      expect(await s.start("probe", folder, "web", { replace: true })).toEqual({ ok: false, reason: "off" });
      expect(asks).toBe(1);
      expect(alive(holder)).toBe(false);
      expect(await answers(port)).toBe(false);
      expect(await startedPids()).toEqual(before);
    } finally {
      try { process.kill(holder, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("the same version does not ask again, and another version of the microapp asks again", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const asked: Launch[] = [];
    let version = "1.0.0";
    const s = make({ confirm: async (_caller, ask) => { asks++; asked.push(ask.launch); return "start"; }, versionOf: () => version });
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    await s.stopAll();
    await expect.poll(() => answers(port)).toBe(false);
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    expect(asks).toBe(1);
    await s.stopAll();
    await expect.poll(() => answers(port)).toBe(false);
    version = "1.1.0";
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    expect(asks).toBe(2);
    expect(asked[1]).toEqual(asked[0]);
  }, 30_000);

  it("a microapp Lobby has no version for starts nothing and asks nothing", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    expect(await make({ versionOf: () => undefined }).start("probe", folder, "web")).toEqual({ ok: false, reason: "off" });
    expect(asks).toBe(0);
    expect(await answers(port)).toBe(false);
  }, 30_000);

  it("a second start while one is being asked about is declined without a second dialog", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    let entered!: () => void;
    const inDialog = new Promise<void>((ok) => { entered = ok; });
    let release!: (a: "start" | "dont-start") => void;
    const s = make({ confirm: () => { asks++; entered(); return new Promise((ok) => { release = ok; }); } });
    const first = s.start("probe", folder, "web");
    await inDialog;
    expect(await s.start("probe", folder, "web")).toEqual({ ok: false, reason: "declined" });
    expect(asks).toBe(1);
    release("dont-start");
    expect(await first).toEqual({ ok: false, reason: "declined" });
    expect(await answers(port)).toBe(false);
  }, 30_000);

  it("two starts of the same entry at once start it once, and the second is declined", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const s = make();
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    await s.stopAll();
    await expect.poll(() => answers(port)).toBe(false);
    const both = await Promise.all([s.start("probe", folder, "web"), s.start("probe", folder, "web")]);
    expect(both).toContainEqual({ ok: true });
    expect(both).toContainEqual({ ok: false, reason: "declined" });
    expect(asks).toBe(1);
    expect(await startedPids()).toHaveLength(1);
  }, 30_000);

  it("replace with Start stops the holder only after the dialog, and the port answers from the new server", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    const holder = await holdPort(port);
    try {
      let heldAtAsk: boolean | undefined;
      const s = make({ confirm: async () => { asks++; heldAtAsk = alive(holder) && (await answers(port)); return "start"; } });
      expect(await s.start("probe", folder, "web", { replace: true })).toEqual({ ok: true });
      expect(heldAtAsk).toBe(true);
      expect(alive(holder)).toBe(false);
      const pids = await startedPids();
      expect(pids).toHaveLength(1);
      const run = (await s.board("probe")).projects[0].places[0].servers[0].running;
      expect(run?.pid).toBe(Number(pids[0]));
      expect(run?.ports).toContain(port);
      expect(await answers(port)).toBe(true);
    } finally {
      try { process.kill(holder, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("the port is read again after the dialog: one taken while it was open, without replace, is said and nothing starts", async () => {
    const port = await freeTcpPort();
    await launch([web(port)]);
    let holder: number | undefined;
    const s = make({ confirm: async () => { asks++; holder = await holdPort(port); return "start"; } });
    try {
      const before = await startedPids();
      expect(await s.start("probe", folder, "web")).toMatchObject({ ok: false, reason: "taken", port });
      expect(await startedPids()).toEqual(before);
      expect(alive(holder!)).toBe(true);
      expect(await answers(port)).toBe(true);
    } finally {
      if (holder !== undefined) try { process.kill(holder, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("the loader and runtime variables in an entry's env never reach the server", async () => {
    const port = await freeTcpPort();
    const out = join(root, "env.json");
    const dropped = { DYLD_INSERT_LIBRARIES: "/made/up.dylib", LD_PRELOAD: "/made/up.so", NODE_OPTIONS: "--max-old-space-size=200",
      BASH_ENV: "/made/up.sh", ENV: "/made/up.sh", PYTHONSTARTUP: "/made/up.py", PYTHONPATH: "/made/up", PERL5OPT: "-Mmadeup",
      PERL5LIB: "/made/up", RUBYOPT: "-rmadeup", RUBYLIB: "/made/up", GIT_SSH_COMMAND: "/made/up",
      JAVA_TOOL_OPTIONS: "-Dmade=up", _JAVA_OPTIONS: "-Dmade=up", JDK_JAVA_OPTIONS: "-Dmade=up", NODE_PATH: "/made/up", PYTHONHOME: "/made/up",
      PYTHONINSPECT: "1", PERL5DB: "made up", RUBYGEMS_GEMDEPS: "-", GIT_CONFIG_GLOBAL: "/made/up" };
    await launch([web(port, { env: { ENV_OUT: out, KEEP_ME: "kept", ...dropped } })]);
    expect(await make().start("probe", folder, "web")).toEqual({ ok: true });
    const env = JSON.parse(await readFile(out, "utf8")) as Record<string, string>;
    expect(env.KEEP_ME).toBe("kept");
    for (const name of Object.keys(dropped)) expect(env).not.toHaveProperty(name);
  }, 30_000);
});

describe("where the scan's programs live", () => {
  it("macOS keeps its paths, Linux finds lsof in /usr/bin when /usr/sbin has none, and Windows finds git on the PATH", () => {
    expect(systemProgram("/usr/sbin/lsof", "darwin", () => false)).toBe("/usr/sbin/lsof");
    expect(systemProgram("/usr/sbin/lsof", "linux", () => false)).toBe("/usr/bin/lsof");
    expect(systemProgram("/usr/sbin/lsof", "linux", () => true)).toBe("/usr/sbin/lsof");
    expect(systemProgram("/bin/ps", "linux", () => false)).toBe("/bin/ps");
    expect(systemProgram("/usr/bin/git", "win32")).toBe("git");
    expect(systemProgram("/bin/ps", "win32")).toBe("/bin/ps");
  });
});
