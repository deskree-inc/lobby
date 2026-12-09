import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProjects } from "./projects";

let root: string;
let home: string;
let state: string;
const noGit = async () => "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-projects-"));
  home = join(root, "home");
  state = join(root, "state");
  await mkdir(join(home, "code", "orbit"), { recursive: true });
  await mkdir(join(home, "code", "atlas"), { recursive: true });
  await mkdir(state);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const make = () => createProjects({ dir: state, home, run: noGit, now: () => 0 });
const settle = () => new Promise((r) => setTimeout(r, 50));

describe("projects", () => {
  it("keeps a session's folder inside the home folder, and nothing else", async () => {
    const p = await make();
    p.add(join(home, "code", "orbit"));
    p.add(join(home, "code", "orbit") + "/");
    p.add(home);
    p.add(join(home, "Library", "Thing"));
    p.add("/etc");
    p.add("relative/path");
    p.add(42);
    expect(p.folders()).toEqual([join(home, "code", "orbit")]);
  });

  it("saves the list privately, folders only, and reads it back", async () => {
    const p = await make();
    p.add(join(home, "code", "orbit"));
    await settle();
    expect(JSON.parse(await readFile(join(state, "projects.json"), "utf8"))).toEqual({ folders: [join(home, "code", "orbit")] });
    expect((await stat(join(state, "projects.json"))).mode & 0o777).toBe(0o600);
    expect((await make()).folders()).toEqual([join(home, "code", "orbit")]);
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
    await settle();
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
    const p = await createProjects({ dir: state, home, run: noGit, now: () => clock, past: { claude: [claude], codex: [codex] } });
    expect(p.folders()).toEqual([]);
    expect((await p.list()).map((x) => x.name).sort()).toEqual(["atlas", "orbit"]);
    await mkdir(join(home, "code", "later"), { recursive: true });
    await writeFile(join(codex, "sessions", "2026", "12", "01", "rollout-2.jsonl"), JSON.stringify({ cwd: join(home, "code", "later") }));
    clock = 30_000;
    expect((await p.list()).map((x) => x.name)).not.toContain("later");
    clock = 60_000;
    expect((await p.list()).map((x) => x.name)).toContain("later");
    await settle();
    expect(await readFile(join(state, "projects.json"), "utf8")).not.toContain("not kept");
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
});
