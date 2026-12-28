// Builds native/bridge/build/lobby-bridge.exe, the program a person's agents start on Windows to reach Lobby's tools
// (ADR 0106): `pnpm --filter lobby build:bridge`. Elsewhere the bridge is a script Lobby writes, so there this does
// nothing. It uses nothing but Windows' own libraries, and needs Visual Studio's C++ tools.
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withMsvc } from "./msvc.mjs";

if (process.platform !== "win32") {
  console.log("lobby-bridge.exe is built on Windows only: skipped.");
  process.exit(0);
}
const here = join(dirname(fileURLToPath(import.meta.url)), "..", "native", "bridge");
const build = join(here, "build");
const out = join(build, "lobby-bridge.exe");
mkdirSync(build, { recursive: true });
rmSync(out, { force: true });
withMsvc("lobby-bridge", build, [
  `rc /nologo /fo "${join(build, "bridge.res")}" "${join(here, "bridge.rc")}"`,
  // /MT: the C library goes inside, so the person needs no redistributable. A windows program, not a console one, so no
  // console window opens when an agent starts it. 0x800: its libraries come from Windows' own folder only.
  `cl /nologo /std:c++17 /O2 /W4 /WX /MT /EHsc "${join(here, "bridge_win.cpp")}" "${join(build, "bridge.res")}" /Fo"${join(build, "bridge.obj")}" /Fe"${out}" /link /SUBSYSTEM:WINDOWS /ENTRY:mainCRTStartup /DEPENDENTLOADFLAG:0x800 winhttp.lib`,
]);
console.log(`Built ${out}`);
