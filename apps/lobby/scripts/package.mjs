// Packages the unsigned preview (issue #264): `pnpm --filter lobby package`, which builds the app and the window
// add-on first. It writes apps/lobby/dist/Lobby-darwin-arm64/Lobby.app and the zip of it,
// apps/lobby/dist/Lobby-<version>-unsigned-arm64.zip, and a disk image of it for testers to drag into Applications,
// apps/lobby/dist/Lobby-<version>-unsigned-arm64.dmg (ADR 0063), all ignored by git.
//
// The app holds only what a packaged start reads: the built main, preload and renderer and the add-on under
// Contents/Resources/app, and next to it the files of microapps/, design/, templates/microapp/, the microapp guide
// and apps/lobby/resources that git tracks, and Lobby's icon, apps/lobby/icon/Lobby.icns. It is signed ad hoc
// (`codesign --sign -`), with no Developer ID, certificate, Apple account or notarisation, and declares the `lobby:`
// scheme.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";
import { APP_FOLDER, APP_NAME, dmgName, zipName } from "./preview-names.mjs";

const lobby = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(lobby, "..", "..");
const dist = join(lobby, "dist");
const ADDON = "native/window-style/build/Release/window_style.node";
// What the app's own folder holds; nothing else is staged.
// The program that turns speech into text for microapps (ADR 0069), built by build:speech on Apple silicon: 74 KB,
// since Moonshine's library is not bundled. It is a component, downloaded on the person's yes, and the program is
// copied beside it (ADR 0070). Signed apps will need com.apple.security.cs.disable-library-validation for that.
const SPEECH = "native/speech/build/lobby-speech";
const APP_FILES = ["package.json", "out/main", "out/preload", "out/renderer", ADDON, SPEECH];
// Each tracked file under a source goes to the same place under Contents/Resources, where a packaged start reads it.
const RESOURCES = ["microapps", "design", "templates/microapp", "docs/microapps/guide.md", "docs/microapps/README.md"];

class Failure extends Error {}

function fail(message) {
  throw new Failure(message);
}

function run(command, args, what) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) fail(`${what} failed (${command} ${args.join(" ")})`);
}

function tracked(path) {
  const result = spawnSync("git", ["ls-files", "-z", "--", path], { cwd: root, encoding: "utf8" });
  if (result.status !== 0) fail(`git ls-files ${path} failed`);
  const files = result.stdout.split("\0").filter(Boolean);
  if (files.length === 0) fail(`git tracks no file under ${path}`);
  return files;
}

function copyTracked(file, to) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(join(root, file), to);
}

if (process.platform !== "darwin" || process.arch !== "arm64") {
  console.error("package: the preview is built on an Apple Silicon Mac only");
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(lobby, "package.json"), "utf8"));
const stage = mkdtempSync(join(tmpdir(), "lobby-package-"));
try {
  for (const file of APP_FILES) {
    try {
      cpSync(join(lobby, file), join(stage, file), { recursive: true });
    } catch {
      fail(`${file} is missing: run electron-vite build, build:native and build:speech first`);
    }
  }

  let paths;
  try {
    paths = await packager({
      dir: stage,
      out: dist,
      name: "Lobby",
      platform: "darwin",
      arch: "arm64",
      overwrite: true,
      asar: false,
      prune: false,
      electronVersion: pkg.devDependencies.electron,
      appVersion: pkg.version,
      appBundleId: "com.deskree.lobby",
      icon: join(lobby, "icon", "Lobby.icns"),
      protocols: [{ name: "Lobby invitation", schemes: ["lobby"] }],
    });
  } catch (e) {
    fail(`packager failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (paths.length !== 1 || paths[0] !== join(dist, APP_FOLDER)) fail(`packager wrote ${paths.join(", ")}, not ${join(dist, APP_FOLDER)}`);

  const app = join(dist, APP_FOLDER, APP_NAME);
  const resources = join(app, "Contents", "Resources");
  for (const source of RESOURCES) {
    for (const file of tracked(source)) copyTracked(file, join(resources, file));
  }
  const own = relative(root, join(lobby, "resources"));
  for (const file of tracked(own)) copyTracked(file, join(resources, relative(own, file)));
  // git keeps the forwarding script as a plain file; the hook runs it with /bin/sh, and the app's copy is executable.
  chmodSync(join(resources, "hook-forward.sh"), 0o755);

  // The add-on's debug map names the folder it was built in, which is under the builder's home folder.
  const addon = join(resources, "app", ADDON);
  if (readFileSync(addon).includes(Buffer.from(homedir()))) run("strip", ["-S", "-x", addon], "Stripping the add-on");

  const speech = join(resources, "app", SPEECH);
  if (readFileSync(speech).includes(Buffer.from(homedir()))) run("strip", ["-S", "-x", speech], "Stripping the speech program");
  chmodSync(speech, 0o755);

  run("codesign", ["--force", "--sign", "-", addon], "Signing the add-on");
  run("codesign", ["--force", "--sign", "-", speech], "Signing the speech program");
  run("codesign", ["--force", "--deep", "--sign", "-", app], "Signing the app");
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app], "Verifying the signature");

  const zip = join(dist, zipName(pkg.version));
  rmSync(zip, { force: true });
  run("ditto", ["-c", "-k", "--keepParent", app, zip], "Zipping the app");

  // The disk image holds the app and a link to /Applications, made with hdiutil, part of macOS.
  const folder = mkdtempSync(join(tmpdir(), "lobby-dmg-"));
  try {
    run("ditto", [app, join(folder, APP_NAME)], "Copying the app for the disk image");
    symlinkSync("/Applications", join(folder, "Applications"));
    const dmg = join(dist, dmgName(pkg.version));
    rmSync(dmg, { force: true });
    run("hdiutil", ["create", "-quiet", "-volname", `Lobby ${pkg.version}`, "-srcfolder", folder, "-fs", "APFS", "-format", "UDZO", dmg],
      "Making the disk image");
    console.log(relative(root, app));
    console.log(relative(root, zip));
    console.log(relative(root, dmg));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
} catch (e) {
  if (!(e instanceof Failure)) throw e;
  console.error(`package: ${e.message}`);
  process.exitCode = 1;
} finally {
  rmSync(stage, { recursive: true, force: true });
}
