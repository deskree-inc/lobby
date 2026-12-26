import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { APP_NAME, releaseZipName, zipName } from "../../scripts/preview-names.mjs";

// The packaged preview (issue #264), read from its zip and never started: the signature, Info.plist, what the app
// holds, that no file in it holds the builder's home folder, and that only the main process names the updater (ADR
// 0071). `pnpm --filter lobby e2e:packaged` packages first. Not a *.spec.ts, so only packaged.config.ts runs it.
const LOBBY = path.join(__dirname, "../..");
const ROOT = path.join(LOBBY, "../..");
const VERSION = (JSON.parse(fs.readFileSync(path.join(LOBBY, "package.json"), "utf8")) as { version: string }).version;
const ADDON = "native/window-style/build/Release/window_style.node";
// The app's own folder holds these and nothing else.
const SPEECH = "native/speech/build/lobby-speech";
const DESK = "native/desk/build/lobby-desk";
const APP_FILES = ["package.json", "out/main", "out/preload", "out/renderer", "out/cli", ADDON, SPEECH, DESK];
// With LOBBY_SIGN_IDENTITY set, as when it was packaged, it reads the signed release's zip instead of the preview's.
const RELEASE = (process.env.LOBBY_SIGN_IDENTITY ?? "") !== "";
const UPDATER = ["autoUpdater", "setFeedURL", "checkForUpdates", "quitAndInstall"];

let temp: string;
let app: string;

const tracked = (folder: string) =>
  execFileSync("git", ["ls-files", "-z", "--", folder], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);

// Every entry under a folder, symbolic links not followed: a framework's Versions/Current is read once, as Versions/A.
const entries = (dir: string): fs.Dirent[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? [e, ...entries(path.join(dir, e.name))] : [e]);
const files = (dir: string) => entries(dir).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "lobby-packaged-"));
  execFileSync("ditto", ["-x", "-k", path.join(LOBBY, "dist", RELEASE ? releaseZipName(VERSION) : zipName(VERSION)), temp]);
  app = path.join(temp, APP_NAME);
});

test.afterAll(() => {
  if (temp !== undefined) fs.rmSync(temp, { recursive: true, force: true });
});

test("the app and the add-on are signed ad hoc, and the signature verifies", () => {
  test.skip(RELEASE, "a signed release is checked by the next test");
  expect(spawnSync("codesign", ["--verify", "--deep", "--strict", app]).status).toBe(0);
  for (const file of [app, path.join(app, "Contents/Resources/app", ADDON), path.join(app, "Contents/Resources/app", SPEECH), path.join(app, "Contents/Resources/app", DESK)]) {
    const shown = spawnSync("codesign", ["-dv", file], { encoding: "utf8" });
    expect(shown.status).toBe(0);
    expect(shown.stderr).toContain("Signature=adhoc");
    expect(shown.stderr).not.toContain("Authority=");
  }
});

test("a signed release carries the Developer ID, the hardened runtime and a stapled ticket Gatekeeper accepts", () => {
  test.skip(!RELEASE, "the preview is signed ad hoc");
  expect(spawnSync("codesign", ["--verify", "--deep", "--strict", app]).status).toBe(0);
  for (const file of [app, path.join(app, "Contents/Resources/app", ADDON), path.join(app, "Contents/Resources/app", SPEECH), path.join(app, "Contents/Resources/app", DESK)]) {
    const shown = spawnSync("codesign", ["-dv", "--verbose=4", file], { encoding: "utf8" });
    expect(shown.status).toBe(0);
    expect(shown.stderr).toContain(`Authority=${process.env.LOBBY_SIGN_IDENTITY}`);
    expect(shown.stderr).toContain("Timestamp=");
    expect(shown.stderr).toMatch(/flags=0x10000\(runtime\)/);
  }
  // The speech program alone may load a library Lobby did not sign (ADR 0091).
  const rights = (file: string) => spawnSync("codesign", ["-d", "--entitlements", "-", "--xml", file], { encoding: "utf8" }).stdout;
  expect(rights(path.join(app, "Contents/Resources/app", SPEECH))).toContain("com.apple.security.cs.disable-library-validation");
  expect(rights(path.join(app, "Contents/Resources/app", ADDON))).not.toContain("disable-library-validation");
  expect(spawnSync("xcrun", ["stapler", "validate", app]).status).toBe(0);
  const assessed = spawnSync("spctl", ["--assess", "--type", "execute", "--verbose=4", app], { encoding: "utf8" });
  expect(assessed.status).toBe(0);
  expect(assessed.stderr).toContain("Notarized Developer ID");
});

test("Info.plist names the version and the bundle id, declares lobby: and names no update feed", () => {
  const json = execFileSync("plutil", ["-convert", "json", "-o", "-", path.join(app, "Contents/Info.plist")], { encoding: "utf8" });
  const plist = JSON.parse(json) as Record<string, unknown> & { CFBundleURLTypes?: { CFBundleURLSchemes?: string[] }[] };
  expect(plist.CFBundleShortVersionString).toBe(VERSION);
  expect(plist.CFBundleIdentifier).toBe("com.deskree.lobby");
  expect((plist.CFBundleURLTypes ?? []).some((type) => type.CFBundleURLSchemes?.includes("lobby"))).toBe(true);
  expect(plist).not.toHaveProperty("SUFeedURL");
});

test("the app carries Lobby's icon, not Electron's", () => {
  const json = execFileSync("plutil", ["-convert", "json", "-o", "-", path.join(app, "Contents/Info.plist")], { encoding: "utf8" });
  const icon = (JSON.parse(json) as { CFBundleIconFile?: string }).CFBundleIconFile ?? "";
  const file = path.join(app, "Contents/Resources", icon.endsWith(".icns") ? icon : `${icon}.icns`);
  expect(fs.readFileSync(file)).toEqual(fs.readFileSync(path.join(LOBBY, "icon/Lobby.icns")));
});

test("the app holds what a packaged start reads, and its own folder nothing else", () => {
  const resources = path.join(app, "Contents/Resources");
  for (const folder of ["microapps", "design", "templates/microapp", "docs/microapps/guide.md", "docs/microapps/README.md"]) {
    const sources = tracked(folder);
    expect(sources.length).toBeGreaterThan(0);
    for (const file of sources) expect(fs.readFileSync(path.join(resources, file))).toEqual(fs.readFileSync(path.join(ROOT, file)));
  }
  const own = tracked("apps/lobby/resources");
  expect(own.length).toBeGreaterThan(0);
  for (const file of own) {
    expect(fs.readFileSync(path.join(resources, path.basename(file)))).toEqual(fs.readFileSync(path.join(ROOT, file)));
  }
  expect(fs.statSync(path.join(resources, "hook-forward.sh")).mode & 0o111).toBe(0o111);

  const inApp = path.join(resources, "app");
  const outside = files(inApp).map((file) => path.relative(inApp, file))
    .filter((file) => !APP_FILES.some((allowed) => file === allowed || file.startsWith(`${allowed}/`)));
  expect(outside).toEqual([]);
  for (const file of ["package.json", "out/main/index.js", "out/cli/lobby.mjs", ADDON, SPEECH]) expect(fs.existsSync(path.join(inApp, file))).toBe(true);
  expect(entries(app).filter((e) => e.isDirectory() && e.name === "samples")).toEqual([]);
  for (const file of [ADDON, SPEECH]) expect(execFileSync("lipo", ["-archs", path.join(inApp, file)], { encoding: "utf8" }).trim()).toBe("arm64");
  expect(fs.statSync(path.join(inApp, SPEECH)).mode & 0o111).toBe(0o111);
});

test("no file in the app holds the home folder's path", () => {
  const home = Buffer.from(os.homedir());
  const hits = files(app).filter((file) => fs.readFileSync(file).includes(home)).map((file) => path.relative(temp, file));
  expect(hits).toEqual([]);
});

test("only the main process names Electron's updater: no page or preload of Lobby's own does", () => {
  // Electron's frameworks ship Squirrel and are not scanned: only what Lobby put in the app's own folder.
  const own = path.join(app, "Contents/Resources/app");
  const hits = files(own).filter((file) => !path.relative(own, file).startsWith(`out${path.sep}main${path.sep}`)).flatMap((file) => {
    const bytes = fs.readFileSync(file);
    return UPDATER.filter((word) => bytes.includes(word)).map((word) => `${path.relative(temp, file)}: ${word}`);
  });
  expect(hits).toEqual([]);
});
