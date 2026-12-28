import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { releaseText } from "../scripts/preview-names.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/publish-release.mjs", import.meta.url));
const TAG = "v0.1.0";
const TEXT = "- **Boards** have `tabs`.\n- It's \"quicker\" to $start.";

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

function publish(extra: Record<string, string> = {}, args: string[] = []): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: repo, env: env(extra) });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

const UNSIGNED = { LOBBY_SIGN_IDENTITY: "", LOBBY_NOTARY_PROFILE: "" };

// The two files a signed release has, ignored by git as dist is in Lobby's own repository.
function packaged(...names: string[]) {
  writeFileSync(join(repo, ".git", "info", "exclude"), "dist\n");
  mkdirSync(join(repo, "apps", "lobby", "dist"), { recursive: true });
  for (const name of names) writeFileSync(join(repo, "apps", "lobby", "dist", name), "file");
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
  mkdirSync(join(repo, "docs", "releases"), { recursive: true });
  writeFileSync(join(repo, "docs", "releases", "0.1.0.md"), `${TEXT}\n`);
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

// The release workflow (ADR 0101) packages in one job and publishes in another, which holds no certificate.
it("--check runs the refusals and stops there, with no identity needed", async () => {
  const fine = await publish(UNSIGNED, ["--check"]);
  expect(fine.output).toContain(`${TAG} can be released`);
  expect(fine.code).toBe(0);
  expect((await publish({ ...UNSIGNED, GH_RELEASE_EXISTS: "1" }, ["--check"])).code).not.toBe(0);
  writeFileSync(join(repo, "untracked.txt"), "new\n");
  expect((await publish(UNSIGNED, ["--check"])).code).not.toBe(0);
  expectNothingPublished();
});

it("--packaged publishes the files that are there, and packages nothing", async () => {
  packaged("Lobby-0.1.0-darwin-arm64.zip", "Lobby-0.1.0-arm64.dmg");
  const run = await publish(UNSIGNED, ["--packaged"]);
  expect(run.output).toBe("");
  expect(run.code).toBe(0);
  const created = calls().filter((line) => line.startsWith(`gh release create ${TAG} `));
  expect(created).toHaveLength(1);
  expect(created[0]).toContain("Lobby-0.1.0-darwin-arm64.zip");
  expect(created[0]).toContain("Lobby-0.1.0-arm64.dmg");
  expect(calls().filter((line) => line.startsWith("pnpm"))).toEqual([]);
});

it("--packaged refuses an unsigned preview's files, and still refuses a tag that exists", async () => {
  packaged("Lobby-0.1.0-unsigned-arm64.zip", "Lobby-0.1.0-unsigned-arm64.dmg");
  const missing = await publish(UNSIGNED, ["--packaged"]);
  expect(missing.code).not.toBe(0);
  expect(missing.output).toContain("Lobby-0.1.0-darwin-arm64.zip is missing");
  packaged("Lobby-0.1.0-darwin-arm64.zip", "Lobby-0.1.0-arm64.dmg");
  expect((await publish({ ...UNSIGNED, GH_TAG_EXISTS: "1" }, ["--packaged"])).code).not.toBe(0);
  expectNothingPublished();
});

// What changed, for the people who use Lobby, in docs/releases/<version>.md (ADR 0103).
it("puts the version's What's new text on the release, above how to install it", async () => {
  standIn("gh", [
    "case \"$1 $2\" in",
    `  "release create") while [ "$#" -gt 1 ]; do [ "$1" = --notes ] && printf %s "$2" > "${join(dir, "notes")}"; shift; done; exit 0 ;;`,
    "esac",
    "exit 1",
  ].join("\n"));
  packaged("Lobby-0.1.0-darwin-arm64.zip", "Lobby-0.1.0-arm64.dmg");
  expect((await publish(UNSIGNED, ["--packaged"])).code).toBe(0);
  const notes = readFileSync(join(dir, "notes"), "utf8");
  expect(notes.startsWith(`## What's new\n\n${TEXT}\n\n## Install\n\n- **Mac with Apple silicon:**`)).toBe(true);
  for (const system of ["Mac", "Windows", "Linux"]) expect(notes).toContain(`- **${system}`);
  // What a person needs to install it, not how it was made (docs/releases/README.md).
  expect(notes).not.toMatch(/signed|notari/i);
});

it("--check shows the text the release will have", async () => {
  expect((await publish(UNSIGNED, ["--check"])).output).toContain(TEXT);
});

it("refuses without a What's new text for the version, however it is run, and says where to write it", async () => {
  packaged("Lobby-0.1.0-darwin-arm64.zip", "Lobby-0.1.0-arm64.dmg");
  const file = join(repo, "docs", "releases", "0.1.0.md");
  for (const text of [undefined, "", " \n\n", "## What's new\n", "<!-- to write -->\n", "-\n- \n"]) {
    rmSync(file, { force: true });
    if (text !== undefined) writeFileSync(file, text);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "text");
    for (const args of [[], ["--check"], ["--packaged"]]) {
      const run = await publish({}, args);
      expect(run.code, `${text} ${args}`).not.toBe(0);
      expect(run.output).toContain("docs/releases/0.1.0.md");
    }
  }
  expectNothingPublished();
});

it("Lobby's own version has its What's new text", () => {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  const text = readFileSync(new URL(`../../../docs/releases/${version}.md`, import.meta.url), "utf8");
  expect(releaseText(text)).not.toBe("");
});

it("refuses an option it does not know, rather than publish", async () => {
  const run = await publish({}, ["--dry-run"]);
  expect(run.code).not.toBe(0);
  expect(calls()).toEqual([]);
});
