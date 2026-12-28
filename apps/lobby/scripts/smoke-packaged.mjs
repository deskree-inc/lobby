// Starts the Windows or Linux build that `pnpm --filter lobby package` just made, from apps/lobby/dist, on a profile of
// its own, and checks that its window opens on the board with its bar, that Community lists apps, that the lobby command
// installs and works (ADR 0100) and, on Windows, that agents reach Lobby's tools (ADR 0106). Run by the Windows and Linux workflow (ADR 0070); on Linux it needs a display, such as
// xvfb-run's.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "@playwright/test";
import { otherFolder } from "./other-names.mjs";
import { smokeAgents, standInAgents } from "./smoke-agents.mjs";
import { smokeCommand } from "./smoke-command.mjs";

const lobby = join(dirname(fileURLToPath(import.meta.url)), "..");
const platform = process.platform;
if (platform !== "win32" && platform !== "linux") throw new Error("smoke-packaged: Windows and Linux only");
const folder = join(lobby, "dist", otherFolder(platform, process.arch));
const executable = join(folder, platform === "win32" ? "Lobby.exe" : "lobby");
const profile = mkdtempSync(join(tmpdir(), "lobby-smoke-"));
// A home folder of its own, so the lobby command goes there and never beside the person's programs.
const home = mkdtempSync(join(tmpdir(), "lobby-smoke-home-"));
// Stand-ins for the agents, on Windows, found first on the PATH.
const bin = mkdtempSync(join(tmpdir(), "lobby-smoke-bin-"));
if (platform === "win32") standInAgents(bin);
const pathName = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
const { version } = JSON.parse(readFileSync(join(lobby, "package.json"), "utf8"));

const app = await electron.launch({
  executablePath: executable,
  // A tarball's sandbox helper is not setuid; the .deb makes it so.
  args: platform === "linux" ? ["--no-sandbox"] : [],
  env: { ...process.env, LOBBY_USER_DATA: profile, LOBBY_CLAUDE_SETTINGS: join(profile, "settings.json"),
    ...(platform === "win32" ? { USERPROFILE: home, [pathName]: `${bin};${process.env[pathName] ?? ""}` } : { HOME: home }) },
  timeout: 60_000,
});
try {
  const page = await app.firstWindow({ timeout: 60_000 });
  await page.locator(".x-bar").waitFor({ timeout: 30_000 });
  const got = await app.evaluate(({ app: a }) => ({ packaged: a.isPackaged, version: a.getVersion() }));
  if (!got.packaged || got.version !== version) throw new Error(`smoke-packaged: started ${JSON.stringify(got)}, not the packaged ${version}`);
  const end = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--lobby-board-bar-end").trim());
  if (end !== "144px") throw new Error(`smoke-packaged: the bar keeps ${end} for the window's buttons, not 144px`);
  // Community (ADR 0080): the packaged app downloads Lobby's public microapps repository and lists its apps, with no
  // git involved, as on a machine that has none.
  const list = await page.evaluate(() => window.lobbyBoard.community());
  if (!list.ok || list.entries.length === 0) throw new Error(`smoke-packaged: Community did not list its apps: ${JSON.stringify(list)}`);
  console.log(`smoke-packaged: ${otherFolder(platform, process.arch)} ${version} opened its board and listed ${list.entries.length} Community apps`);
  // (--tools opens the page in Chromium's sandbox, which an unpacked folder does not have on Ubuntu: smoke-deb.mjs has it)
  const probe = platform === "win32" ? join(lobby, "test", "fixtures", "microapps", "tool-probe") : undefined;
  await smokeCommand(app, page, home, { probe, extra: { HOME: home, ...(platform === "win32" ? { USERPROFILE: home } : {}) } });
  if (platform === "win32") await smokeAgents(app, page, profile);
} finally {
  await app.close();
  for (const dir of [profile, home, bin]) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
