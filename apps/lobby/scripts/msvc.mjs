// Compiles a small Windows program with Visual Studio's C++ tools: for desk.mjs and bridge.mjs.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Runs the command lines in `build` with the variables cl.exe needs, which only its own batch file sets, so one small
// batch file calls them all.
export function withMsvc(name, build, lines) {
  const missing = `${name} needs Visual Studio's C++ tools`;
  const vswhere = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!existsSync(vswhere)) throw new Error(missing);
  const studio = execFileSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" }).trim();
  if (studio === "") throw new Error(missing);
  const batch = join(build, "build.cmd");
  writeFileSync(batch, [
    "@echo off",
    `call "${join(studio, "VC", "Auxiliary", "Build", "vcvarsall.bat")}" ${process.arch === "arm64" ? "arm64" : "x64"} >nul || exit /b 1`,
    ...lines.map((line) => `${line} || exit /b 1`),
    "",
  ].join("\r\n"));
  execFileSync("cmd.exe", ["/d", "/s", "/c", `"${batch}"`], { stdio: "inherit", cwd: build, windowsVerbatimArguments: true });
}
