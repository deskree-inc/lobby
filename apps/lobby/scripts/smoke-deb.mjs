// Tries the lobby command that the Debian package puts in /usr/bin (ADR 0100), on a Linux runner where the package that
// `pnpm --filter lobby package` just made is installed: it makes and checks microapps, page included, with nothing in the
// home folder. Run by the Windows and Linux workflow; --tools needs a display, such as xvfb-run's.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tryCommand } from "./smoke-command.mjs";

if (!existsSync("/opt/Lobby/lobby") || !existsSync("/usr/bin/lobby")) throw new Error("smoke-deb: Lobby's package is not installed");
const probe = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "microapps", "tool-probe");
const home = mkdtempSync(join(tmpdir(), "lobby-smoke-home-"));
try {
  tryCommand(home, { probe, extra: { HOME: home } });
} finally {
  rmSync(home, { recursive: true, force: true });
}
