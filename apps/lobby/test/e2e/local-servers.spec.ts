import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Local servers as it ships, from the repository's microapps folder, against the stand-in server. Each launch gets temp
// folders and a temp home folder holding one project with a .claude/launch.json, already on Lobby's project list. A
// start meets Lobby's real dialog, answered here as the person would.
const shipped = path.join(__dirname, "../../../../microapps");
const fakeServer = path.join(__dirname, "../fake-server.mjs");
const PAGE = "lobby-app://m-local-servers/page.html";
const ASK_URL = "lobby-app://ask/";
const LOADED = { timeout: 15_000 };

let temps: string[] = [];
let userData: string;
let home: string;
let project: string;
let port: number;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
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

test.beforeEach(async () => {
  userData = temp("lobby-e2e-");
  home = temp("lobby-e2e-home-");
  project = path.join(home, "orbit");
  port = await freePort();
  fs.mkdirSync(path.join(project, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(project, ".claude", "launch.json"), JSON.stringify({
    configurations: [{ name: "Web app", runtimeExecutable: process.execPath, runtimeArgs: [fakeServer, String(port)], port }],
  }));
  fs.writeFileSync(path.join(userData, "projects.json"), JSON.stringify({ folders: [project] }));
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "local-servers", size: "large" }] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // A server started here outlives Lobby by design; the test ends it.
  const started = path.join(userData, "servers", "started.json");
  if (fs.existsSync(started)) {
    for (const pid of Object.keys(JSON.parse(fs.readFileSync(started, "utf8")))) {
      try { process.kill(Number(pid), "SIGKILL"); } catch { /* gone */ }
    }
  }
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

const grant = (on: boolean) =>
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "local-servers": { servers: on } }));
const held = () => JSON.parse(fs.readFileSync(path.join(userData, "grants.json"), "utf8"))["local-servers"]?.servers;

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      HOME: home,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: shipped,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    },
  });
  return app.firstWindow();
}

// A project with nothing running starts closed, as the sample's did: open orbit to see its servers.
const openOrbit = (page: Page) => page.getByRole("button", { name: "orbit" }).click(LOADED);

const widget = (board: Page) => board.frameLocator('iframe[data-microapp="local-servers"]');

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean }>;
async function openPage(board: Page): Promise<Page> {
  await expect(board.locator('iframe[data-microapp="local-servers"]')).toBeAttached(LOADED);
  expect(await board.evaluate(() =>
    (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run("open_microapp", { id: "local-servers" }))).toMatchObject({ ok: true });
  let found: Page | undefined;
  await expect.poll(() => (found = app!.windows().find((p) => !p.isClosed() && p.url().startsWith(PAGE))) !== undefined, LOADED).toBe(true);
  await found!.waitForLoadState("load");
  return found!;
}

async function askWindow(): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(() => (found = app!.windows().find((w) => w.url().startsWith(ASK_URL))) !== undefined, LOADED).toBe(true);
  await expect(found!.locator("#a-title")).not.toBeEmpty(LOADED);
  return found!;
}

test("Local servers ships, without the servers switch at first sight", async () => {
  const board = await launch();
  await expect(widget(board).getByRole("button", { name: "Allow" })).toBeVisible(LOADED);
  expect(held()).toBe(false);
});

test("its page opens on the empty state while servers is off, and Allow asks for it", async () => {
  const page = await openPage(await launch());
  await expect(page.getByText("Local servers starts and stops the dev servers in your projects.")).toBeVisible(LOADED);
  await expect(page.getByText("Requires: Permission to start and stop local servers")).toBeVisible();
  await page.getByRole("button", { name: "Allow" }).click();
  const ask = await askWindow();
  await expect(ask.locator("#a-title")).toHaveText("Local servers wants to start and stop local servers");
  await ask.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Local servers" })).toBeVisible(LOADED);
  await openOrbit(page);
  await expect(page.getByText("Web app")).toBeVisible();
  expect(held()).toBe(true);
});

test("with servers on, play starts the fake server and the row shows its port; stop ends it", async () => {
  grant(true);
  const page = await openPage(await launch());
  await openOrbit(page);
  const row = page.locator(".server", { hasText: "Web app" });
  await expect(row).toBeVisible(LOADED);
  await row.getByRole("button", { name: "Start" }).click();
  const ask = await askWindow();
  await expect(ask.locator("#a-title")).toHaveText("Local servers wants to start Web app in orbit.");
  await expect(ask.locator("#a-note")).toHaveText("It runs with your account's access.");
  // (the e2e quiet mode shows the dialog without focus, so the page's own focus is read)
  await expect.poll(() => ask.evaluate(() => document.activeElement?.id)).toBe("a-dont-start");
  await ask.screenshot({ path: test.info().outputPath("start-dialog-closed.png") });
  const toggle = ask.getByRole("button", { name: "Show command" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(ask.locator("#a-command")).toBeHidden();
  await toggle.click();
  await expect(ask.getByRole("button", { name: "Hide command" })).toHaveAttribute("aria-expanded", "true");
  await ask.screenshot({ path: test.info().outputPath("start-dialog-open.png") });
  await expect(ask.locator("#a-lines dt")).toHaveText(["Program", "Argument", "Argument"]);
  await ask.getByRole("button", { name: "Start", exact: true }).click();
  await expect(row.getByRole("button", { name: "Stop" })).toBeVisible(LOADED);
  await expect(row.locator(".port")).toHaveText(`:${port}`);
  expect(await answers(port)).toBe(true);
  await row.getByRole("button", { name: "Stop" }).click();
  await expect(row.getByRole("button", { name: "Start" })).toBeVisible(LOADED);
  expect(await answers(port)).toBe(false);
  // The same entry again: approved, so no dialog.
  const opened: Page[] = [];
  app!.on("window", (w) => opened.push(w));
  await row.getByRole("button", { name: "Start" }).click();
  await expect(row.getByRole("button", { name: "Stop" })).toBeVisible(LOADED);
  expect(opened.filter((w) => w.url().startsWith(ASK_URL))).toEqual([]);
  expect(app!.windows().filter((w) => w.url().startsWith(ASK_URL))).toEqual([]);
});

test("the widget counts what runs, lists it under Recent, and stops it", async () => {
  grant(true);
  const board = await launch();
  const page = await openPage(board);
  await openOrbit(page);
  await page.locator(".server", { hasText: "Web app" }).getByRole("button", { name: "Start" }).click();
  await (await askWindow()).getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.locator(".server", { hasText: "Web app" }).getByRole("button", { name: "Stop" })).toBeVisible(LOADED);
  // Home back in front: Lobby tells the widget, and it reads again at once, well before its 20 s timer.
  await board.getByRole("tab", { name: "Home" }).click();
  await expect(widget(board).locator("#running")).toHaveText("1 running", { timeout: 5_000 });
  const item = widget(board).locator(".list li", { hasText: "Web app" });
  await expect(item.locator(".project")).toHaveText("orbit");
  await item.getByRole("button", { name: "Stop Web app" }).click();
  await expect(item.getByRole("button", { name: "Start Web app" })).toBeVisible(LOADED);
  await expect(item).toHaveClass(/is-stopped/);
  await expect(widget(board).locator("#running")).toHaveText("0 running");
  expect(await answers(port)).toBe(false);
});

test("Don't start in Lobby's dialog starts nothing, and the row shows no failure", async () => {
  grant(true);
  const page = await openPage(await launch());
  await openOrbit(page);
  const row = page.locator(".server", { hasText: "Web app" });
  await expect(row).toBeVisible(LOADED);
  await row.getByRole("button", { name: "Start" }).click();
  const ask = await askWindow();
  await ask.getByRole("button", { name: "Don't start" }).click();
  await expect.poll(() => app!.windows().some((w) => w.url().startsWith(ASK_URL)), LOADED).toBe(false);
  await expect(row.getByRole("button", { name: "Start" })).toBeEnabled(LOADED);
  await expect(page.getByText("Couldn't start")).toHaveCount(0);
  expect(await answers(port)).toBe(false);
});

// The approvals Lobby keeps for Local servers' starts.
const approvals = () => {
  const file = path.join(userData, "servers", "approved.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8"))["local-servers"] ?? [] : [];
};

// Play on Web app, then the dialog answered by act: nothing starts, nothing is remembered, and the row shows no failure.
async function startDeclinedBy(act: (ask: Page) => Promise<unknown>) {
  grant(true);
  const page = await openPage(await launch());
  await openOrbit(page);
  const row = page.locator(".server", { hasText: "Web app" });
  await expect(row).toBeVisible(LOADED);
  await row.getByRole("button", { name: "Start" }).click();
  await act(await askWindow());
  await expect.poll(() => app!.windows().some((w) => w.url().startsWith(ASK_URL)), LOADED).toBe(false);
  await expect(row.getByRole("button", { name: "Start" })).toBeEnabled(LOADED);
  await expect(page.getByText("Couldn't start")).toHaveCount(0);
  expect(await answers(port)).toBe(false);
  expect(approvals()).toEqual([]);
}

test("Escape in Lobby's start dialog starts nothing, remembers nothing, and the row shows no failure", async () => {
  // (the dialog closes on the key, before Playwright is done pressing it)
  await startDeclinedBy((ask) => ask.keyboard.press("Escape").catch(() => undefined));
});

test("closing Lobby's start dialog starts nothing, remembers nothing, and the row shows no failure", async () => {
  await startDeclinedBy((ask) => ask.close());
});

test("an answer the start dialog does not offer starts nothing, remembers nothing, and the row shows no failure", async () => {
  await startDeclinedBy((ask) => ask.evaluate(() =>
    (window as unknown as { lobbyAsk: { answer(choice: string): Promise<unknown> } }).lobbyAsk.answer("always")).catch(() => undefined));
});

test("Start in Lobby's start dialog is held when it first shows and armed within a second", async () => {
  grant(true);
  const page = await openPage(await launch());
  await openOrbit(page);
  // Watched from inside the dialog's page as soon as its document is ready, by what changes, not on a timer, so the
  // state the dialog first shows its title in is the one seen: [ms, title shown, Start disabled].
  await app!.evaluate(({ app: electron }, url) => {
    electron.on("web-contents-created", (_event, contents) => {
      contents.on("dom-ready", () => {
        if (!contents.getURL().startsWith(url)) return;
        void contents.executeJavaScript(`(() => {
          const seen = window.armSeen = [];
          const note = () => { const go = document.getElementById("a-start"); seen.push([performance.now(), document.getElementById("a-title").textContent !== "", go.disabled]); };
          note();
          new MutationObserver(note).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["disabled"] });
        })()`);
      });
    });
  }, ASK_URL);
  const row = page.locator(".server", { hasText: "Web app" });
  await expect(row).toBeVisible(LOADED);
  await row.getByRole("button", { name: "Start" }).click();
  const ask = await askWindow();
  await expect(ask.locator("#a-start")).toBeEnabled(LOADED);
  const seen = await ask.evaluate(() => (window as unknown as { armSeen: [number, boolean, boolean][] }).armSeen);
  const shown = seen.find(([, titled]) => titled);
  const armed = seen.find(([, titled, disabled]) => titled && !disabled);
  expect(shown?.[2]).toBe(true);
  expect(armed![0] - shown![0]).toBeGreaterThan(300);
  expect(armed![0] - shown![0]).toBeLessThan(1_500);
  await ask.getByRole("button", { name: "Don't start" }).click();
  expect(await answers(port)).toBe(false);
});

test("a stranger's server is shown by its program's name, never its arguments", async () => {
  grant(true);
  // (in a folder of the temp home that is no project and has no launch.json, so no entry can claim it)
  const elsewhere = path.join(home, "elsewhere");
  fs.mkdirSync(elsewhere);
  const other = await freePort();
  const pid = Number(execFileSync("/bin/sh", ["-c", `"$0" "$1" "$2" "$3" >/dev/null 2>&1 & echo $!`,
    process.execPath, fakeServer, String(other), "--api-key=made-up-secret"], { cwd: elsewhere, encoding: "utf8" }).trim());
  try {
    await expect.poll(() => answers(other), LOADED).toBe(true);
    const page = await openPage(await launch());
    const program = path.basename(process.execPath);
    const row = page.locator(".server", { hasText: `:${other}` });
    await expect(row).toBeVisible(LOADED);
    await expect(row.locator(".name")).toContainText(program);
    await expect(row.locator(".name")).toHaveAttribute("title", program);
    // (under a project headed by its folder's name, and its folder's path nowhere on the page)
    const project = page.locator(".project", { has: page.locator(".project-head b", { hasText: /^elsewhere$/ }) });
    await expect(project.locator(".server", { hasText: `:${other}` })).toBeVisible(LOADED);
    expect(await page.locator("body").innerText()).not.toContain("made-up-secret");
    expect(await page.content()).not.toContain("made-up-secret");
    expect(await page.content()).not.toContain(elsewhere);
  } finally {
    try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  }
});
