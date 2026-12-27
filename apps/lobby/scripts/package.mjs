// Packages Lobby (issue #264): `pnpm --filter lobby package`, which builds the app and the window add-on first. It
// writes apps/lobby/dist/Lobby-darwin-arm64/Lobby.app, a zip of it and a disk image of it for people to drag into
// Applications (ADR 0063), all ignored by git.
//
// The app holds only what a packaged start reads, and the lobby command-line tool (ADR 0100): the built main, preload,
// renderer and cli and the add-on under Contents/Resources/app, and next to it the files of microapps/, design/, templates/microapp/, the microapp guide
// and apps/lobby/resources that git tracks, and Lobby's icon, apps/lobby/icon/Lobby.icns. It declares the `lobby:`
// scheme.
//
// By default it is the unsigned preview: signed ad hoc (`codesign --sign -`), with no Developer ID and no
// notarisation, as Lobby-<version>-unsigned-arm64.zip and .dmg. With LOBBY_SIGN_IDENTITY set to a Developer ID
// Application identity in the keychain and LOBBY_NOTARY_PROFILE set to a `notarytool store-credentials` profile, it is
// the signed release instead: every binary is signed inside out with the hardened runtime and a secure timestamp, the
// app is notarised by Apple and stapled before it is zipped, and the disk image is signed, notarised and stapled too,
// as Lobby-<version>-darwin-arm64.zip and Lobby-<version>-arm64.dmg. Neither the identity nor the profile holds a
// secret: both name what the keychain holds.
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";
import { APP_FOLDER, APP_NAME, dmgName, releaseDmgName, releaseZipName, zipName } from "./preview-names.mjs";

const lobby = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(lobby, "..", "..");
const dist = join(lobby, "dist");
const ADDON = "native/window-style/build/Release/window_style.node";
// What the app's own folder holds; nothing else is staged.
// The program that turns speech into text for microapps (ADR 0090), built by build:speech on Apple silicon: 74 KB,
// since Moonshine's library is not bundled. It is a component, downloaded on the person's yes, and the program is
// copied beside it (ADR 0091). Signed for release, it alone may load a library Lobby did not sign.
const SPEECH = "native/speech/build/lobby-speech";
// The program that shares the mouse and keyboard with other computers (ADR 0095), built by build:desk.
const DESK = "native/desk/build/lobby-desk";
const APP_FILES = ["package.json", "out/main", "out/preload", "out/renderer", "out/cli", ADDON, SPEECH, DESK];
// Each tracked file under a source goes to the same place under Contents/Resources, where a packaged start reads it.
const RESOURCES = ["microapps", "design", "templates/microapp", "docs/microapps/guide.md", "docs/microapps/README.md"];

const IDENTITY = process.env.LOBBY_SIGN_IDENTITY ?? "";
const NOTARY_PROFILE = process.env.LOBBY_NOTARY_PROFILE ?? "";
// Where notarytool finds the profile: the login keychain, unless LOBBY_NOTARY_KEYCHAIN names another's file, as the
// release workflow's does (ADR 0101).
const NOTARY_CREDENTIALS = ["--keychain-profile", NOTARY_PROFILE,
  ...(process.env.LOBBY_NOTARY_KEYCHAIN ? ["--keychain", process.env.LOBBY_NOTARY_KEYCHAIN] : [])];
const ENTITLEMENTS = join(lobby, "signing", "entitlements.plist");
const PLUGIN_ENTITLEMENTS = join(lobby, "signing", "entitlements.plugin.plist");
const SPEECH_ENTITLEMENTS = join(lobby, "signing", "entitlements.speech.plist");
// The first four bytes of a Mach-O file, thin or universal, in either byte order.
const MACH_O = new Set(["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "bebafeca"]);

class Failure extends Error {}

function fail(message) {
  throw new Failure(message);
}

function run(command, args, what) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) fail(`${what} failed (${command} ${args.join(" ")})`);
}

function output(command, args, what) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0) fail(`${what} failed (${command} ${args.join(" ")}): ${(result.stderr ?? "").trim()}`);
  return result.stdout;
}

function isMachO(file) {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(4);
    return readSync(fd, head, 0, 4, 0) === 4 && MACH_O.has(head.toString("hex"));
  } finally {
    closeSync(fd);
  }
}

// Every Mach-O file and every nested .app or .framework under the app, symbolic links not followed, so a framework's
// Versions/Current is seen once, as Versions/A.
function nestedCode(dir, found = { files: [], bundles: [] }) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      if (name.endsWith(".app") || name.endsWith(".framework")) found.bundles.push(path);
      nestedCode(path, found);
    } else if (stat.isFile() && isMachO(path)) {
      found.files.push(path);
    }
  }
  return found;
}

const depth = (path) => path.split(sep).length;
const deepestFirst = (paths) => [...paths].sort((a, b) => depth(b) - depth(a));

function sign(path, entitlements) {
  const args = ["--force", "--timestamp", "--options", "runtime", "--sign", IDENTITY];
  if (entitlements) args.push("--entitlements", entitlements);
  run("codesign", [...args, path], `Signing ${basename(path)}`);
}

// Inside out: loose binaries first, then the helper apps and frameworks deepest first, then the app itself. Only the
// app and its helpers run with entitlements; the plugin helper gets the wider set Electron's plugins need.
function signForRelease(app) {
  const { files, bundles } = nestedCode(app);
  // The speech program loads Moonshine's library from the components folder once it is copied there (ADR 0091), a
  // library no one at Lobby signed: it alone may load one.
  for (const file of deepestFirst(files)) sign(file, basename(file) === "lobby-speech" ? SPEECH_ENTITLEMENTS : undefined);
  for (const bundle of deepestFirst(bundles)) {
    if (!bundle.endsWith(".app")) sign(bundle);
    else sign(bundle, basename(bundle).includes("(Plugin)") ? PLUGIN_ENTITLEMENTS : ENTITLEMENTS);
  }
  sign(app, ENTITLEMENTS);
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app], "Verifying the signature");
}

// Sends a zip or disk image to Apple's notary service and waits for its answer. On anything but Accepted it prints
// Apple's log, which names each file that failed and why.
function notarise(file) {
  console.log(`Notarising ${basename(file)}: this usually takes a few minutes`);
  const answer = spawnSync("xcrun", ["notarytool", "submit", file, ...NOTARY_CREDENTIALS, "--wait",
    "--output-format", "json"], { encoding: "utf8" });
  let result;
  try {
    result = JSON.parse(answer.stdout);
  } catch {
    fail(`notarytool gave no answer for ${basename(file)}: ${`${answer.stderr ?? ""}${answer.stdout ?? ""}`.trim()}`);
  }
  if (result.status !== "Accepted") {
    if (result.id) spawnSync("xcrun", ["notarytool", "log", result.id, ...NOTARY_CREDENTIALS], { stdio: "inherit" });
    fail(`Apple did not accept ${basename(file)}: ${result.status ?? "no status"} ${result.message ?? ""}`.trim());
  }
}

function staple(path) {
  run("xcrun", ["stapler", "staple", path], `Stapling ${basename(path)}`);
  run("xcrun", ["stapler", "validate", path], `Validating the ticket of ${basename(path)}`);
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

// Windows and Linux are built by package-other.mjs (ADR 0070).
if (process.platform === "win32" || process.platform === "linux") {
  const { packageOther } = await import("./package-other.mjs");
  try {
    await packageOther();
  } catch (e) {
    console.error(`package: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  process.exit(0);
}

if (process.platform !== "darwin" || process.arch !== "arm64") {
  console.error("package: Lobby is built on an Apple Silicon Mac only");
  process.exit(1);
}
if ((IDENTITY === "") !== (NOTARY_PROFILE === "")) {
  console.error("package: set both LOBBY_SIGN_IDENTITY and LOBBY_NOTARY_PROFILE for a signed release, or neither for the preview");
  process.exit(1);
}
const release = IDENTITY !== "";

const pkg = JSON.parse(readFileSync(join(lobby, "package.json"), "utf8"));
const stage = mkdtempSync(join(tmpdir(), "lobby-package-"));
try {
  for (const file of APP_FILES) {
    try {
      cpSync(join(lobby, file), join(stage, file), { recursive: true });
    } catch {
      fail(`${file} is missing: run electron-vite build, build:cli, build:native, build:speech and build:desk first`);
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
      // What macOS says when it asks whether Lobby may reach other devices on the network: only a desk does (ADR 0095).
      extendInfo: { NSLocalNetworkUsageDescription: "Lobby shares your mouse and keyboard with the computers you pair." },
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

  const desk = join(resources, "app", DESK);
  if (readFileSync(desk).includes(Buffer.from(homedir()))) run("strip", ["-S", "-x", desk], "Stripping the desk program");
  chmodSync(desk, 0o755);

  if (release) {
    // The identity must be in the keychain before minutes go into signing every binary.
    if (!output("security", ["find-identity", "-v", "-p", "codesigning"], "Listing signing identities").includes(`"${IDENTITY}"`)) {
      fail(`the keychain holds no valid signing identity named "${IDENTITY}"`);
    }
    signForRelease(app);
    // Apple takes a zip of the app; the ticket is then stapled to the app itself, and the zip people download is made
    // only after that, so it carries the ticket.
    const upload = join(mkdtempSync(join(tmpdir(), "lobby-notarise-")), "Lobby.zip");
    try {
      run("ditto", ["-c", "-k", "--keepParent", app, upload], "Zipping the app for notarisation");
      notarise(upload);
    } finally {
      rmSync(dirname(upload), { recursive: true, force: true });
    }
    staple(app);
    const assessed = spawnSync("spctl", ["--assess", "--type", "execute", "--verbose=4", app], { encoding: "utf8" });
    if (assessed.status !== 0 || !assessed.stderr.includes("Notarized Developer ID")) {
      fail(`Gatekeeper does not accept the app: ${assessed.stderr.trim()}`);
    }
  } else {
    run("codesign", ["--force", "--sign", "-", addon], "Signing the add-on");
    run("codesign", ["--force", "--sign", "-", speech], "Signing the speech program");
    run("codesign", ["--force", "--sign", "-", desk], "Signing the desk program");
    run("codesign", ["--force", "--deep", "--sign", "-", app], "Signing the app");
    run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app], "Verifying the signature");
  }

  const zip = join(dist, release ? releaseZipName(pkg.version) : zipName(pkg.version));
  rmSync(zip, { force: true });
  run("ditto", ["-c", "-k", "--keepParent", app, zip], "Zipping the app");

  // The disk image holds the app and a link to /Applications, made with hdiutil, part of macOS.
  const folder = mkdtempSync(join(tmpdir(), "lobby-dmg-"));
  try {
    run("ditto", [app, join(folder, APP_NAME)], "Copying the app for the disk image");
    symlinkSync("/Applications", join(folder, "Applications"));
    const dmg = join(dist, release ? releaseDmgName(pkg.version) : dmgName(pkg.version));
    rmSync(dmg, { force: true });
    run("hdiutil", ["create", "-quiet", "-volname", `Lobby ${pkg.version}`, "-srcfolder", folder, "-fs", "APFS", "-format", "UDZO", dmg],
      "Making the disk image");
    if (release) {
      run("codesign", ["--force", "--timestamp", "--sign", IDENTITY, dmg], "Signing the disk image");
      notarise(dmg);
      staple(dmg);
    }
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
