import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../scripts/publish-release.mjs", import.meta.url));
const TAG = "v0.1.0";

// The signed release's publisher (scripts/publish-release.mjs), held to the same refusals as the preview's, plus one:
// it never starts without a signing identity and a notary profile.
// Each test gets a temp folder holding a git repository with an apps/lobby/package.json, and beside it (outside the
// repository, so they never make its tree dirty) a stand-in gh, a stand-in pnpm and the log both append their
// arguments to. The stand-ins come first on a PATH that otherwise holds system folders only. The stand-in's
// `gh release view` and `gh api` fail unless the test sets GH_RELEASE_EXISTS or GH_TAG_EXISTS.
let dir: string;
let repo: string;
let log: string;

interface Run { code: number | null; output: string }

function git(...args: string[]) {
  const fixture = ["-c", "user.name=Fixture", "-c", "user.email=fixture", "-c", "init.defaultBranch=main"];
  const result = spawnSync("git", [...fixture, ...args], { cwd: repo, encoding: "utf8", env: env() });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

function env(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: `${join(dir, "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    LOBBY_SIGN_IDENTITY: "Developer ID Application: Fixture (TEAM000000)",
    LOBBY_NOTARY_PROFILE: "fixture-profile",
    ...extra,
  };
}

function standIn(name: string, body: string) {
  const file = join(dir, "bin", name);
  writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`);
  chmodSync(file, 0o755);
}

function publish(extra: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT], { cwd: repo, env: env(extra) });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

const calls = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];

function expectNothingPublished() {
  expect(calls().filter((line) => line.startsWith("gh release create"))).toEqual([]);
  expect(calls().filter((line) => line.startsWith("pnpm"))).toEqual([]);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lobby-publish-release-"));
  repo = join(dir, "repo");
  log = join(dir, "calls.log");
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(repo, "apps", "lobby"), { recursive: true });
  standIn("gh", [
    "case \"$1 $2\" in",
    "  \"release view\") [ -n \"$GH_RELEASE_EXISTS\" ] && exit 0; exit 1 ;;",
    "  \"api \"*) [ -n \"$GH_TAG_EXISTS\" ] && exit 0; exit 1 ;;",
    "esac",
  ].join("\n"));
  standIn("pnpm", "exit 0");
  writeFileSync(join(repo, "apps", "lobby", "package.json"), JSON.stringify({ name: "lobby", version: "0.1.0" }));
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

it("refuses without a signing identity or a notary profile and never calls gh or pnpm", async () => {
  for (const unset of [{ LOBBY_SIGN_IDENTITY: "" }, { LOBBY_NOTARY_PROFILE: "" }]) {
    const run = await publish(unset);
    expect(run.code).not.toBe(0);
    expect(run.output).toContain("set LOBBY_SIGN_IDENTITY and LOBBY_NOTARY_PROFILE");
  }
  expect(calls()).toEqual([]);
});

it("refuses when the tree is dirty and never calls gh release create or pnpm", async () => {
  writeFileSync(join(repo, "untracked.txt"), "new\n");
  const run = await publish();
  expect(run.code).not.toBe(0);
  expect(run.output).toContain("the tree has changes or untracked files");
  expect(calls()).toEqual([]);
  expectNothingPublished();
});

it("refuses when the tag exists locally and never calls gh release create or pnpm", async () => {
  git("tag", TAG);
  const run = await publish();
  expect(run.code).not.toBe(0);
  expect(run.output).toContain(`the tag ${TAG} exists in this checkout`);
  expect(calls()).toEqual([]);
  expectNothingPublished();
});

it("refuses when gh release view finds the tag and never calls gh release create or pnpm", async () => {
  const run = await publish({ GH_RELEASE_EXISTS: "1" });
  expect(run.code).not.toBe(0);
  expect(run.output).toContain(`a release ${TAG} exists on GitHub`);
  expect(calls()).toEqual([`gh release view ${TAG}`]);
  expectNothingPublished();
});

it("refuses when the tag exists on GitHub without a release and never calls gh release create or pnpm", async () => {
  const run = await publish({ GH_TAG_EXISTS: "1" });
  expect(run.code).not.toBe(0);
  expect(run.output).toContain(`the tag ${TAG} exists on GitHub`);
  expect(calls()).toEqual([`gh release view ${TAG}`, `gh api repos/{owner}/{repo}/git/ref/tags/${TAG}`]);
  expectNothingPublished();
});
