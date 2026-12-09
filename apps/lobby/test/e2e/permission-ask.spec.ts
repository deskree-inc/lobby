import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// The permission probe asks for servers, which it declares, or for commands, which it does not. The dialog is Lobby's
// real ask window, driven here as the person would: no stand-in answers for it.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const probe = path.join(__dirname, "../fixtures/permission-probe");
const ASK_URL = "lobby-app://ask/";
const SETTINGS_URL = "lobby-app://settings/";
const LOADED = { timeout: 15_000 };

let temps: string[] = [];
let userData: string;
let microapps: string;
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
  fs.cpSync(probe, path.join(microapps, "permission-probe"), { recursive: true });
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "permission-probe", size: "small" }] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    },
  });
  const page = await app.firstWindow();
  await expect(widget(page).locator("body[data-done=yes]")).toBeAttached(LOADED);
  return page;
}

const widget = (page: Page) => page.frameLocator('iframe[data-microapp="permission-probe"]');
const held = () => JSON.parse(fs.readFileSync(path.join(userData, "grants.json"), "utf8"))["permission-probe"]?.servers;
const askWindows = () => app!.windows().filter((w) => w.url().startsWith(ASK_URL));

async function dialog(): Promise<Page> {
  await expect.poll(() => askWindows().length, LOADED).toBe(1);
  const w = askWindows()[0];
  await expect(w.locator("#a-title")).not.toBeEmpty(LOADED);
  return w;
}

async function frameOf(page: Page): Promise<Frame> {
  const frame = await (await page.locator('iframe[data-microapp="permission-probe"]').elementHandle())?.contentFrame();
  if (!frame) throw new Error("no frame for permission-probe");
  return frame;
}

// Runs code in a microapp's frame the way a page's own timer would: with no click behind it. Playwright's evaluate,
// and any locator check inside the frame, counts as one for 5 seconds, so these tests never touch the frame through
// Playwright: they wait for it here too. Undefined while the frame is not there.
async function withoutClick(id: string, code: string): Promise<unknown> {
  return app!.evaluate(({ BrowserWindow }, [id, code]) => {
    const frame = BrowserWindow.getAllWindows()[0]?.webContents.mainFrame.framesInSubtree.find((f) => f.url.startsWith(`lobby-app://m-${id}/`));
    return frame?.executeJavaScript(code, false);
  }, [id, code] as const);
}
const loadedWithoutClick = (id: string) =>
  expect.poll(() => withoutClick(id, `document.readyState === "complete" && typeof window.lobby === "object" && !navigator.userActivation.isActive`), LOADED).toBe(true);

test("request without a click shows nothing", async () => {
  await launch();
  await loadedWithoutClick("permission-probe");
  const result = await withoutClick("permission-probe", `window.lobby.permissions.request(["servers"])`);
  expect(result).toBe(false);
  await new Promise((r) => setTimeout(r, 500));
  expect(askWindows()).toHaveLength(0);
  expect(held()).toBe(false);
});

test("request on a click shows Lobby's dialog with the permission's words", async () => {
  const page = await launch();
  await widget(page).getByRole("button", { name: "Ask", exact: true }).click();
  const d = await dialog();
  await expect(d.locator("#a-title")).toHaveText("Permission probe wants to start and stop local servers");
  await expect(d.locator("#a-note")).toHaveText("It starts and stops the dev servers in your projects.");
  expect(await d.locator("#a-note").evaluate((el) => getComputedStyle(el).fontSize)).toBe("14px");
  await expect(d.getByRole("button", { name: "Open settings" })).toBeVisible();
  await expect(d.getByRole("button", { name: "Don't allow" })).toBeFocused();
  await expect(d.getByRole("button", { name: "Show full command" })).toBeHidden();
});

test("Allow turns the switch on", async () => {
  const page = await launch();
  await widget(page).getByRole("button", { name: "Ask", exact: true }).click();
  await (await dialog()).getByRole("button", { name: "Allow", exact: true }).click();
  await expect(widget(page).locator(".out")).toHaveText("true", LOADED);
  expect(held()).toBe(true);
  // Already on: true at once, with no dialog.
  await widget(page).getByRole("button", { name: "Ask", exact: true }).click();
  await expect(widget(page).locator(".out")).toHaveText("true");
  expect(askWindows()).toHaveLength(0);
});

for (const [how, act] of [
  ["Don't allow", (d: Page) => d.getByRole("button", { name: "Don't allow" }).click()],
  // (the dialog closes on the key, before Playwright is done pressing it)
  ["Escape", (d: Page) => d.keyboard.press("Escape").catch(() => undefined)],
  ["closing", (d: Page) => d.close()],
] as const) {
  test(`${how} leaves it off`, async () => {
    const page = await launch();
    await widget(page).getByRole("button", { name: "Ask", exact: true }).click();
    await act(await dialog());
    await expect(widget(page).locator(".out")).toHaveText("false", LOADED);
    expect(held()).toBe(false);
  });
}

test("Open settings opens the microapp's own page in settings, and leaves it off", async () => {
  const page = await launch();
  await widget(page).getByRole("button", { name: "Ask", exact: true }).click();
  await (await dialog()).getByRole("button", { name: "Open settings" }).click();
  await expect(widget(page).locator(".out")).toHaveText("false", LOADED);
  expect(held()).toBe(false);
  await expect.poll(() => app!.evaluate(({ webContents }, url) =>
    webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.getURL(), SETTINGS_URL), LOADED)
    .toBe(`${SETTINGS_URL}#microapp:permission-probe`);
});

test("a permission the manifest does not declare is refused without a dialog", async () => {
  const page = await launch();
  await widget(page).getByRole("button", { name: "Ask undeclared" }).click();
  await expect(widget(page).locator(".out")).toHaveText("false", LOADED);
  expect(askWindows()).toHaveLength(0);
});

test("the microapp cannot read or click the dialog", async () => {
  const page = await launch();
  await widget(page).getByRole("button", { name: "Ask", exact: true }).click();
  await dialog();
  const frame = await frameOf(page);
  const reach = await frame.evaluate(() => ({
    ask: typeof (window as unknown as { lobbyAsk?: unknown }).lobbyAsk,
    allow: document.querySelector("#a-allow") === null,
  }));
  expect(reach).toEqual({ ask: "undefined", allow: true });
  expect(held()).toBe(false);
});
