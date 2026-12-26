// Tries the Windows installer that `pnpm --filter lobby package` just made, on a Windows runner, as a person would get
// it (ADR 0079): it installs Lobby for this user, Lobby makes its shortcuts and starts, Squirrel updates it to a newer
// build, and uninstalling takes it all away again. The lobby command goes along (ADR 0100): installed from Settings, it
// runs the updated Lobby after the update and is gone after the uninstall. Run by the Windows and Linux workflow, never on a person's machine:
// it installs into this user's %LOCALAPPDATA%\Lobby and stops every Lobby.exe.
//
// The newer build is this one with a higher version in resources\app\package.json, made into a second Squirrel
// release in a temp folder, which Update.exe reads as a local feed: the same RELEASES and full package that
// update.electronjs.org hands an installed Lobby from a GitHub release.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "@playwright/test";
import { otherFolder, setupName } from "./other-names.mjs";
import { squirrelRelease } from "./package-other.mjs";
import { commandFiles, pressInstall, tryCommand } from "./smoke-command.mjs";

if (process.platform !== "win32") throw new Error("smoke-installer: Windows only");
const lobby = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(lobby, "dist");
const { version } = JSON.parse(readFileSync(join(lobby, "package.json"), "utf8"));
const next = version.replace(/(\d+)$/, (n) => String(Number(n) + 1));
const root = join(process.env.LOCALAPPDATA, "Lobby");
const updateExe = join(root, "Update.exe");
const programs = join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (line) => console.log(`smoke-installer: ${line}`);
function fail(message) {
  throw new Error(`smoke-installer: ${message}`);
}
function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 180_000 });
  return { status: result.status, out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}
async function until(what, test, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return;
    await sleep(1000);
  }
  fail(`timed out waiting until ${what}`);
}
// Every Lobby.lnk under a folder, at any depth.
function shortcuts(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).filter((f) => String(f).toLowerCase().endsWith("lobby.lnk"));
}
// The command Windows runs for a lobby: link, or "" when none is set.
function linkCommand() {
  const { status, out } = run("reg", ["query", "HKCU\\Software\\Classes\\lobby\\shell\\open\\command", "/ve"]);
  return status === 0 ? out : "";
}
const stopLobby = () => run("taskkill", ["/F", "/T", "/IM", "Lobby.exe"]);
// The paths of the Lobby.exe programs running now.
const running = () => run("powershell.exe", ["-NoProfile", "-Command", "Get-Process Lobby -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }"]).out;
// Starts Lobby the way its shortcut does, and waits for that version's Lobby.exe to run.
async function startAsShortcutDoes(v) {
  const started = run(updateExe, ["--processStart", "Lobby.exe"]);
  if (started.status !== 0) fail(`Update.exe --processStart exited ${started.status}: ${started.out}`);
  await until(`Lobby ${v} has started`, () => running().includes(`app-${v}`));
}
const appExe = (v) => join(root, `app-${v}`, "Lobby.exe");
const versionIn = (v) => JSON.parse(readFileSync(join(root, `app-${v}`, "resources", "app", "package.json"), "utf8")).version;

if (existsSync(root)) fail(`${root} already exists: this runner has a Lobby installed`);
const setup = join(dist, setupName(version, "x64"));
if (!existsSync(setup)) fail(`${setup} is missing: run pnpm --filter lobby package first`);

// Install: Setup.exe installs, and starts Lobby.exe --squirrel-install, which writes the lobby: link and has Update.exe
// make the shortcuts.
say(`installing ${version}`);
const installed = run(setup, ["--silent"]);
if (installed.status !== 0) fail(`Setup.exe exited ${installed.status}: ${installed.out}`);
await until(`${appExe(version)} and Update.exe are in place`, () => existsSync(appExe(version)) && existsSync(updateExe));
await until("the Start menu has a Lobby shortcut", () => shortcuts(programs).length > 0);
await until("lobby: links open the installed Lobby", () => linkCommand().includes(`app-${version}`));
say(`installed: ${shortcuts(programs).join(", ")}; lobby: links run ${linkCommand().split("\n").pop()}`);
stopLobby();
await startAsShortcutDoes(version);
stopLobby();

// The lobby command, installed from Settings as a person does.
const command = commandFiles(homedir());
const probe = join(lobby, "test", "fixtures", "microapps", "tool-probe");
if (command.some((file) => existsSync(file))) fail("this runner has a lobby command already");
{
  const app = await electron.launch({ executablePath: appExe(version), timeout: 60_000 });
  try {
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.locator(".x-bar").waitFor({ timeout: 30_000 });
    // The line that Settings shows for the PATH does what it says, for the terminals opened after it.
    const { code } = await pressInstall(app, page, homedir());
    const powershell = (line) => run("powershell.exe", ["-NoProfile", "-Command", line]);
    const added = powershell(code);
    if (added.status !== 0) fail(`the line for the PATH exited ${added.status}: ${added.out}`);
    if (!powershell('[Environment]::GetEnvironmentVariable("Path", "User")').out.split(";").includes(dirname(command[0]))) fail("the line for the PATH did not add the command's folder");
  } finally {
    await app.close();
  }
  stopLobby();
  tryCommand(homedir(), { probe });
}
const commandRuns = (v) => command.every((file) => existsSync(file) && readFileSync(file, "utf8").includes(`app-${v}`));
if (!commandRuns(version)) fail(`the lobby command does not run ${version}`);

// Update: a newer release in a local folder, as update.electronjs.org would hand it over.
const work = mkdtempSync(join(tmpdir(), "lobby-smoke-installer-"));
try {
  const app = join(work, "app");
  cpSync(join(dist, otherFolder("win32", "x64")), app, { recursive: true });
  const pkgFile = join(app, "resources", "app", "package.json");
  writeFileSync(pkgFile, JSON.stringify({ ...JSON.parse(readFileSync(pkgFile, "utf8")), version: next }, null, 2));
  const feed = join(work, "feed");
  await squirrelRelease(app, feed, next, "x64");
  say(`updating to ${next}`);
  const updated = run(updateExe, [`--update=${feed}`]);
  if (updated.status !== 0) fail(`Update.exe --update exited ${updated.status}: ${updated.out}`);
  await until(`${appExe(next)} is in place`, () => existsSync(appExe(next)));
  if (versionIn(next) !== next) fail(`the updated app says it is ${versionIn(next)}, not ${next}`);
  // Lobby.exe --squirrel-updated, run by the new version, points lobby: links at it.
  await until("lobby: links open the updated Lobby", () => linkCommand().includes(`app-${next}`));
  if (shortcuts(programs).length === 0) fail("the Start menu shortcut is gone after the update");
  // The shortcut starts Update.exe --processStart Lobby.exe, which starts the newest version.
  await startAsShortcutDoes(next);
  await until("the lobby command runs the updated Lobby", () => commandRuns(next));
  stopLobby();
  tryCommand(homedir(), { probe });
  say(`updated to ${next}, and the Start menu shortcut starts it`);

  // Uninstall: Lobby.exe --squirrel-uninstall takes away the shortcuts and the lobby: link.
  const removed = run(updateExe, ["--uninstall"]);
  if (removed.status !== 0) fail(`Update.exe --uninstall exited ${removed.status}: ${removed.out}`);
  await until("the Start menu shortcut is gone", () => shortcuts(programs).length === 0);
  await until("lobby: links no longer open Lobby", () => linkCommand() === "");
  await until("the lobby command is gone", () => command.every((file) => !existsSync(file)));
  say("uninstalled: no shortcut, no lobby: link and no lobby command are left");
} finally {
  stopLobby();
  rmSync(work, { recursive: true, force: true });
}
