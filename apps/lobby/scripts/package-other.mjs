// Packages Lobby for Windows and Linux (ADR 0070), as scripts/package.mjs does for macOS: `pnpm --filter lobby package`
// on a Windows or Linux machine runs this through package.mjs. It builds for the machine it runs on, x64 or arm64.
//
// Each build holds the built main, preload and renderer under resources/app, and next to them the files of microapps/,
// design/, templates/microapp/, the microapp guide and apps/lobby/resources that git tracks, as the Mac's does under
// Contents/Resources. There is no window add-on: it is macOS's alone. Nothing is signed (ADR 0070).
//
//   Windows: dist/Lobby-win32-<arch>/Lobby.exe, and its zip, dist/Lobby-<version>-win32-<arch>.zip
//   Linux:   dist/Lobby-linux-<arch>/lobby, its tarball, dist/Lobby-<version>-linux-<arch>.tar.gz, and a Debian package,
//            dist/lobby_<version>_<amd64|arm64>.deb, which installs it in /opt/Lobby with a menu entry that also opens
//            lobby: links, and gives Chromium's sandbox helper the setuid bit it needs.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";
import { debName, otherFolder, otherArchiveName } from "./other-names.mjs";

const lobby = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(lobby, "..", "..");
const dist = join(lobby, "dist");
const APP_FILES = ["package.json", "out/main", "out/preload", "out/renderer"];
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
    for (const file of APP_FILES) {
      try {
        cpSync(join(lobby, file), join(stage, file), { recursive: true });
      } catch {
        fail(`${file} is missing: run electron-vite build first`);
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
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// The Debian package, made with dpkg-deb, which Debian and Ubuntu have.
function deb(folder, version, arch) {
  const tree = mkdtempSync(join(tmpdir(), "lobby-deb-"));
  try {
    const opt = join(tree, "opt", "Lobby");
    cpSync(folder, opt, { recursive: true });
    mkdirSync(join(tree, "usr", "bin"), { recursive: true });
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
      "Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libxss1, libasound2 | libasound2t64, libgbm1, git",
      "Recommends: curl, lsof",
      "Description: Lobby",
      " A desktop app that sits beside an AI coding harness and shows which agent sessions need you.",
      "",
    ].join("\n"));
    // Chromium's sandbox needs its helper owned by root with the setuid bit where unprivileged user namespaces are off,
    // as on Ubuntu 24.04; the link puts lobby on the PATH.
    writeFileSync(join(debian, "postinst"), [
      "#!/bin/sh",
      "set -e",
      "chown root:root /opt/Lobby/chrome-sandbox",
      "chmod 4755 /opt/Lobby/chrome-sandbox",
      "ln -sf /opt/Lobby/lobby /usr/bin/lobby",
      "command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true",
      "",
    ].join("\n"), { mode: 0o755 });
    writeFileSync(join(debian, "postrm"), [
      "#!/bin/sh",
      "set -e",
      "[ \"$1\" = remove ] || [ \"$1\" = purge ] || exit 0",
      "[ -L /usr/bin/lobby ] && rm -f /usr/bin/lobby",
      "command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true",
      "",
    ].join("\n"), { mode: 0o755 });
    rmSync(join(tree, "usr", "bin"), { recursive: true });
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
