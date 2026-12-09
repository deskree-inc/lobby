import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { APP_NAME, zipName } from "../../scripts/preview-names.mjs";
import { launchLobby } from "./launch-lobby";

// Starts the packaged preview (issue #264) from its own unzipped copy and finds the board: `pnpm --filter lobby
// e2e:packaged-launch`, which packages first. Not a *.spec.ts, so only packaged.config.ts runs it.
//
// A packaged start is not a test build: every test stand-in is off, its window is never quiet and takes the front,
// and it registers for `lobby:` links with macOS. So the test hands it an environment of its own (temp home, profile
// and Claude Code folders, system folders only on PATH and no SHELL, so neither `claude` nor `agent` can be found),
// and afterwards unregisters its copy, puts back the `lobby:` handler it found, removes the copy and checks that
// macOS no longer knows it. Two things stay behind on the machine: when no app handled `lobby:` before, macOS keeps a
// preference naming com.deskree.lobby, and macOS and Chromium may keep records under that id in the account's
// Library. The product owner accepts those before this test is run; it never runs in `pnpm --filter lobby e2e`.
// Whoever runs it on the factory Mac takes /tmp/lobby-factory-e2e.lock first, as factory/checks.sh does.
const LOBBY = path.join(__dirname, "../..");
const VERSION = (JSON.parse(fs.readFileSync(path.join(LOBBY, "package.json"), "utf8")) as { version: string }).version;
const ADDON = "native/window-style/build/Release/window_style.node";
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

let temps: string[] = [];

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

// Launch Services through the system's own JavaScript for Automation: no package. `handler` is the bundle id of the
// default handler for `lobby:`, or "" when there is none; `opener` is the path of the app a `lobby:join` link opens.
function jxa(body: string): string {
  const script = `ObjC.import("AppKit"); ObjC.import("CoreServices"); function run() { ${body} }`;
  return execFileSync("osascript", ["-l", "JavaScript", "-e", script], { encoding: "utf8" }).trim();
}
const handler = () => jxa(`const id = ObjC.unwrap(ObjC.castRefToObject($.LSCopyDefaultHandlerForURLScheme($("lobby")))); return id ?? "";`);
const opener = () => jxa(`const url = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("lobby:join"));
  return url.isNil() ? "" : ObjC.unwrap(url.path);`);
const setHandler = (bundleId: string) =>
  jxa(`return String($.LSSetDefaultHandlerForURLScheme($("lobby"), $(${JSON.stringify(bundleId)})));`);

test.afterEach(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

test("the packaged app starts from its zip on the board, with the window add-on loaded", async () => {
  test.setTimeout(120_000);
  const copy = temp("lobby-packaged-");
  execFileSync("ditto", ["-x", "-k", path.join(LOBBY, "dist", zipName(VERSION)), copy]);
  const lobby = path.join(copy, APP_NAME);
  const realCopy = fs.realpathSync(copy);

  const before = handler();
  for (const program of ["claude", "agent"]) {
    for (const folder of SYSTEM_PATH.split(":")) expect(fs.existsSync(path.join(folder, program))).toBe(false);
  }

  // Built by hand, not from process.env: nothing of the person's own environment reaches the packaged app.
  const env: Record<string, string> = {
    HOME: temp("lobby-packaged-home-"),
    LOBBY_USER_DATA: temp("lobby-packaged-profile-"),
    CLAUDE_CONFIG_DIR: temp("lobby-packaged-claude-config-"),
    LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-packaged-claude-"), "settings.json"),
    PATH: SYSTEM_PATH,
  };
  for (const name of ["TMPDIR", "LANG"]) if (process.env[name] !== undefined) env[name] = process.env[name]!;

  let app: ElectronApplication | undefined;
  try {
    // Not quiet: a packaged app ignores LOBBY_E2E_QUIET anyway, and the env above is passed whole.
    app = await launchLobby({ executablePath: path.join(lobby, "Contents/MacOS/Lobby"), env }, { quiet: false });
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    const execPath = await app.evaluate(() => process.execPath);
    expect(fs.realpathSync(execPath).startsWith(`${realCopy}/`)).toBe(true);

    const page = await app.firstWindow();
    expect(page.url()).toBe("lobby-app://board/");
    await expect(page.getByRole("banner").getByRole("tab", { name: "Home", selected: true })).toBeVisible();

    // The window add-on falls back silently when it cannot load, so the board alone does not prove it: the main
    // process must have the copy's add-on among its open files.
    const addon = fs.realpathSync(path.join(lobby, "Contents/Resources/app", ADDON));
    const pid = String(app.process().pid);
    expect(execFileSync("lsof", ["-n", "-P", "-p", pid, "-F", "n"], { encoding: "utf8" }).split("\n")).toContain(`n${addon}`);
  } finally {
    await app?.close().catch(() => undefined);
    spawnSync(LSREGISTER, ["-u", lobby]);
    if (before !== "" && handler() !== before) setHandler(before);
    for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  }

  // The copy is gone, and macOS neither opens `lobby:` links with it nor lists it.
  const now = opener();
  expect(now === "" || ![copy, realCopy].some((d) => now === d || now.startsWith(`${d}/`))).toBe(true);
  const dump = spawnSync(LSREGISTER, ["-dump"], { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 }).stdout;
  expect(dump.includes(`${copy}/`) || dump.includes(`${realCopy}/`)).toBe(false);
});
