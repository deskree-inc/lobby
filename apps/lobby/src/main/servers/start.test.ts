// Starts the stand-in server (test/fake-server.mjs) for real, through ps and lsof, in a temp "home" folder.
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServers, systemRun } from "./index";
import type { Projects } from "./projects";
import { answers } from "./start";

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fake-server.mjs");

let root: string;
let home: string;
let folder: string;
let state: string;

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
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const projects = (): Projects => ({
  add() {}, async addPast() {}, async addCodex() {}, folders: () => [folder],
  list: async () => [{ id: folder, name: "orbit", places: [{ folder, branch: null, worktree: false }] }],
});
const make = () => createServers({ stateDir: state, home, projects: projects(), run: systemRun(process.env), now: Date.now,
  self: process.pid, env: { PATH: dirname(process.execPath) }, shell: "/usr/bin/false" });

async function launch(entries: unknown[]) {
  await writeFile(join(folder, ".claude", "launch.json"), JSON.stringify({ configurations: entries }));
}

describe("servers", () => {
  it("starts a launch.json entry detached, lists it on the board, and stops its tree", async () => {
    const port = await freeTcpPort();
    await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port }]);
    const s = make();
    expect(await s.start(folder, "web")).toEqual({ ok: true });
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
      const answer = await make().start(folder, "web");
      expect(answer).toMatchObject({ ok: false, reason: "taken", port });
      if (!answer.ok && answer.reason === "taken") expect(answer.next).toBeGreaterThan(port);
    } finally {
      holder.close();
    }
  }, 30_000);

  it("a server that quits before it is ready says so, with the last lines it wrote, colour codes taken out", async () => {
    const port = await freeTcpPort();
    await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE, String(port)], port, env: { QUIT_AT_ONCE: "1" } }]);
    expect(await make().start(folder, "web")).toEqual({ ok: false, reason: "quit", log: "Error: Cannot find module 'made-up'" });
  }, 30_000);

  it("a folder not on the project list, or an entry not in its launch.json, is refused", async () => {
    await launch([{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [FAKE], port: 1 }]);
    expect(await make().start(join(home, "elsewhere"), "web")).toEqual({ ok: false, reason: "not-found" });
    expect(await make().start(folder, "nope")).toEqual({ ok: false, reason: "not-found" });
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
