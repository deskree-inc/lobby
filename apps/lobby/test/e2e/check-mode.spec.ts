import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// `lobby check --tools` starts the built app in check mode. Every test works on temp copies of tool-probe, and every
// launch names temp folders for the profile and the Claude Code settings. Nothing here reads or writes a real one.
const LOBBY = path.join(__dirname, "../..");
const TOOL = path.join(LOBBY, "out", "cli", "lobby.mjs");
const PROBE = path.join(LOBBY, "test", "fixtures", "microapps", "tool-probe");
// The Electron executable, from the package itself, as Playwright finds it.
const ELECTRON = require("electron") as unknown as string;
const VITE_PKG = require.resolve("vite/package.json");
const VITE = path.join(path.dirname(VITE_PKG), (JSON.parse(fs.readFileSync(VITE_PKG, "utf8")) as { bin: { vite: string } }).bin.vite);

interface Run { code: number | null; stdout: string; stderr: string; ms: number }
interface Finding { level: string; code: string; message: string }
interface Report { ok: boolean; findings: Finding[] }

let temps: string[] = [];

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

// A temp copy of tool-probe, its main.js replaced when a test gives one.
function copy(mainJs?: string): string {
  const dir = path.join(temp("lobby-check-fixture-"), "tool-probe");
  fs.cpSync(PROBE, dir, { recursive: true });
  if (mainJs !== undefined) fs.writeFileSync(path.join(dir, "main.js"), mainJs);
  return dir;
}

// A page whose script never returns, so it never finishes loading.
const HANGS = "for (;;) {}\n";

// A profile folder for a launch that starts the app itself, holding one file of the test's own. Check mode deletes
// nothing, so the file is still there afterwards; the test removes the folder once the app has exited.
function profile(parent = os.tmpdir()): string {
  const dir = fs.mkdtempSync(path.join(parent, "lobby-check-e2e-profile-"));
  temps.push(dir);
  fs.writeFileSync(path.join(dir, "kept.txt"), "the test's own file");
  return dir;
}
const kept = (dir: string) => fs.readFileSync(path.join(dir, "kept.txt"), "utf8") === "the test's own file";

// Starts the built app directly, with Node's child_process, and gives its exit code and standard output.
function launchApp(args: string[], env = launchEnv()): { child: ReturnType<typeof spawn>; done: Promise<{ code: number | null; stdout: string }> } {
  const child = spawn(ELECTRON, [LOBBY, ...args], { env, stdio: ["ignore", "pipe", "ignore"] });
  let stdout = "";
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  const done = new Promise<{ code: number | null; stdout: string }>((resolve) => child.on("close", (code) => resolve({ code, stdout })));
  return { child, done };
}

// Quiet, as launchLobby's starts are: the app and the lobby command that starts it never take the front.
const launchEnv = (extra: Record<string, string> = {}) => ({
  ...process.env,
  LOBBY_E2E_QUIET: "1",
  LOBBY_USER_DATA: temp("lobby-check-userdata-"),
  LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-check-claude-"), "settings.json"),
  ...extra,
});

function run(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<Run> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: LOBBY, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
  });
}

const lobby = (args: string[], env = launchEnv()) => run(process.execPath, [TOOL, ...args], env);
const report = (result: Run) => JSON.parse(result.stdout) as Report;

// Each file and its contents, by its path inside the folder.
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(dir, file)] = fs.readFileSync(file, "base64");
  }
  return files;
}

test.beforeAll(async () => {
  const result = await run(process.execPath, [VITE, "build", "--config", "vite.cli.config.ts", "--logLevel", "warn"]);
  expect(result.code, result.stdout + result.stderr).toBe(0);
});

test.afterEach(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

test("check --tools of tool-probe reports sneak as tool-not-listed", async () => {
  const result = await lobby(["check", copy(), "--tools", "--json"]);
  expect(result.code, result.stderr).toBe(0);
  const { ok, findings } = report(result);
  const unlisted = findings.filter((f) => f.code === "tool-not-listed");
  expect(unlisted).toHaveLength(1);
  expect(unlisted[0]!.level).toBe("warning");
  expect(unlisted[0]!.message).toContain("sneak");
  expect(findings.some((f) => f.code === "tool-not-registered")).toBe(false);
  expect(ok).toBe(true);
});

test("a fixture listing a tool its page never registers reports tool-not-registered", async () => {
  const result = await lobby(["check", copy("document.body.dataset.done = \"yes\";\n"), "--tools", "--json"]);
  expect(result.code, result.stderr).toBe(1);
  const { ok, findings } = report(result);
  const unregistered = findings.filter((f) => f.code === "tool-not-registered");
  expect(unregistered).toHaveLength(1);
  expect(unregistered[0]!.level).toBe("error");
  expect(unregistered[0]!.message).toContain("echo");
  expect(ok).toBe(false);
});

test("check mode writes nothing to the config folder and opens no port", async () => {
  const fixture = copy(HANGS);
  const before = snapshot(fixture);
  const env = launchEnv();
  const dir = profile();
  // Spawned directly: Playwright's launcher adds debugging ports of its own.
  const { child, done } = launchApp([`--user-data-dir=${dir}`, "--lobby-check", fixture], env);
  let alive = true;
  const exited = done.then(() => { alive = false; });
  let polls = 0;
  const listening: string[] = [];
  while (alive) {
    let pids = [String(child.pid)];
    try {
      pids = [...pids, ...execFileSync("pgrep", ["-P", String(child.pid)], { encoding: "utf8" }).split("\n").filter((p) => p !== "")];
    } catch {
      // pgrep exits 1 when the app has no child yet.
    }
    let out = "";
    try {
      out = execFileSync("lsof", ["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-p", pids.join(",")], { encoding: "utf8" });
    } catch (e) {
      // lsof exits 1 when it finds nothing; its output is still read.
      out = String((e as { stdout?: string }).stdout ?? "");
    }
    if (out.includes("LISTEN")) listening.push(out);
    if (alive) polls += 1;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await exited;
  expect(polls).toBeGreaterThan(0);
  expect(listening).toEqual([]);
  expect(fs.readdirSync(env.LOBBY_USER_DATA)).toEqual([]);
  expect(snapshot(fixture)).toEqual(before);
  expect(kept(dir)).toBe(true);
});

test("check mode started without a --user-data-dir inside the temp folder refuses and deletes nothing", async () => {
  const fixture = copy();
  const before = snapshot(fixture);
  const none = await launchApp(["--lobby-check", fixture]).done;
  expect(none).toEqual({ code: 1, stdout: "" });

  // A folder outside the system temp folder, in the app's git-ignored build folder.
  const results = path.join(LOBBY, "out", "test-results");
  fs.mkdirSync(results, { recursive: true });
  const outside = profile(results);
  const refused = await launchApp([`--user-data-dir=${outside}`, "--lobby-check", fixture]).done;
  expect(refused).toEqual({ code: 1, stdout: "" });
  expect(fs.readdirSync(outside)).toEqual(["kept.txt"]);
  expect(kept(outside)).toBe(true);
  expect(snapshot(fixture)).toEqual(before);
});

test("a page that never finishes loading is reported after the wait and the app exits", async () => {
  const fixture = copy(HANGS);
  const result = await lobby(["check", fixture, "--tools", "--json"]);
  expect(result.ms).toBeLessThan(15_000);
  expect(result.code, result.stderr).toBe(1);
  const { findings } = report(result);
  const unregistered = findings.filter((f) => f.code === "tool-not-registered");
  expect(unregistered).toHaveLength(1);
  expect(unregistered[0]!.message).toContain("echo");
  expect(unregistered[0]!.message).toMatch(/did not finish loading/);
  let found = "";
  try {
    found = execFileSync("pgrep", ["-f", "--", `--lobby-check ${fixture}`], { encoding: "utf8" });
  } catch {
    // pgrep exits 1 when no process matches.
  }
  expect(found).toBe("");
});

test("check mode keeps Chromium's profile in a new temp folder", async () => {
  // Where the profile is, read during the wait.
  const env = launchEnv();
  const dir = profile();
  const app = await launchLobby({ args: [".", `--user-data-dir=${dir}`, "--lobby-check", copy(HANGS)], env });
  const exited = new Promise((resolve) => app.process().once("exit", resolve));
  try {
    const paths = await app.evaluate(({ app: a }) => ({
      userData: a.getPath("userData"), sessionData: a.getPath("sessionData"), appData: a.getPath("appData"),
    }));
    const real = (p: string) => fs.realpathSync(p);
    const tmp = real(os.tmpdir()) + path.sep;
    const appData = real(paths.appData) + path.sep;
    for (const p of [paths.userData, paths.sessionData]) {
      expect(real(p).startsWith(tmp)).toBe(true);
      expect(real(p).startsWith(appData)).toBe(false);
      expect(real(p)).not.toBe(real(env.LOBBY_USER_DATA));
      expect(real(p)).toBe(real(dir));
    }
    // Left to exit by itself after the wait. The folder is the test's, removed once the app has exited.
    await exited;
  } finally {
    await app.close().catch(() => undefined);
  }
  expect(kept(dir)).toBe(true);

  // The tool makes the profile and removes it once the app has closed.
  const tmpdir = temp("lobby-check-tmpdir-");
  const result = await lobby(["check", copy(), "--tools"], launchEnv({ TMPDIR: tmpdir }));
  expect(result.code, result.stderr).toBe(0);
  expect(fs.readdirSync(tmpdir).filter((name) => name.startsWith("lobby-check-profile-"))).toEqual([]);
});
