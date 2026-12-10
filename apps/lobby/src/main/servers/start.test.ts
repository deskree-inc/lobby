// Starts the stand-in server (test/fake-server.mjs) for real, through ps and lsof, in a temp "home" folder.
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApprovals } from "./approvals";
import { createServers, systemRun } from "./index";
import type { Projects } from "./projects";
import { answers, type Launch } from "./start";

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fake-server.mjs");

let root: string;
let home: string;
let folder: string;
let state: string;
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
  add() {}, async addPast() {}, async addCodex() {}, folders: () => [folder],
  list: async () => [{ id: folder, name: "orbit", places: [{ folder, branch: null, worktree: false }] }],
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

describe("servers", () => {
  it("starts a launch.json entry detached, lists it on the board, and stops its tree", async () => {
    const port = await freeTcpPort();
    await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port }]);
    const s = make();
    expect(await s.start("probe", folder, "web")).toEqual({ ok: true });
    const kept = JSON.parse(await readFile(join(state, "started.json"), "utf8"));
    expect(Object.values(kept)).toEqual([expect.objectContaining({ folder, name: "web", port })]);
    const server = (await s.board()).projects[0].places[0].servers[0];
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

  it("a server that quits before it is ready says so, with the last lines it wrote, colour codes taken out", async () => {
    const port = await freeTcpPort();
    await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port, env: { QUIT_AT_ONCE: "1" } }]);
    expect(await make().start("probe", folder, "web")).toEqual({ ok: false, reason: "quit", log: "Error: Cannot find module 'made-up'" });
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
      const project = (await make().board()).projects.find((p) => p.id === atlas);
      expect(project?.name).toBe("atlas");
      expect(project?.places.map((pl) => ({ folder: pl.folder, worktree: pl.worktree, branch: pl.branch, missing: pl.missing, loose: pl.loose.length })))
        .toEqual([
          { folder: worktree, worktree: true, branch: "feature", missing: false, loose: 1 },
          { folder: gone, worktree: true, branch: null, missing: true, loose: 1 },
        ]);
    } finally {
      for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  it("never stops the process that asks", async () => {
    expect(await make().stop(process.pid)).toBe(false);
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

  // A server of the person's own on the port, in a folder on no project, started from a shell that leaves at once, so
  // it is no child of this process and is gone, not a zombie, once it exits.
  async function holdPort(port: number): Promise<number> {
    const elsewhere = join(home, "elsewhere");
    await mkdir(elsewhere, { recursive: true });
    const pid = Number(execFileSync("/bin/sh", ["-c", `"$0" "$1" "$2" >/dev/null 2>&1 & echo $!`, process.execPath, FAKE, String(port)], { cwd: elsewhere, encoding: "utf8" }).trim());
    await expect.poll(() => answers(port), { timeout: 10_000 }).toBe(true);
    return pid;
  }
  // (as start.ts judges it: replace's stop returns, short of its SIGKILL, only once this is false for the holder)
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const startedPids = async () => (existsSync(join(state, "started.json")) ? Object.keys(JSON.parse(await readFile(join(state, "started.json"), "utf8"))) : []);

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
