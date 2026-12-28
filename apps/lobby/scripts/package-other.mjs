// Packages Lobby for Windows and Linux (ADR 0070), as scripts/package.mjs does for macOS: `pnpm --filter lobby package`
// on a Windows or Linux machine runs this through package.mjs. It builds for the machine it runs on, x64 or arm64.
//
// Each build holds the built main, preload, renderer and cli under resources/app, and next to them the files of microapps/,
// design/, templates/microapp/, the microapp guide and apps/lobby/resources that git tracks, as the Mac's does under
// Contents/Resources. There is no window add-on: it is macOS's alone. Nothing is signed (ADR 0070).
//
//   Windows: dist/Lobby-win32-<arch>/Lobby.exe, and its zip, dist/Lobby-<version>-win32-<arch>.zip; on x64 also its
//            Squirrel.Windows installer (ADR 0079), dist/Lobby-<version>-win32-x64-setup.exe, which installs it in
//            %LOCALAPPDATA%\Lobby for the person alone, and what that installed copy updates from,
//            dist/Lobby-<version>-full.nupkg and dist/RELEASES.
//   Linux:   dist/Lobby-linux-<arch>/lobby, its tarball, dist/Lobby-<version>-linux-<arch>.tar.gz, and a Debian package,
//            dist/lobby_<version>_<amd64|arm64>.deb, which installs it in /opt/Lobby with a menu entry that also opens
//            lobby: links, and gives Chromium's sandbox helper the setuid bit it needs.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";
import { debName, nupkgName, otherFolder, otherArchiveName, RELEASES, setupName } from "./other-names.mjs";

const lobby = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(lobby, "..", "..");
const dist = join(lobby, "dist");
const APP_FILES = ["package.json", "out/main", "out/preload", "out/renderer", "out/cli"];
// The program that shares the mouse and keyboard with other computers (ADR 0095), built by build:desk.
const deskProgram = (platform) => `native/desk/build/lobby-desk${platform === "win32" ? ".exe" : ""}`;
// What an agent starts on Windows to reach Lobby's tools (ADR 0106), built by build:bridge.
const BRIDGE = "native/bridge/build/lobby-bridge.exe";
const RESOURCES = ["microapps", "design", "templates/microapp", "docs/microapps/guide.md", "docs/microapps/README.md"];

class Failure extends Error {}
const fail = (message) => { throw new Failure(message); };

function run(command, args, what, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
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

export async function packageOther(platform = process.platform, arch = process.arch) {
  if (platform !== "win32" && platform !== "linux") fail(`no build for ${platform}`);
  if (arch !== "x64" && arch !== "arm64") fail(`no build for ${arch}`);
  const pkg = JSON.parse(readFileSync(join(lobby, "package.json"), "utf8"));
  const stage = mkdtempSync(join(tmpdir(), "lobby-package-"));
  try {
    for (const file of [...APP_FILES, deskProgram(platform), ...(platform === "win32" ? [BRIDGE] : [])]) {
      try {
        cpSync(join(lobby, file), join(stage, file), { recursive: true });
      } catch {
        fail(`${file} is missing: run electron-vite build, build:cli, build:desk and build:bridge first`);
      }
    }
    let paths;
    try {
      paths = await packager({
        dir: stage,
        out: dist,
        name: platform === "linux" ? "lobby" : "Lobby",
        executableName: platform === "linux" ? "lobby" : "Lobby",
        platform,
        arch,
        overwrite: true,
        asar: false,
        prune: false,
        electronVersion: pkg.devDependencies.electron,
        appVersion: pkg.version,
        appCopyright: "Deskree",
        ...(platform === "win32" ? {
          icon: join(lobby, "icon", "Lobby.ico"),
          win32metadata: { CompanyName: "Deskree", ProductName: "Lobby", FileDescription: "Lobby", InternalName: "Lobby", OriginalFilename: "Lobby.exe" },
        } : {}),
      });
    } catch (e) {
      fail(`packager failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    // packager names the folder after `name`: put it where the release expects it.
    const made = paths.length === 1 ? paths[0] : fail(`packager wrote ${paths.join(", ")}`);
    const folder = join(dist, otherFolder(platform, arch));
    if (made !== folder) {
      rmSync(folder, { recursive: true, force: true });
      cpSync(made, folder, { recursive: true });
      rmSync(made, { recursive: true, force: true });
    }

    const resources = join(folder, "resources");
    for (const source of RESOURCES) {
      for (const file of tracked(source)) copyTracked(file, join(resources, file));
    }
    const own = relative(root, join(lobby, "resources"));
    for (const file of tracked(own)) copyTracked(file, join(resources, relative(own, file)));
    if (platform === "linux") chmodSync(join(resources, "hook-forward.sh"), 0o755);
    if (platform === "linux") chmodSync(join(resources, "app", deskProgram(platform)), 0o755);

    const archive = join(dist, otherArchiveName(platform, pkg.version, arch));
    rmSync(archive, { force: true });
    if (platform === "win32") {
      // Windows' own tar (bsdtar, in System32 since Windows 10) writes a zip when the name ends in .zip.
      run("tar", ["-a", "-c", "-f", archive, "-C", dist, otherFolder(platform, arch)], "Zipping the app");
    } else {
      run("tar", ["-czf", archive, "-C", dist, otherFolder(platform, arch)], "Making the tarball");
    }
    console.log(relative(root, folder));
    console.log(relative(root, archive));
    if (platform === "linux") console.log(relative(root, deb(folder, pkg.version, arch)));
    if (platform === "win32" && arch === "x64") for (const file of await installer(folder, pkg.version, arch)) console.log(relative(root, file));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// The Squirrel.Windows installer, made with electron-winstaller, which carries Squirrel's own programs and runs on
// Windows. Squirrel installs Lobby in %LOCALAPPDATA%\Lobby\app-<version>, beside its Update.exe, with no question to
// the person and no administrator; src/main/squirrel.ts does Lobby's part of each step. Only x64: update.electronjs.org
// reads one RELEASES file per release, and a second Windows architecture would need its own.
async function installer(folder, version, arch) {
  const out = mkdtempSync(join(tmpdir(), "lobby-squirrel-"));
  try {
    try {
      await squirrelRelease(folder, out, version, arch);
    } catch (e) {
      fail(`electron-winstaller failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    const files = [setupName(version, arch), nupkgName(version), RELEASES];
    return files.map((name) => {
      const to = join(dist, name);
      try {
        copyFileSync(join(out, name), to);
      } catch {
        fail(`electron-winstaller made no ${name}`);
      }
      return to;
    });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// Makes the setup program, the full package and RELEASES for the app in `appDirectory`, into `outputDirectory`; also
// used by scripts/smoke-installer.mjs for its newer build. electron-winstaller picks its 7-Zip for the machine in an
// install script, which pnpm does not run (no dependency's script runs here), so Lobby picks it itself, in a copy of
// the package's programs.
export async function squirrelRelease(appDirectory, outputDirectory, version, arch) {
  const { createWindowsInstaller } = await import("electron-winstaller");
  const vendor = mkdtempSync(join(tmpdir(), "lobby-squirrel-vendor-"));
  try {
    const own = join(dirname(fileURLToPath(import.meta.resolve("electron-winstaller"))), "..", "vendor");
    cpSync(own, vendor, { recursive: true });
    const machine = process.arch === "arm64" ? "arm64" : "x64";
    copyFileSync(join(vendor, `7z-${machine}.exe`), join(vendor, "7z.exe"));
    copyFileSync(join(vendor, `7z-${machine}.dll`), join(vendor, "7z.dll"));
    await createWindowsInstaller({
      appDirectory,
      outputDirectory,
      vendorDirectory: vendor,
      usePackageJson: false,
      name: "Lobby",
      title: "Lobby",
      exe: "Lobby.exe",
      version,
      authors: "Deskree",
      owners: "Deskree",
      description: "See which agent sessions need you",
      setupExe: setupName(version, arch),
      setupIcon: join(lobby, "icon", "Lobby.ico"),
      // Shown in Settings > Apps; Squirrel fetches it when it installs. The repository is public.
      iconUrl: "https://raw.githubusercontent.com/deskree-inc/lobby/main/apps/lobby/icon/Lobby.ico",
      noMsi: true,
      noDelta: true,
    });
  } finally {
    rmSync(vendor, { recursive: true, force: true });
  }
}

// /usr/bin/lobby in the Debian package: `lobby` opens Lobby, as it always has, and with words after it runs the
// command-line tool, on Lobby's own executable run as Node (ADR 0100). src/main/launcher.ts writes the same for Linux.
const DEB_COMMAND = [
  "#!/bin/sh",
  'case "${1-}" in',
  "  -h|--help) ;;",
  '  ""|-*|lobby:*) exec /opt/Lobby/lobby "$@" ;;',
  "esac",
  "export ELECTRON_RUN_AS_NODE=1",
  'exec /opt/Lobby/lobby /opt/Lobby/resources/app/out/cli/lobby.mjs "$@"',
  "",
].join("\n");

// The Debian package, made with dpkg-deb, which Debian and Ubuntu have.
function deb(folder, version, arch) {
  const tree = mkdtempSync(join(tmpdir(), "lobby-deb-"));
  try {
    const opt = join(tree, "opt", "Lobby");
    cpSync(folder, opt, { recursive: true });
    mkdirSync(join(tree, "usr", "bin"), { recursive: true });
    writeFileSync(join(tree, "usr", "bin", "lobby"), DEB_COMMAND, { mode: 0o755 });
    mkdirSync(join(tree, "usr", "share", "applications"), { recursive: true });
    mkdirSync(join(tree, "usr", "share", "icons", "hicolor", "512x512", "apps"), { recursive: true });
    copyFileSync(join(lobby, "icon", "dock.png"), join(tree, "usr", "share", "icons", "hicolor", "512x512", "apps", "lobby.png"));
    writeFileSync(join(tree, "usr", "share", "applications", "lobby.desktop"), [
      "[Desktop Entry]",
      "Name=Lobby",
      "Comment=See which agent sessions need you",
      "Exec=/opt/Lobby/lobby %U",
      "Icon=lobby",
      "Type=Application",
      "Categories=Development;",
      "MimeType=x-scheme-handler/lobby;",
      "StartupWMClass=lobby",
      "",
    ].join("\n"));
    const debian = join(tree, "DEBIAN");
    mkdirSync(debian);
    writeFileSync(join(debian, "control"), [
      "Package: lobby",
      `Version: ${version}`,
      `Architecture: ${arch === "x64" ? "amd64" : "arm64"}`,
      "Maintainer: Lobby",
      "Section: devel",
      "Priority: optional",
      "Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libxss1, libasound2 | libasound2t64, libgbm1, libxtst6, libxi6, libxrandr2, git",
      "Recommends: curl, lsof",
      "Description: Lobby",
      " A desktop app that sits beside an AI coding harness and shows which agent sessions need you.",
      "",
    ].join("\n"));
    // Chromium's sandbox needs its helper owned by root with the setuid bit where unprivileged user namespaces are off,
    // as on Ubuntu 24.04.
    writeFileSync(join(debian, "postinst"), [
      "#!/bin/sh",
      "set -e",
      "chown root:root /opt/Lobby/chrome-sandbox",
      "chmod 4755 /opt/Lobby/chrome-sandbox",
      "command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true",
      "",
    ].join("\n"), { mode: 0o755 });
    writeFileSync(join(debian, "postrm"), [
      "#!/bin/sh",
      "set -e",
      "[ \"$1\" = remove ] || [ \"$1\" = purge ] || exit 0",
      "command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true",
      "",
    ].join("\n"), { mode: 0o755 });
    const out = join(dist, debName(version, arch));
    rmSync(out, { force: true });
    run("dpkg-deb", ["--root-owner-group", "--build", tree, out], "Making the Debian package");
    return out;
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await packageOther();
  } catch (e) {
    if (!(e instanceof Failure)) throw e;
    console.error(`package: ${e.message}`);
    process.exitCode = 1;
  }
}
