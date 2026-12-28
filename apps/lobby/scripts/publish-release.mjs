// Publishes a signed and notarised release of Lobby as a GitHub release of this checkout's own repository:
// `LOBBY_SIGN_IDENTITY=… LOBBY_NOTARY_PROFILE=… pnpm --filter lobby publish:release`. A person runs it by hand on the
// Mac whose keychain holds the Developer ID identity and the notarytool profile (see scripts/package.mjs), or the
// release workflow does (ADR 0101), in two steps: `--check` runs the refusals below and stops, and `--packaged`
// publishes the signed files already in apps/lobby/dist instead of making them. Neither needs the two variables.
//
// It refuses, before building or publishing anything, when either variable is unset, when the tree has any change
// (untracked files count), when docs/releases/<version>.md doesn't say what is new (ADR 0103), or when the tag
// v<version> exists here or on GitHub, as a release or as a bare tag. Then it packages the clean HEAD, which signs,
// notarises and staples the app and the disk image, and creates the release from that commit with the zip and the disk
// image as its files and that text on its page. It names no owner or repository: gh takes both from the checkout.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { releaseDmgName, releaseTagName, releaseText, releaseZipName } from "./preview-names.mjs";

function fail(message) {
  console.error(`publish:release: ${message}`);
  process.exit(1);
}

function output(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) fail(`${command} ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  return result.stdout.trim();
}

const succeeds = (command, args, cwd) => spawnSync(command, args, { cwd, stdio: "ignore" }).status === 0;

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && !["--check", "--packaged"].includes(args[0]))) fail("the options are --check or --packaged");
const [option] = args;

if (option === undefined && (!process.env.LOBBY_SIGN_IDENTITY || !process.env.LOBBY_NOTARY_PROFILE)) {
  fail("set LOBBY_SIGN_IDENTITY and LOBBY_NOTARY_PROFILE: a release is signed and notarised");
}

const top = output("git", ["rev-parse", "--show-toplevel"], process.cwd());
const { version } = JSON.parse(readFileSync(join(top, "apps", "lobby", "package.json"), "utf8"));
const tag = releaseTagName(version);
const assets = [releaseZipName(version), releaseDmgName(version)].map((name) => join(top, "apps", "lobby", "dist", name));

if (output("git", ["status", "--porcelain"], top) !== "") fail("the tree has changes or untracked files: commit or remove them first");
const textFile = `docs/releases/${version}.md`;
const text = existsSync(join(top, textFile)) ? releaseText(readFileSync(join(top, textFile), "utf8")) : "";
if (text === "") fail(`${version} doesn't say what is new: write it in ${textFile}, as docs/releases/README.md says, and commit it`);
if (succeeds("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`], top)) fail(`the tag ${tag} exists in this checkout`);
if (succeeds("gh", ["release", "view", tag], top)) fail(`a release ${tag} exists on GitHub`);
if (succeeds("gh", ["api", `repos/{owner}/{repo}/git/ref/tags/${tag}`], top)) fail(`the tag ${tag} exists on GitHub`);

if (option === "--check") {
  console.log(`${tag} can be released. What's new, on its page:\n\n${text}`);
  process.exit(0);
}

if (option === undefined && spawnSync("pnpm", ["--filter", "lobby", "package"], { cwd: top, stdio: "inherit" }).status !== 0) {
  fail("packaging failed");
}
for (const asset of assets) if (!existsSync(asset)) fail(`${asset} is missing`);

const notes = [
  "## What's new",
  text,
  "## Install",
  [
    "- **Mac with Apple silicon:** open the `.dmg` file and drag Lobby into Applications.",
    "- **Windows 11:** open the `-setup.exe` file. If Windows warns you, choose **More info**, then **Run anyway**.",
    "- **Linux:** on Debian or Ubuntu install the `.deb` file; on others unpack the `.tar.gz`.",
  ].join("\n"),
  "On a Mac, from the Applications folder, and on Windows, from the setup file, Lobby updates itself. On Linux, download each release here. "
    + "An early preview copy never updates: replace it with this release by hand.",
].join("\n\n");
const head = output("git", ["rev-parse", "HEAD"], top);
const created = spawnSync("gh", [
  "release", "create", tag, ...assets, "--target", head, "--title", `Lobby ${version}`, "--notes", notes,
], { cwd: top, stdio: "inherit" });
if (created.status !== 0) fail("creating the release failed");
