// Builds the window add-on (native/window-style, ADR 0028) where it exists: on macOS only. Windows and Linux have no
// add-on, and Lobby keeps Electron's own title bar there (src/main/window-chrome.ts).
import { spawnSync } from "node:child_process";

if (process.platform !== "darwin") {
  console.log("build-native: no window add-on off macOS");
  process.exit(0);
}
process.exit(spawnSync("pnpm", ["run", "build:native"], { stdio: "inherit", shell: false }).status ?? 1);
