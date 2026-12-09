// Publishes the unsigned preview (issue #264) as a GitHub pre-release of this checkout's own repository:
// `pnpm --filter lobby publish:preview`. A person runs it by hand; no workflow and no factory step does.
//
// It refuses, before building or publishing anything, when the tree has any change (untracked files count) or when
// the tag v<version>-unsigned exists here or on GitHub, as a release or as a bare tag. Then it packages the clean
// HEAD and creates the pre-release from that commit, with the zip as its one file. It names no owner or repository:
// gh takes both from the checkout.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tagName, zipName } from "./preview-names.mjs";

function fail(message) {
  console.error(`publish:preview: ${message}`);
  process.exit(1);
}

function output(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) fail(`${command} ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  return result.stdout.trim();
}

const succeeds = (command, args, cwd) => spawnSync(command, args, { cwd, stdio: "ignore" }).status === 0;

const top = output("git", ["rev-parse", "--show-toplevel"], process.cwd());
const { version } = JSON.parse(readFileSync(join(top, "apps", "lobby", "package.json"), "utf8"));
const tag = tagName(version);
const zip = join(top, "apps", "lobby", "dist", zipName(version));

if (output("git", ["status", "--porcelain"], top) !== "") fail("the tree has changes or untracked files: commit or remove them first");
if (succeeds("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`], top)) fail(`the tag ${tag} exists in this checkout`);
if (succeeds("gh", ["release", "view", tag], top)) fail(`a release ${tag} exists on GitHub`);
if (succeeds("gh", ["api", `repos/{owner}/{repo}/git/ref/tags/${tag}`], top)) fail(`the tag ${tag} exists on GitHub`);

if (spawnSync("pnpm", ["--filter", "lobby", "package"], { cwd: top, stdio: "inherit" }).status !== 0) fail("packaging failed");
if (!existsSync(zip)) fail(`${zipName(version)} is missing from apps/lobby/dist after packaging`);

const notes = [
  `Lobby ${version} for Apple Silicon Macs, an unsigned preview: it is signed ad hoc only, not with a Developer ID, `
    + "and it is not notarised by Apple.",
  "macOS blocks it the first time. Open it once, then go to System Settings → Privacy & Security and choose \"Open Anyway\".",
  "The preview does not update itself: to move to a newer preview, download it from this repository's releases.",
].join("\n\n");
const head = output("git", ["rev-parse", "HEAD"], top);
const created = spawnSync("gh", [
  "release", "create", tag, zip, "--prerelease", "--target", head, "--title", `Lobby ${version} (unsigned preview)`, "--notes", notes,
], { cwd: top, stdio: "inherit" });
if (created.status !== 0) fail("creating the release failed");
