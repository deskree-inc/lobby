// Builds native/desk/build/lobby-desk, the program that reads and moves the mouse and keyboard for a desk of several
// computers (ADR 0095): `pnpm --filter lobby build:desk`. It is C with nothing of anyone else's in it but the system's
// own libraries. On macOS it needs the Command Line Tools; on Linux a C compiler and the development files of X11,
// XTest, XInput, XRandR and GIO; on Windows Visual Studio's C++ tools.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "..", "native", "desk");
const build = join(here, "build");
const out = join(build, process.platform === "win32" ? "lobby-desk.exe" : "lobby-desk");
const run = (program, args, options = {}) => execFileSync(program, args, { stdio: "inherit", cwd: here, ...options });
mkdirSync(build, { recursive: true });
rmSync(out, { force: true });

if (process.platform === "darwin") {
  run("clang", ["-O2", "-Wall", "-mmacosx-version-min=12.0", "desk_mac.c", "-framework", "ApplicationServices", "-framework", "CoreFoundation", "-framework", "IOKit", "-o", out]);
} else if (process.platform === "linux") {
  const flags = execFileSync("pkg-config", ["--cflags", "--libs", "x11", "xtst", "xi", "xrandr", "gio-unix-2.0"], { encoding: "utf8" }).trim().split(/\s+/u);
  run("cc", ["-O2", "-Wall", "desk_linux.c", "desk_x11.c", "desk_portal.c", "-o", out, ...flags]);
} else if (process.platform === "win32") {
  // cl.exe needs the variables its own batch file sets, so one small batch file calls both.
  const vswhere = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!existsSync(vswhere)) throw new Error("lobby-desk needs Visual Studio's C++ tools");
  const studio = execFileSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" }).trim();
  if (studio === "") throw new Error("lobby-desk needs Visual Studio's C++ tools");
  const batch = join(build, "build.cmd");
  writeFileSync(batch, [
    "@echo off",
    `call "${join(studio, "VC", "Auxiliary", "Build", "vcvarsall.bat")}" ${process.arch === "arm64" ? "arm64" : "x64"} >nul || exit /b 1`,
    // /MT: the C library goes inside, so the person needs no redistributable.
    `cl /nologo /O2 /W3 /MT /EHsc /D_CRT_SECURE_NO_WARNINGS "${join(here, "desk_win.cpp")}" /Fo"${join(build, "desk.obj")}" /Fe"${out}" user32.lib || exit /b 1`,
    "",
  ].join("\r\n"));
  run("cmd.exe", ["/d", "/s", "/c", `"${batch}"`], { windowsVerbatimArguments: true });
} else {
  throw new Error(`lobby-desk has no part for ${process.platform}`);
}
console.log(`Built ${out}`);
