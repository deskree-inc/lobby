import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HARNESS_IDS } from "../../shared/harness-ids";
import { systemRun } from "./index";
import { createProjects, type Projects } from "./projects";
import { expectMode } from "../../../test/mode";

let root: string;
let home: string;
let state: string;
let made: Projects[] = [];
const noGit = async () => "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-projects-"));
  home = join(root, "home");
  state = join(root, "state");
  await mkdir(join(home, "code", "orbit"), { recursive: true });
  await mkdir(join(home, "code", "atlas"), { recursive: true });
  await mkdir(state);
});
// Every list a test made has finished saving before its folder goes, even when the test failed partway.
afterEach(async () => {
  for (const p of made) await p.saved();
  made = [];
  await rm(root, { recursive: true, force: true });
});

const create = async (opts: Parameters<typeof createProjects>[0]) => {
  const p = await createProjects(opts);
  made.push(p);
  return p;
};
const make = () => create({ dir: state, home, run: noGit, now: () => 0 });

describe("projects", () => {
  it("keeps a session's folder inside the home folder, and nothing else", async () => {
    const p = await make();
    p.add(join(home, "code", "orbit"));
    p.add(join(home, "code", "orbit") + "/");
    p.add(home);
    p.add(join(home, process.platform === "win32" ? "AppData" : "Library", "Thing"));
    p.add("/etc");
    p.add("relative/path");
    p.add(42);
    expect(p.folders()).toEqual([join(home, "code", "orbit")]);
  });

  it("saves the list privately, folders only, and reads it back", async () => {
    const p = await make();
    p.add(join(home, "code", "orbit"));
    await p.saved();
    expect(JSON.parse(await readFile(join(state, "projects.json"), "utf8"))).toEqual({ folders: [join(home, "code", "orbit")], agents: {} });
    expectMode((await stat(join(state, "projects.json"))), 0o600);
    expect((await make()).folders()).toEqual([join(home, "code", "orbit")]);
  });

  it("keeps every agent Lobby knows that ran in a folder, in Settings' order, and reads them back", async () => {
    const p = await make();
    for (const id of [...HARNESS_IDS].reverse()) p.add(join(home, "code", "orbit"), id);
    await p.saved();
    expect((await (await make()).list())[0]!.harnesses).toEqual(HARNESS_IDS);
  });

  it("reads only the working folder from Claude Code's past session files", async () => {
    const claude = join(root, "claude");
    await mkdir(join(claude, "projects", "-orbit"), { recursive: true });
    await mkdir(join(claude, "projects", "-nothing"), { recursive: true });
    const lines = [
      JSON.stringify({ type: "summary", summary: "not kept" }),
      JSON.stringify({ type: "user", cwd: join(home, "code", "orbit"), message: { content: "not kept" } }),
    ];
    await writeFile(join(claude, "projects", "-orbit", "a.jsonl"), lines.join("\n"));
    await writeFile(join(claude, "projects", "-nothing", "b.jsonl"), JSON.stringify({ type: "summary" }));
    const p = await make();
    await p.addPast(claude);
    expect(p.folders()).toEqual([join(home, "code", "orbit")]);
    await p.saved();
    expect(await readFile(join(state, "projects.json"), "utf8")).not.toContain("not kept");
  });

  it("reads Claude Code's and Codex's past sessions when the list is asked for, connected or not, once a minute at most", async () => {
    const claude = join(root, "claude");
    const codex = join(root, "codex");
    await mkdir(join(claude, "projects", "-orbit"), { recursive: true });
    await writeFile(join(claude, "projects", "-orbit", "a.jsonl"), JSON.stringify({ cwd: join(home, "code", "orbit") }));
    await mkdir(join(codex, "sessions", "2026", "12", "01"), { recursive: true });
    await writeFile(join(codex, "sessions", "2026", "12", "01", "rollout-1.jsonl"),
      JSON.stringify({ type: "session_meta", payload: { cwd: join(home, "code", "atlas"), instructions: "not kept" } }));
    let clock = 0;
    const p = await create({ dir: state, home, run: noGit, now: () => clock, past: { claude: [claude], codex: [codex] } });
    expect(p.folders()).toEqual([]);
    expect((await p.list()).map((x) => x.name).sort()).toEqual(["atlas", "orbit"]);
    await mkdir(join(home, "code", "later"), { recursive: true });
    await writeFile(join(codex, "sessions", "2026", "12", "01", "rollout-2.jsonl"), JSON.stringify({ cwd: join(home, "code", "later") }));
    clock = 30_000;
    expect((await p.list()).map((x) => x.name)).not.toContain("later");
    clock = 60_000;
    expect((await p.list()).map((x) => x.name)).toContain("later");
    await p.saved();
    expect(await readFile(join(state, "projects.json"), "utf8")).not.toContain("not kept");
  });

  it("keeps which agents ran in each project: the hook's harness, or the agent whose past sessions named it (ADR 0058)", async () => {
    const claude = join(root, "claude");
    const codex = join(root, "codex");
    await mkdir(join(claude, "projects", "-orbit"), { recursive: true });
    await writeFile(join(claude, "projects", "-orbit", "a.jsonl"), JSON.stringify({ cwd: join(home, "code", "orbit") }));
    await mkdir(join(codex, "sessions", "2026", "12", "01"), { recursive: true });
    await writeFile(join(codex, "sessions", "2026", "12", "01", "r.jsonl"), JSON.stringify({ cwd: join(home, "code", "orbit") }));
    const p = await create({ dir: state, home, run: noGit, now: () => 0, past: { claude: [claude], codex: [codex] } });
    p.add(join(home, "code", "atlas"), "cursor");
    p.add(join(home, "code", "atlas"), "nobody" as never);
    const list = await p.list();
    expect(list.find((x) => x.name === "orbit")?.harnesses).toEqual(["claude-code", "codex"]);
    expect(list.find((x) => x.name === "atlas")?.harnesses).toEqual(["cursor"]);
    await p.saved();
    const again = await create({ dir: state, home, run: noGit, now: () => 0 });
    expect((await again.list()).find((x) => x.name === "atlas")?.harnesses).toEqual(["cursor"]);
  });

  it("a folder outside git is a project of its own; a missing folder is left out", async () => {
    const p = await make();
    p.add(join(home, "code", "orbit"));
    p.add(join(home, "code", "atlas"));
    p.add(join(home, "code", "gone"));
    const list = await p.list();
    expect(list.map((x) => x.name).sort()).toEqual(["atlas", "orbit"]);
    expect(list.find((x) => x.name === "orbit")?.places).toEqual([{ folder: join(home, "code", "orbit"), branch: null, worktree: false }]);
  });

  // git on Windows writes "C:/Users/…" where a session's folder is "C:\\Users\\…".
  it("a repository and its worktree are one project, each place written as a session's folder is", async () => {
    // (by its real name: the system's temporary folder can have a second one, on macOS and Windows alike)
    const real = realpathSync.native(home), main = join(real, "code", "orbit"), other = join(real, "code", "orbit-fix");
    const git = (...args: string[]) => execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "first");
    git("worktree", "add", "-q", "-b", "fix", other);
    const p = await create({ dir: state, home: real, run: systemRun(process.env), now: () => 0 });
    p.add(main);
    p.add(other);
    if (process.platform === "win32") p.add(main[0].toLowerCase() + main.slice(1));
    expect(p.folders()).toHaveLength(process.platform === "win32" ? 3 : 2);
    const list = await p.list();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("orbit");
    expect(list[0].places).toEqual([{ folder: main, branch: "main", worktree: false }, { folder: other, branch: "fix", worktree: true }]);
  });

  it("once saved() resolves, the list is written and no temporary file is left", async () => {
    const p = await make();
    p.add(join(home, "code", "orbit"));
    await p.saved();
    expect(JSON.parse(await readFile(join(state, "projects.json"), "utf8"))).toEqual({ folders: [join(home, "code", "orbit")], agents: {} });
    expect((await readdir(state)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("saved() also waits for a save queued after an earlier one has begun writing", async () => {
    const p = await make();
    p.add(join(home, "code", "orbit"));
    await new Promise((r) => setImmediate(r));
    const w = p.saved();
    p.add(join(home, "code", "atlas"));
    await w;
    expect(JSON.parse(await readFile(join(state, "projects.json"), "utf8"))).toEqual({ folders: [join(home, "code", "orbit"), join(home, "code", "atlas")], agents: {} });
  });
});
