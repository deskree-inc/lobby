import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { APP_NAME, releaseZipName, zipName } from "../../scripts/preview-names.mjs";
import { smokeCommand } from "../../scripts/smoke-command.mjs";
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
//
// After the board, it opens the shipped Local servers on a seeded project and presses Start, so the real start dialog
// (issue #303) is seen and screenshotted in the packaged app, then answers Don't start: nothing is ever started.
const LOBBY = path.join(__dirname, "../..");
const VERSION = (JSON.parse(fs.readFileSync(path.join(LOBBY, "package.json"), "utf8")) as { version: string }).version;
// With LOBBY_SIGN_IDENTITY set, as when it was packaged, the signed release's zip is the one started.
const ZIP = process.env.LOBBY_SIGN_IDENTITY ? releaseZipName(VERSION) : zipName(VERSION);
const ADDON = "native/window-style/build/Release/window_style.node";
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const PAGE = "lobby-app://m-local-servers/page.html";
const ASK_URL = "lobby-app://ask/";
const LOADED = { timeout: 15_000 };

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean }>;

let temps: string[] = [];

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
const freePort = () => new Promise<number>((ok) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => ok(p)); });
});
const answers = (p: number) => new Promise<boolean>((ok) => {
  const c = net.connect({ host: "127.0.0.1", port: p }, () => { c.destroy(); ok(true); });
  c.on("error", () => ok(false));
});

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
  execFileSync("ditto", ["-x", "-k", path.join(LOBBY, "dist", ZIP), copy]);
  const lobby = path.join(copy, APP_NAME);
  const realCopy = fs.realpathSync(copy);

  const before = handler();
  for (const program of ["claude", "agent"]) {
    for (const folder of SYSTEM_PATH.split(":")) expect(fs.existsSync(path.join(folder, program))).toBe(false);
  }

  // Built by hand, not from process.env: nothing of the person's own environment reaches the packaged app.
  const home = fs.realpathSync(temp("lobby-packaged-home-"));
  const env: Record<string, string> = {
    HOME: home,
    LOBBY_USER_DATA: temp("lobby-packaged-profile-"),
    CLAUDE_CONFIG_DIR: temp("lobby-packaged-claude-config-"),
    LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-packaged-claude-"), "settings.json"),
    PATH: SYSTEM_PATH,
  };
  for (const name of ["TMPDIR", "LANG"]) if (process.env[name] !== undefined) env[name] = process.env[name]!;

  // For the start dialog: one project, orbit, whose one entry runs a program every Mac has, already on Lobby's list,
  // and Local servers on the board with its switch on.
  const orbit = path.join(home, "orbit");
  const port = await freePort();
  fs.mkdirSync(path.join(orbit, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(orbit, ".claude", "launch.json"), JSON.stringify({
    configurations: [{ name: "Web app", runtimeExecutable: "/bin/sleep", runtimeArgs: ["600"], port }],
  }));
  fs.writeFileSync(path.join(env.LOBBY_USER_DATA, "projects.json"), JSON.stringify({ folders: [orbit] }));
  fs.writeFileSync(path.join(env.LOBBY_USER_DATA, "board.json"), JSON.stringify({ widgets: [{ id: "local-servers", size: "large" }] }));
  fs.writeFileSync(path.join(env.LOBBY_USER_DATA, "grants.json"), JSON.stringify({ "local-servers": { servers: true } }));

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

    // The shipped Local servers' page, orbit's Start, and Lobby's real start dialog, answered Don't start.
    await expect(page.locator('iframe[data-microapp="local-servers"]')).toBeAttached(LOADED);
    expect(await page.evaluate(() =>
      (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run("open_microapp", { id: "local-servers" }))).toMatchObject({ ok: true });
    let servers: Page | undefined;
    await expect.poll(() => (servers = app!.windows().find((p) => !p.isClosed() && p.url().startsWith(PAGE))) !== undefined, LOADED).toBe(true);
    await servers!.waitForLoadState("load");
    await servers!.getByRole("button", { name: "orbit" }).click(LOADED);
    const row = servers!.locator(".server", { hasText: "Web app" });
    await expect(row).toBeVisible(LOADED);
    await row.getByRole("button", { name: "Start" }).click();
    let ask: Page | undefined;
    await expect.poll(() => (ask = app!.windows().find((w) => w.url().startsWith(ASK_URL))) !== undefined, LOADED).toBe(true);
    await expect(ask!.locator("#a-title")).toHaveText("Local servers wants to start Web app in orbit.", LOADED);
    await expect(ask!.locator("#a-note")).toHaveText("It runs with your account's access.");
    await expect.poll(() => ask!.evaluate(() => document.activeElement?.id)).toBe("a-dont-start");
    await ask!.screenshot({ path: test.info().outputPath("packaged-start-dialog-closed.png") });
    await ask!.getByRole("button", { name: "Show command" }).click();
    await expect(ask!.getByRole("button", { name: "Hide command" })).toHaveAttribute("aria-expanded", "true");
    await ask!.screenshot({ path: test.info().outputPath("packaged-start-dialog-open.png") });
    await ask!.getByRole("button", { name: "Don't start" }).click();
    await expect.poll(() => app!.windows().some((w) => !w.isClosed() && w.url().startsWith(ASK_URL)), LOADED).toBe(false);
    expect(await answers(port)).toBe(false);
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

// Opened from the Finder, the app has launchd's environment: system folders only on PATH, no LANG. It takes PATH, LANG
// and the other names of ADR 0067 from the login shell, past what the shell's startup file prints, and nothing else
// the shell sets, so a program installed in ~/.local/bin that runs another from a folder only the shell adds is found.
test("the packaged app opened with launchd's environment takes PATH and LANG from the login shell, and no key", async () => {
  test.setTimeout(120_000);
  const copy = temp("lobby-packaged-env-");
  execFileSync("ditto", ["-x", "-k", path.join(LOBBY, "dist", ZIP), copy]);
  const lobby = path.join(copy, APP_NAME);
  const before = handler();

  const home = fs.realpathSync(temp("lobby-packaged-env-home-"));
  fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  fs.mkdirSync(path.join(home, "tools"));
  fs.writeFileSync(path.join(home, "tools", "made-up-node"), "#!/bin/sh\nprintf found\n", { mode: 0o755 });
  fs.writeFileSync(path.join(home, ".local", "bin", "made-up-tool"), "#!/bin/sh\nexec made-up-node\n", { mode: 0o755 });
  fs.writeFileSync(path.join(home, ".zshrc"), [
    'echo "Welcome back"',
    'export PATH="$HOME/.local/bin:$HOME/tools:$PATH"',
    "export ANTHROPIC_API_KEY=not-for-lobby HTTPS_PROXY=http://proxy.invalid:3128",
  ].join("\n") + "\n");
  const env: Record<string, string> = {
    HOME: home, USER: os.userInfo().username, LOGNAME: os.userInfo().username, SHELL: "/bin/zsh", PATH: SYSTEM_PATH,
    LOBBY_USER_DATA: temp("lobby-packaged-env-profile-"),
    LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-packaged-env-claude-"), "settings.json"),
  };
  if (process.env.TMPDIR !== undefined) env.TMPDIR = process.env.TMPDIR;

  let app: ElectronApplication | undefined;
  try {
    app = await launchLobby({ executablePath: path.join(lobby, "Contents/MacOS/Lobby"), env }, { quiet: false });
    const page = await app.firstWindow();
    await expect(page.getByRole("banner").getByRole("tab", { name: "Home", selected: true })).toBeVisible();
    const got = await app.evaluate(() => {
      const { execFileSync } = process.mainModule!.require("node:child_process") as typeof import("node:child_process");
      return {
        PATH: process.env.PATH ?? "", LANG: process.env.LANG, HTTPS_PROXY: process.env.HTTPS_PROXY, key: process.env.ANTHROPIC_API_KEY,
        ran: execFileSync("/usr/bin/env", ["made-up-tool"], { encoding: "utf8", env: { PATH: process.env.PATH } }),
      };
    });
    expect(got.PATH.split(":").slice(0, 2)).toEqual([path.join(home, ".local", "bin"), path.join(home, "tools")]);
    expect(got.LANG).toMatch(/\.UTF-8$/);
    expect(got.HTTPS_PROXY).toBe("http://proxy.invalid:3128");
    expect(got.key).toBeUndefined();
    expect(got.ran).toBe("found");
  } finally {
    await app?.close().catch(() => undefined);
    spawnSync(LSREGISTER, ["-u", lobby]);
    if (before !== "" && handler() !== before) setHandler(before);
  }
  const now = opener();
  expect(now === "" || !now.startsWith(`${fs.realpathSync(copy)}/`)).toBe(true);
});

// Settings › General › Terminal in the packaged app (ADR 0100): Install writes the command into the test's own home
// folder, it makes and checks a microapp with no node on the PATH, and Remove takes it away.
test("the packaged app installs a lobby command that works with no node", async () => {
  test.setTimeout(180_000);
  const copy = temp("lobby-packaged-command-");
  execFileSync("ditto", ["-x", "-k", path.join(LOBBY, "dist", ZIP), copy]);
  const lobby = path.join(copy, APP_NAME);
  const before = handler();
  for (const folder of SYSTEM_PATH.split(":")) expect(fs.existsSync(path.join(folder, "node"))).toBe(false);

  const home = fs.realpathSync(temp("lobby-packaged-command-home-"));
  const env: Record<string, string> = {
    HOME: home, USER: os.userInfo().username, LOGNAME: os.userInfo().username, SHELL: "/bin/zsh", PATH: SYSTEM_PATH,
    LOBBY_USER_DATA: temp("lobby-packaged-command-profile-"),
    LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-packaged-command-claude-"), "settings.json"),
  };
  if (process.env.TMPDIR !== undefined) env.TMPDIR = process.env.TMPDIR;

  let app: ElectronApplication | undefined;
  try {
    app = await launchLobby({ executablePath: path.join(lobby, "Contents/MacOS/Lobby"), env }, { quiet: false });
    const page = await app.firstWindow();
    await expect(page.getByRole("banner").getByRole("tab", { name: "Home", selected: true })).toBeVisible();
    // This shell's PATH has no ~/.local/bin, though Lobby adds it to its own: the row says what a terminal needs.
    const row = await smokeCommand(app, page, home, { probe: path.join(LOBBY, "test/fixtures/microapps/tool-probe"), extra: { HOME: home } });
    expect(row.detail).toContain("~/.local/bin/lobby");
    expect(row.code).toBe('export PATH="$HOME/.local/bin:$PATH"');
  } finally {
    await app?.close().catch(() => undefined);
    spawnSync(LSREGISTER, ["-u", lobby]);
    if (before !== "" && handler() !== before) setHandler(before);
  }
  const now = opener();
  expect(now === "" || !now.startsWith(`${fs.realpathSync(copy)}/`)).toBe(true);
});
