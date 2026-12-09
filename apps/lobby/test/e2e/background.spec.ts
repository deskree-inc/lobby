import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { policyFor } from "../../src/main/host/scheme";
import { launchLobby } from "./launch-lobby";

// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, and a Claude Code
// settings path that does not exist. Nothing here reads or writes a real one. Each test changes only its own copy
// of the fixtures: tool-probe given a full page, or a page that never registers a tool.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const LOADED = { timeout: 15_000 };
const FAILED = "The tool failed.";
const SITE = "lobby-app://m-tool-probe/";
const WAIT_MS = 10_000;
// The wait's timer runs in the app's main process, but `took` is measured here in the test process.
const CLOCK_SLACK_MS = 100;
const CALL_MS = 30_000;

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

const board = (ids: string[]) =>
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: ids.map((id) => ({ id, size: "small" })) }));

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.cpSync(fixtures, microapps, { recursive: true });
  claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
  board(["tool-user", "intruder"]);
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// tool-probe gets a full page with the same body and script as its widget.
function givePage(): void {
  const dir = path.join(microapps, "tool-probe");
  const manifest = path.join(dir, "lobby.json");
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), page: "page.html" }));
  fs.copyFileSync(path.join(dir, "widget.html"), path.join(dir, "page.html"));
}

// tool-probe's script registers nothing and marks itself done.
function neverRegisters(): void {
  fs.writeFileSync(path.join(microapps, "tool-probe", "main.js"), "document.body.dataset.done = \"yes\";\n");
}

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: { ...process.env, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps, LOBBY_CLAUDE_SETTINGS: claudeSettings, LOBBY_E2E_TOOLS: "1" },
  });
  return app.firstWindow();
}

const widget = (page: Page, id: string) => page.frameLocator(`iframe[data-microapp="${id}"]`);

async function done(page: Page, id: string): Promise<void> {
  await expect(widget(page, id).locator("body[data-done=yes]")).toBeAttached(LOADED);
}

async function frameOf(page: Page, id: string): Promise<Frame> {
  const handle = await page.locator(`iframe[data-microapp="${id}"]`).elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error(`no frame for ${id}`);
  return frame;
}

type Tools = { registered(id: string): string[] };
const registered = (id: string) => app!.evaluate((_e, i) => (globalThis as unknown as { lobbyE2eTools: Tools }).lobbyE2eTools.registered(i), id);

// One tool call made in the frame. A rejection's message is read inside the page.
type Outcome = { resolved: unknown } | { rejected: string };
const call = (frame: Frame, microapp: string, tool: string, input: unknown): Promise<Outcome> =>
  frame.evaluate(([m, t, i]) => (window as unknown as { lobby: { tools: { call(m: string, t: string, i: unknown): Promise<unknown> } } })
    .lobby.tools.call(m, t, i).then((resolved) => ({ resolved }), (e: Error) => ({ rejected: e.message })), [microapp, tool, input] as const);

// A call to tool-probe's echo started in the frame and left running; settled() waits for its outcome.
const start = (frame: Frame, text: string) => frame.evaluate((t) => {
  const w = window as unknown as { pending: Promise<unknown>; lobby: { tools: { call(m: string, t: string, i: unknown): Promise<unknown> } } };
  w.pending = w.lobby.tools.call("tool-probe", "echo", { text: t }).then((resolved) => ({ resolved }), (e: Error) => ({ rejected: e.message }));
}, text);
const settled = (frame: Frame) => frame.evaluate(() => (window as unknown as { pending: Promise<Outcome> }).pending);

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;
const run = (page: Page, name: string, input?: unknown) =>
  page.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run(n as string, i), [name, input] as const);

type Usage = { id: string; memoryMB: number; cpuPercent: number };
// The usage numbers, as the settings view reads them (ADR 0039): settings is opened first, so its view exists.
async function usage(page: Page): Promise<Usage[]> {
  await page.evaluate(() => (window as unknown as { lobbyBoard: { prepareSettings(on: boolean): void } }).lobbyBoard.prepareSettings(true));
  await expect.poll(() => app!.evaluate(({ webContents }) => webContents.getAllWebContents()
    .some((w) => w.getURL().startsWith("lobby-app://settings/"))), { timeout: 15_000 }).toBe(true);
  return app!.evaluate(async ({ webContents, ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown) => unknown> })._invokeHandlers;
    const frame = webContents.getAllWebContents().find((w) => w.getURL().startsWith("lobby-app://settings/"))!.mainFrame;
    return handlers.get("settings:usage")!({ senderFrame: frame }) as Usage[];
  });
}

// The Playwright page of a microapp's full page, found by the address it loaded.
async function pageOf(url: string): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(() => {
    found = app!.windows().find((p) => !p.isClosed() && p.url() === url);
    return found !== undefined;
  }).toBe(true);
  await found!.waitForLoadState("load");
  return found!;
}

// Every web contents made from now on whose main frame commits a document of tool-probe's site, recorded in the
// main process at its first commit: a full page Lobby opened, or a page loaded for a call.
const watchCreated = () => app!.evaluate(({ app: electronApp }, site) => {
  const g = globalThis as unknown as { created: { id: number; url: string; pid: number }[] };
  g.created = [];
  electronApp.on("web-contents-created", (_event, contents) => {
    contents.on("did-frame-navigate", (_e, url, _code, _status, isMainFrame) => {
      if (isMainFrame && url.startsWith(site) && !g.created.some((c) => c.id === contents.id)) {
        g.created.push({ id: contents.id, url, pid: contents.getOSProcessId() });
      }
    });
  });
}, SITE);
const created = () => app!.evaluate(() => (globalThis as unknown as { created: { id: number; url: string; pid: number }[] }).created);

// The web contents of tool-probe's site that are open now.
const siteContents = () => app!.evaluate(({ webContents }, site) =>
  webContents.getAllWebContents().filter((c) => !c.isDestroyed() && c.getURL().startsWith(site)).map((c) => c.id), SITE);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Counts the tool registrations the main process has finished with, refused ones included, by wrapping the
// registered handler, so a test waits on the answer rather than on a time.
const countRegistrations = () => app!.evaluate(({ ipcMain }) => {
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers;
  const original = handlers.get("lobby:tool-register")!;
  const g = globalThis as unknown as { registrations: number };
  g.registrations = 0;
  handlers.set("lobby:tool-register", async (event, ...args) => {
    try {
      return await original(event, ...args);
    } finally {
      g.registrations += 1;
    }
  });
});
const registrations = () => app!.evaluate(() => (globalThis as unknown as { registrations: number }).registrations);

test("a call while the page is open is answered by the page, not the widget", async () => {
  givePage();
  board(["tool-probe", "tool-user", "intruder"]);
  const page = await launch();
  await done(page, "tool-probe");
  await done(page, "tool-user");
  await expect.poll(() => registered("tool-probe"), LOADED).toEqual(["echo"]);
  await watchCreated();

  expect(await run(page, "open_microapp", { id: "tool-probe" })).toMatchObject({ ok: true });
  const full = await pageOf(`${SITE}page.html`);
  await expect(full.locator("body[data-done=yes]")).toBeAttached(LOADED);
  expect(await call(await frameOf(page, "tool-user"), "tool-probe", "echo", { text: "page" })).toEqual({ resolved: { echo: "page" } });
  await expect(full.getByText("echo runs: 1")).toBeVisible();
  // The widget is on Home, hidden under the page in front: its count is read, not seen.
  await expect(widget(page, "tool-probe").getByText("echo runs: 0")).toBeAttached();
  // The only contents made for the site is the page Lobby opened: no page was loaded for the call.
  expect((await created()).map((c) => c.url)).toEqual([`${SITE}page.html`]);

  expect(await run(page, "close_microapp", { id: "tool-probe" })).toMatchObject({ ok: true });
  expect(await call(await frameOf(page, "tool-user"), "tool-probe", "echo", { text: "widget" })).toEqual({ resolved: { echo: "widget" } });
  await expect(widget(page, "tool-probe").getByText("echo runs: 1")).toBeVisible();
  expect((await created()).map((c) => c.url)).toEqual([`${SITE}page.html`]);
});

test("a call to tool-probe with nothing open loads it, answers, and its process is gone afterwards", async () => {
  const page = await launch();
  await done(page, "tool-user");
  await watchCreated();
  expect(await siteContents()).toEqual([]);

  expect(await call(await frameOf(page, "tool-user"), "tool-probe", "echo", { text: "unseen" })).toEqual({ resolved: { echo: "unseen" } });
  const made = await created();
  // The committed tool-probe has no page, so its widget's file was loaded.
  expect(made.map((c) => c.url)).toEqual([`${SITE}widget.html`]);
  await expect.poll(() => alive(made[0]!.pid)).toBe(false);
  expect(await siteContents()).toEqual([]);
  expect(await registered("tool-probe")).toEqual([]);
});

test("a closed microapp whose page never registers the tool is refused after the wait and its process is gone", async () => {
  test.setTimeout(60_000);
  neverRegisters();
  const page = await launch();
  await done(page, "tool-user");
  await watchCreated();

  const from = Date.now();
  expect(await call(await frameOf(page, "tool-user"), "tool-probe", "echo", { text: "never" })).toEqual({ rejected: FAILED });
  const took = Date.now() - from;
  expect(took).toBeGreaterThanOrEqual(WAIT_MS - CLOCK_SLACK_MS);
  expect(took).toBeLessThan(CALL_MS);
  const made = await created();
  expect(made.map((c) => c.url)).toEqual([`${SITE}widget.html`]);
  await expect.poll(() => alive(made[0]!.pid)).toBe(false);
  expect(await siteContents()).toEqual([]);
});

test("two calls at once start one process", async () => {
  givePage();
  const page = await launch();
  await done(page, "tool-user");
  await watchCreated();

  // Both sent from one evaluation, so the second reaches the main process while the first one's page loads.
  const both = await (await frameOf(page, "tool-user")).evaluate(() => {
    const tools = (window as unknown as { lobby: { tools: { call(m: string, t: string, i: unknown): Promise<unknown> } } }).lobby.tools;
    return Promise.all([tools.call("tool-probe", "echo", { text: "one" }), tools.call("tool-probe", "echo", { text: "two" })]);
  });
  expect(both).toEqual([{ echo: "one" }, { echo: "two" }]);
  const made = await created();
  expect(made.map((c) => c.url)).toEqual([`${SITE}page.html`]);
  await expect.poll(() => alive(made[0]!.pid)).toBe(false);
  expect(await siteContents()).toEqual([]);
});

test("the background page has the same policy and no storage", async () => {
  test.setTimeout(60_000);
  neverRegisters();
  const page = await launch();
  await done(page, "tool-user");
  const user = await frameOf(page, "tool-user");
  await start(user, "policy");

  // Read while the page waits for a registration that never comes.
  const ready = () => app!.evaluate(({ webContents }, site) => {
    const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().startsWith(site));
    return c ? c.executeJavaScript("document.body?.dataset.done ?? 'loading'") : "none";
  }, SITE);
  await expect.poll(ready, LOADED).toBe("yes");
  const seen = await app!.evaluate(async ({ BrowserWindow, net, session, webContents }, site) => {
    const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().startsWith(site))!;
    const shown = BrowserWindow.getAllWindows().some((w) =>
      w.contentView.children.some((v) => (v as { webContents?: { id: number } }).webContents?.id === c.id));
    return {
      url: c.getURL(),
      csp: (await net.fetch(c.getURL())).headers.get("content-security-policy"),
      origin: await c.executeJavaScript("origin"),
      storage: await c.executeJavaScript("(() => { try { return typeof localStorage.getItem('x'); } catch (e) { return e.name; } })()"),
      defaultSession: c.session === session.defaultSession,
      shown,
      windows: BrowserWindow.getAllWindows().length,
    };
  }, SITE);
  expect(seen).toEqual({
    url: `${SITE}widget.html`,
    csp: policyFor("m-tool-probe") + "; sandbox allow-scripts",
    origin: "null",
    storage: "SecurityError",
    defaultSession: true,
    shown: false,
    windows: 1,
  });

  expect(await settled(user)).toEqual({ rejected: FAILED });
  expect(await siteContents()).toEqual([]);
});

test("the usage numbers count it while it runs", async () => {
  test.setTimeout(60_000);
  neverRegisters();
  const page = await launch();
  await done(page, "tool-user");
  expect((await usage(page)).map((u) => u.id)).not.toContain("tool-probe");
  const user = await frameOf(page, "tool-user");
  await start(user, "usage");

  await expect.poll(async () => (await usage(page)).find((u) => u.id === "tool-probe")?.memoryMB ?? 0, LOADED).toBeGreaterThan(0);
  expect(await settled(user)).toEqual({ rejected: FAILED });
  expect((await usage(page)).map((u) => u.id)).not.toContain("tool-probe");
});

test("a widget whose document is replaced loses its registrations and is never sent a call", async () => {
  board(["tool-probe", "tool-user", "intruder"]);
  const page = await launch();
  await done(page, "tool-probe");
  await done(page, "tool-user");
  await expect.poll(() => registered("tool-probe"), LOADED).toEqual(["echo"]);
  await countRegistrations();
  await watchCreated();

  // A navigation within its own site, which the board's guard allows: the new document is not the widget.
  await (await frameOf(page, "tool-probe")).evaluate(() => {
    setTimeout(() => { location.href = "lobby-app://m-tool-probe/widget.html"; }, 0);
  });
  // The new document's own attempts, echo and sneak, both answered.
  await expect.poll(registrations, LOADED).toBe(2);
  expect(await registered("tool-probe")).toEqual([]);
  await done(page, "tool-probe");
  // The widget is on Home, hidden under the page in front: its count is read, not seen.
  await expect(widget(page, "tool-probe").getByText("echo runs: 0")).toBeAttached();

  expect(await call(await frameOf(page, "tool-user"), "tool-probe", "echo", { text: "elsewhere" })).toEqual({ resolved: { echo: "elsewhere" } });
  const made = await created();
  expect(made.map((c) => c.url)).toEqual([`${SITE}widget.html`]);
  // The widget is on Home, hidden under the page in front: its count is read, not seen.
  await expect(widget(page, "tool-probe").getByText("echo runs: 0")).toBeAttached();
  await expect.poll(() => alive(made[0]!.pid)).toBe(false);
  expect(await registered("tool-probe")).toEqual([]);
});

test("a registration from a frame that is not the microapp's own widget, open page or background page is refused", async () => {
  board(["tool-probe", "tool-user", "intruder"]);
  const page = await launch();
  await done(page, "tool-probe");
  await done(page, "intruder");
  await expect.poll(() => registered("tool-probe"), LOADED).toEqual(["echo"]);
  await countRegistrations();

  const probe = await frameOf(page, "tool-probe");
  await probe.evaluate(() => (document as unknown as { modelContext: { unregisterTool(n: string): void } }).modelContext.unregisterTool("echo"));
  await expect.poll(() => registered("tool-probe")).toEqual([]);

  // A nested frame inside tool-probe's own widget.
  await probe.evaluate(() => new Promise<void>((resolve) => {
    const nested = document.createElement("iframe");
    nested.srcdoc = "<p>nested</p>";
    nested.onload = () => resolve();
    document.body.append(nested);
  }));
  const nested = probe.childFrames()[0]!;
  expect(await nested.evaluate(() => typeof (document as unknown as { modelContext?: unknown }).modelContext)).toBe("object");
  await nested.evaluate(() => (document as unknown as { modelContext: { registerTool(t: unknown): void } }).modelContext
    .registerTool({ name: "echo", execute: () => ({ nested: true }) }));
  await expect.poll(registrations).toBe(1);
  expect(await registered("tool-probe")).toEqual([]);

  // Another microapp's widget, naming tool-probe's tool.
  await (await frameOf(page, "intruder")).evaluate(() => (document as unknown as { modelContext: { registerTool(t: unknown): void } }).modelContext
    .registerTool({ name: "echo", execute: () => ({ intruded: true }) }));
  await expect.poll(registrations).toBe(2);
  expect(await registered("intruder")).not.toContain("echo");
  expect(await registered("tool-probe")).not.toContain("echo");
});

test("a reply from a frame other than the one called is dropped", async () => {
  givePage();
  board(["tool-probe", "tool-user", "intruder"]);
  const page = await launch();
  await done(page, "tool-probe");
  await done(page, "tool-user");
  await done(page, "intruder");
  expect(await run(page, "open_microapp", { id: "tool-probe" })).toMatchObject({ ok: true });
  const full = await pageOf(`${SITE}page.html`);
  await expect(full.locator("body[data-done=yes]")).toBeAttached(LOADED);

  // When the page's real reply arrives, the call is still pending: first a forged reply with its request id is
  // sent from tool-probe's own widget frame and from the intruder's, through the same registered handler. Each
  // widget is found by its own document's host, never by the address its frame reports (the intruder's frame was
  // stopped on its way elsewhere). Each forged reply must pass the caller check, so it reaches the runner.
  await app!.evaluate(({ BrowserWindow, ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers;
    const original = handlers.get("lobby:tool-reply")!;
    const g = globalThis as unknown as { forged: string[] };
    g.forged = [];
    handlers.set("lobby:tool-reply", async (event, requestId, outcome) => {
      const lobby = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!;
      const frames = lobby.webContents.mainFrame.frames;
      const hosts = await Promise.all(frames.map((f) => f.executeJavaScript("location.host") as Promise<string>));
      for (const host of ["m-tool-probe", "m-intruder"]) {
        const senderFrame = frames[hosts.indexOf(host)];
        g.forged.push(await Promise.resolve().then(() => original({ senderFrame }, requestId, { ok: true, value: { forged: true } }))
          .then(() => `${host} answered`, (e: Error) => `${host} ${e.message}`));
      }
      return original(event, requestId, outcome);
    });
  });

  expect(await call(await frameOf(page, "tool-user"), "tool-probe", "echo", { text: "real" })).toEqual({ resolved: { echo: "real" } });
  expect(await app!.evaluate(() => (globalThis as unknown as { forged: string[] }).forged)).toEqual(["m-tool-probe answered", "m-intruder answered"]);
  await expect(full.getByText("echo runs: 1")).toBeVisible();
  // The widget is on Home, hidden under the page in front: its count is read, not seen.
  await expect(widget(page, "tool-probe").getByText("echo runs: 0")).toBeAttached();
});
