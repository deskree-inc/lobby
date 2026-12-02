import { spawn } from "node:child_process";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../../scripts/measure-footprint.mjs", import.meta.url));
const FIXTURE_MICROAPPS = fileURLToPath(new URL("./fixtures/microapps", import.meta.url));
// Made-up paths that are not temp paths.
const CALLER_SETTINGS = "/x/settings.json";
const CALLER_CONFIG_DIR = "/y";
const TIMEOUT = 10_000;

interface Run { code: number | null; stdout: string; stderr: string }
interface Plan {
  board: string;
  env: Record<string, string>;
  files: { path: string; content: unknown }[];
}

let dir: string;

beforeEach(async () => {
  // The script's TMPDIR: every temp path it prints must lie inside it, and it must be empty afterwards.
  dir = await realpath(await mkdtemp(join(tmpdir(), "lobby-measure-test-")));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function runScript(args: string[], extra: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, TMPDIR: dir, ...extra },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function dryRun(board: string, extra: Record<string, string> = {}): Promise<Plan> {
  const run = await runScript(["--board", board, "--dry-run"], extra);
  expect(run.code, run.stderr).toBe(0);
  return JSON.parse(run.stdout) as Plan;
}

describe("measure-footprint --dry-run", () => {
  it("LOBBY_CLAUDE_SETTINGS is always a temp path, whatever the caller's environment holds", async () => {
    for (const board of ["empty", "probe"]) {
      const plan = await dryRun(board, { LOBBY_CLAUDE_SETTINGS: CALLER_SETTINGS, CLAUDE_CONFIG_DIR: CALLER_CONFIG_DIR });
      const settings = plan.env.LOBBY_CLAUDE_SETTINGS;
      expect(settings.startsWith(dir + sep)).toBe(true);
      expect(settings).not.toBe(CALLER_SETTINGS);
      expect(settings.startsWith(CALLER_CONFIG_DIR + sep)).toBe(false);
    }
    expect(await readdir(dir)).toEqual([]);
  }, TIMEOUT);

  it("--board empty writes a board.json with no widget", async () => {
    const plan = await dryRun("empty", { LOBBY_MICROAPPS_DIR: join(dir, "caller-microapps") });
    expect(plan.board).toBe("empty");
    expect(plan.files).toEqual([{ path: join(plan.env.LOBBY_USER_DATA, "board.json"), content: { widgets: [] } }]);
    expect(plan.env).not.toHaveProperty("LOBBY_MICROAPPS_DIR");
    expect(await readdir(dir)).toEqual([]);
  }, TIMEOUT);

  it("--board probe names the fixture microapps folder and a board.json with the probe's widget", async () => {
    const plan = await dryRun("probe");
    expect(plan.board).toBe("probe");
    expect(plan.env.LOBBY_MICROAPPS_DIR).toBe(FIXTURE_MICROAPPS);
    expect(plan.files).toEqual([{
      path: join(plan.env.LOBBY_USER_DATA, "board.json"),
      content: { widgets: [{ id: "sessions-probe", size: "medium" }] },
    }]);
    expect(await readdir(dir)).toEqual([]);
  }, TIMEOUT);

  it("an unknown --board value exits non-zero and starts nothing", async () => {
    for (const args of [["--board", "nonsense", "--dry-run"], ["--board", "nonsense"]]) {
      const run = await runScript(args);
      expect(run.code).not.toBe(0);
      expect(run.stdout).toBe("");
      // Rejected before the build check, so the message is the usage line and not "the app is not built".
      expect(run.stderr).toMatch(/usage/);
      expect(run.stderr).not.toMatch(/not built/);
      expect(await readdir(dir)).toEqual([]);
    }
  }, TIMEOUT);
});
