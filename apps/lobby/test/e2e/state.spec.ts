import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, and a Claude Code
// settings path that does not exist. A restart launches again on the same folders. Nothing here reads or
// writes a real one.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const LOADED = { timeout: 15_000 };
const NOTE = { list: [1, "two"], n: 2.5, s: "three", yes: true, none: null };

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

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.cpSync(fixtures, microapps, { recursive: true });
  claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({
    widgets: [{ id: "state-probe", size: "small" }, { id: "intruder", size: "small" }],
  }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: { ...process.env, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps, LOBBY_CLAUDE_SETTINGS: claudeSettings },
  });
  return app.firstWindow();
}

async function restart(): Promise<Page> {
  await app?.close();
  app = undefined;
  return launch();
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

// One state call made in the frame. A rejection's message is read inside the page.
type Outcome = { resolved: true; value?: unknown } | { rejected: string };
const call = (frame: Frame, op: "get" | "set" | "remove" | "keys", ...args: unknown[]): Promise<Outcome> =>
  frame.evaluate(([o, a]) => {
    const state = (window as unknown as { lobby: { state: Record<string, (...x: unknown[]) => Promise<unknown>> } }).lobby.state;
    return state[o]!(...a).then((value) => ({ resolved: true as const, value }), (e: Error) => ({ rejected: e.message }));
  }, [op, args] as const);

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;
const run = (board: Page, name: string, input?: unknown) =>
  board.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run(n as string, i), [name, input] as const);

test("a value set in the state-probe's widget is read back after the widget is reloaded", async () => {
  const page = await launch();
  await done(page, "state-probe");
  await expect(widget(page, "state-probe").getByText("note: none")).toBeVisible();
  expect(await call(await frameOf(page, "state-probe"), "set", "note", NOTE)).toEqual({ resolved: true, value: undefined });

  // The board makes a new frame for the widget.
  expect(await run(page, "remove_widget", { id: "state-probe" })).toMatchObject({ ok: true });
  await expect(page.locator('iframe[data-microapp="state-probe"]')).toHaveCount(0);
  expect(await run(page, "add_widget", { id: "state-probe" })).toMatchObject({ ok: true });
  await done(page, "state-probe");
  await expect(widget(page, "state-probe").getByText(`note: ${JSON.stringify(NOTE)}`)).toBeVisible();
  const frame = await frameOf(page, "state-probe");
  expect(await frame.evaluate(() => (window as unknown as { lobby: { state: { get(key: string): Promise<unknown> } } })
    .lobby.state.get("note"))).toEqual(NOTE);
});

test("it is still there after a restart", async () => {
  test.setTimeout(60_000);
  let page = await launch();
  await done(page, "state-probe");
  expect(await call(await frameOf(page, "state-probe"), "set", "note", "kept")).toEqual({ resolved: true, value: undefined });

  page = await restart();
  await done(page, "state-probe");
  await expect(widget(page, "state-probe").getByText('note: "kept"')).toBeVisible();
  expect(await call(await frameOf(page, "state-probe"), "keys")).toEqual({ resolved: true, value: ["note"] });
  const file = path.join(userData, "microapp-data", "state-probe", "state.json");
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(fs.statSync(path.join(userData, "microapp-data")).mode & 0o777).toBe(0o700);
});

test("the intruder cannot read the state-probe's keys: its own keys are empty", async () => {
  const page = await launch();
  await done(page, "state-probe");
  await done(page, "intruder");
  const probe = await frameOf(page, "state-probe");
  expect(await call(probe, "set", "secret", "the probe's own")).toEqual({ resolved: true, value: undefined });

  const intruder = await frameOf(page, "intruder");
  expect(await call(intruder, "keys")).toEqual({ resolved: true, value: [] });
  expect(await call(intruder, "get", "secret")).toEqual({ resolved: true, value: undefined });
  expect(await call(probe, "keys")).toEqual({ resolved: true, value: ["secret"] });
});

test("a set from the intruder's nested frame is refused", async () => {
  const page = await launch();
  await done(page, "state-probe");
  const probe = await frameOf(page, "state-probe");
  expect(await call(probe, "set", "note", "the probe's own")).toEqual({ resolved: true, value: undefined });
  // main.js appends the nested frame late, so it is there once the intruder is done.
  await done(page, "intruder");
  const intruder = await frameOf(page, "intruder");
  const nested = intruder.childFrames()[0];
  if (!nested) throw new Error("no nested frame in the intruder's widget");

  expect(await call(nested, "set", "note", "the intruder's")).toEqual({
    rejected: expect.stringContaining("This call is not allowed from this page."),
  });
  expect(await call(intruder, "keys")).toEqual({ resolved: true, value: [] });
  expect(fs.existsSync(path.join(userData, "microapp-data", "intruder", "state.json"))).toBe(false);
  expect(await call(probe, "keys")).toEqual({ resolved: true, value: ["note"] });
  expect(await call(probe, "get", "note")).toEqual({ resolved: true, value: "the probe's own" });
});

test("a value that is a function is refused in the page and nothing is sent", async () => {
  const page = await launch();
  await done(page, "state-probe");
  // Electron has no event for an invoke, so the registered handler is wrapped with a counter.
  await app!.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const handle = handlers.get("lobby:state-set")!;
    const counter = globalThis as unknown as { stateSets: number };
    counter.stateSets = 0;
    handlers.set("lobby:state-set", (...args) => {
      counter.stateSets += 1;
      return handle(...args);
    });
  });
  const sets = () => app!.evaluate(() => (globalThis as unknown as { stateSets: number }).stateSets);

  const probe = await frameOf(page, "state-probe");
  const outcome = await probe.evaluate(() => (window as unknown as { lobby: { state: { set(key: string, value: unknown): Promise<void> } } })
    .lobby.state.set("fn", () => 1).then(() => "resolved", (e: Error) => e.message));
  expect(outcome).toBe("The value is not JSON.");
  expect(await sets()).toBe(0);
  expect(await call(probe, "keys")).toEqual({ resolved: true, value: [] });
  // The counter does count a set that is sent.
  expect(await call(probe, "set", "plain", 1)).toEqual({ resolved: true, value: undefined });
  expect(await sets()).toBe(1);

  // Values the page's own check would stop are refused by the main process too, called with the widget's frame.
  const direct = await app!.evaluate(async ({ BrowserWindow, ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers;
    const handle = handlers.get("lobby:state-set")!;
    const mainFrame = BrowserWindow.getAllWindows()[0]!.webContents.mainFrame;
    const senderFrame = mainFrame.frames.find((f) => f.url.startsWith("lobby-app://m-state-probe/"))!;
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    return {
      bigint: await handle({ senderFrame }, "big", BigInt(10)),
      circular: await handle({ senderFrame }, "circular", circular),
      noKey: await handle({ senderFrame }, undefined, 1),
    };
  });
  expect(direct).toEqual({
    bigint: { ok: false, reason: "The value is not JSON." },
    circular: { ok: false, reason: "The value is not JSON." },
    noKey: { ok: false, reason: "The key is not valid." },
  });
  expect(await call(probe, "keys")).toEqual({ resolved: true, value: ["plain"] });
});

test("a set over the limit is refused with the store's reason", async () => {
  const page = await launch();
  await done(page, "state-probe");
  const probe = await frameOf(page, "state-probe");
  expect(await call(probe, "set", "small", "kept")).toEqual({ resolved: true, value: undefined });
  const outcome = await probe.evaluate((n) => (window as unknown as { lobby: { state: { set(key: string, value: unknown): Promise<void> } } })
    .lobby.state.set("big", "x".repeat(n)).then(() => "resolved", (e: Error) => e.message), 5 * 1024 * 1024);
  expect(outcome).toBe("The state would pass its size limit.");
  expect(await call(probe, "get", "small")).toEqual({ resolved: true, value: "kept" });
});
