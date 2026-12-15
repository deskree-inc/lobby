import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";
import { SHOWN } from "./settings-shown";

// The Docs tab (ADR 0061), driven as the person drives it: opened from Add apps and from Settings, read, copied, and left for Home, an
// app, Community and settings and come back to. Every launch gets temp folders of its own, and a Claude Code settings
// path that does not exist.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const SETTINGS_URL = "lobby-app://settings/";
const LOADED = { timeout: 15_000 }; // the first state() can spend up to 5 s looking up the claude program

let temps: string[] = [];
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

async function launch(): Promise<{ page: Page; errors: string[] }> {
  const microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.mkdirSync(microapps);
  fs.cpSync(path.join(fixtures, "page-only"), path.join(microapps, "page-only"), { recursive: true });
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: temp("lobby-e2e-"),
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
      LOBBY_E2E_INSTALL: "1",
    },
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await expect(page.locator(".x-applist > .c-item")).toHaveCount(1, LOADED);
  return { page, errors };
}

// Installs a fixture, which makes Lobby reload the board page: its own reload, the only one it answers. Resolves once
// the page is a new document.
async function installAndReload(page: Page, fixture: string): Promise<void> {
  const dir = path.join(temp("lobby-e2e-import-"), fixture);
  fs.cpSync(path.join(fixtures, fixture), dir, { recursive: true });
  await page.evaluate(() => { (window as unknown as { beforeReload?: boolean }).beforeReload = true; });
  await app!.evaluate((_e, d) => (globalThis as unknown as { lobbyE2eInstalled: { install(d: string): Promise<void> } }).lobbyE2eInstalled.install(d), dir);
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { beforeReload?: boolean }).beforeReload).catch(() => "loading")).toBe("undefined");
}

// The settings view is a view of its own over the board, reached through the main process.
const settingsId = () => app!.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id, SETTINGS_URL);

const inView = <T>(id: number, code: string): Promise<T> => app!.evaluate(({ webContents }, [wcId, js]) => {
  const contents = webContents.fromId(wcId as number);
  if (!contents) throw new Error("the settings view is gone");
  return contents.executeJavaScript(js as string);
}, [id, code] as const) as Promise<T>;

// The bar's tabs, by name, in the order they are drawn. Home has no words: its name is its label.
const TABS = `[...document.querySelectorAll(".c-tabs .c-tab")].map((t) => t.querySelector(".t")?.textContent ?? t.getAttribute("aria-label"))`;
const tabsIn = (id: number) => inView<string[]>(id, TABS);

async function openSettings(page: Page): Promise<number> {
  await page.locator("button.settings").click();
  let id: number | undefined;
  await expect.poll(async () => {
    id = await settingsId();
    return id === undefined ? false : inView<boolean>(id, SHOWN).catch(() => false);
  }, LOADED).toBe(true);
  return id!;
}

// A real click in the settings view: the pointer moves to the middle of the element, presses and lets go.
async function clickIn(id: number, selector: string): Promise<void> {
  const at = await inView<{ x: number; y: number } | null>(id, `(() => {
    const e = document.querySelector(${JSON.stringify(selector)});
    if (!e) return null;
    const b = e.getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
  })()`);
  if (at === null) throw new Error(`nothing in settings matches ${selector}`);
  await app!.evaluate(({ webContents }, [wcId, x, y]) => {
    const contents = webContents.fromId(wcId as number)!;
    contents.sendInputEvent({ type: "mouseMove", x: x as number, y: y as number });
    contents.sendInputEvent({ type: "mouseDown", x: x as number, y: y as number, button: "left", clickCount: 1 });
    contents.sendInputEvent({ type: "mouseUp", x: x as number, y: y as number, button: "left", clickCount: 1 });
  }, [id, at.x, at.y] as const);
}

// Escape in the settings view, as the keyboard sends it: it closes settings on what was in front before.
const escape = (id: number) => app!.evaluate(({ webContents }, wcId) => {
  const contents = webContents.fromId(wcId)!;
  contents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  contents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
}, id);

// Which of the bar's tabs is lit, and which page is on screen under it.
async function inFront(page: Page, which: "home" | "docs" | "community" | "app"): Promise<void> {
  const lit = (selector: string, on: boolean) => expect(page.locator(selector)).toHaveAttribute("aria-selected", String(on));
  await lit(".c-tab.home", which === "home");
  if (await page.locator(".x-docstab").count()) await lit(".x-docstab", which === "docs");
  if (await page.locator(".x-commtab").count()) await lit(".x-commtab", which === "community");
  if (await page.locator(".x-apptab").count()) await lit(".x-apptab", which === "app");
  await expect(page.locator(".x-docs")).toBeVisible({ visible: which === "docs" });
  await expect(page.locator(".x-community")).toBeVisible({ visible: which === "community" });
  await expect(page.locator(".x-home")).toBeVisible({ visible: which === "home" });
  // An app in front is a view of its own over the page; the board says so with has-front.
  await expect(page.locator("body")).toHaveClass(which === "app" ? /has-front/ : /^(?!.*has-front)/);
}

async function openDocs(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Add apps" }).click();
  await page.getByRole("menu", { name: "Add apps" }).getByRole("menuitem", { name: "How to build apps" }).click();
}

test("How to build apps opens Docs as a tab: Lobby's README, then the guide for agents, with a rail that follows the reading and a copy of the whole page", async () => {
  const { page, errors } = await launch();
  await openDocs(page);
  await inFront(page, "docs");
  const docs = page.locator(".x-docs");
  await expect(docs.locator("h1")).toHaveText("Lobby and its apps");
  await expect(docs.locator("h1")).toBeFocused();
  await expect(page.locator(".x-apps")).toBeHidden();

  // The README's six sections, numbered; the last is the reference, marked for agents, and holds the guide.
  await expect(docs.locator("section > h2")).toHaveText(
    ["What Lobby is", "Why build for Lobby", "Install an app", "Build an app", "What an app can do", "Reference"]);
  await expect(docs.locator("section > .num")).toHaveText(["01", "02", "03", "04", "05", "06"]);
  const reference = docs.locator("section").last();
  await expect(reference.locator(".c-tag")).toHaveText("For agents");
  await expect(reference.locator("h3").first()).toHaveText("Start here");
  await expect(reference.locator("h3", { hasText: "lobby.json, field by field" })).toBeVisible();
  // Markdown is drawn, never shown: no heading, fence, bold or table mark is left in the words.
  const words = await docs.locator(".x-docs-prose").evaluate((node) =>
    [...node.querySelectorAll("p, li, td, th, h2, h3, h4, dt, dd")].map((n) => n.textContent ?? ""));
  expect(words.filter((w) => /^(#{1,4} |```|\|)|\*\*/.test(w))).toEqual([]);
  await expect(docs.locator("table").first()).toBeVisible();
  await expect(docs.locator("pre.c-code").first()).toBeVisible();
  // Nothing on the page leads off it: the rail's links only move the reading.
  expect(await docs.locator("a").evaluateAll((links) => links.filter((a) => !a.getAttribute("href")?.startsWith("#")).length)).toBe(0);

  // The rail marks the section being read, and a link in it brings its section to the top.
  const rail = docs.locator(".x-docs-rail");
  await expect(rail.locator("a.on")).toHaveText("What Lobby is");
  await rail.getByRole("link", { name: "Build an app" }).click();
  await expect(rail.locator("a.on")).toHaveText("Build an app");
  await expect(rail.locator("a.on")).toHaveAttribute("aria-current", "location");
  await expect(docs.locator("h2", { hasText: "Build an app" })).toBeFocused();
  await expect(docs.locator("section", { has: page.locator("h2", { hasText: "Build an app" }) })).toBeInViewport();
  await docs.evaluate((node) => node.scrollTo(0, node.scrollHeight));
  await expect(rail.locator("a.on")).toHaveClass(/sub/);
  // The list stays beside the page, whole: it has no scroll of its own, every link is one uncut line, and its last
  // link is above the window's bottom edge, at the smallest size Lobby's window takes.
  expect(await rail.evaluate((node) => getComputedStyle(node).overflowY)).toBe("visible");
  expect(await rail.locator("a").evaluateAll((links) => links.filter((a) => a.scrollWidth > a.clientWidth).map((a) => a.textContent))).toEqual([]);
  expect(await page.evaluate(() => innerHeight)).toBe(748);
  expect(await rail.evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight - 24)).toBe(true);
  await expect(rail.locator("a.on")).toBeInViewport();

  // Copy for your agent: the page as Markdown, written to the clipboard by main.
  await app!.evaluate(({ clipboard }) => clipboard.clear());
  await docs.getByRole("button", { name: "Copy for your agent" }).click();
  await expect(docs.locator(".meta span")).toHaveText("Copied.");
  const copied = await app!.evaluate(({ clipboard }) => clipboard.readText());
  expect(copied.startsWith("# Lobby and its apps\n")).toBe(true);
  expect(copied).toContain("\n## Reference\n");
  expect(copied).toContain("\n### `lobby.json`, field by field\n");

  // Lobby's window is never narrower than the rail and the column need: nothing is wider than the page.
  expect(await docs.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test("Docs stays a tab of its own through Home, an app, Community, settings and a reload of the board", async () => {
  test.setTimeout(120_000); // one long walk: settings opens eight times
  const { page, errors } = await launch();
  await openDocs(page);
  await inFront(page, "docs");
  await page.locator(".x-docs").evaluate((node) => node.scrollTo(0, 900));

  // Home, and back: the tab stays, and the page is where it was left.
  await page.locator(".c-tab.home").click();
  await inFront(page, "home");
  await expect(page.locator(".x-docstab")).toHaveCount(1);
  await page.locator(".x-docstab").click();
  await inFront(page, "docs");
  expect(await page.locator(".x-docs").evaluate((node) => node.scrollTop)).toBe(900);

  // An app: opened from Home it takes the front and Docs waits behind it; the Docs tab takes the front back, and the
  // app's tab takes it again.
  await page.locator(".c-tab.home").click();
  await page.locator(".x-applist > .c-item").filter({ hasText: "Page only" }).click();
  await inFront(page, "app");
  await page.locator(".x-docstab").click();
  await inFront(page, "docs");
  await page.locator(".x-apptab").click();
  await inFront(page, "app");

  // Settings over an app in front: its bar shows Docs after Home, and that tab closes settings on Docs, not on the
  // app that was in front when settings opened.
  let id = await openSettings(page);
  await expect.poll(() => tabsIn(id)).toEqual(["Home", "Docs", "Page only"]);
  await clickIn(id, ".x-docstab");
  await expect.poll(settingsId).toBeUndefined();
  await inFront(page, "docs");
  // And it stays so: nothing that settings' closing sends afterwards puts the app or Home back in front.
  await page.waitForTimeout(500);
  await inFront(page, "docs");

  // Settings over Docs: closed again with Escape, Docs is still in front. Its Home shows Home; its app's tab shows the app.
  id = await openSettings(page);
  await escape(id);
  await expect.poll(settingsId).toBeUndefined();
  await inFront(page, "docs");
  id = await openSettings(page);
  await clickIn(id, ".c-tab.home");
  await expect.poll(settingsId).toBeUndefined();
  await inFront(page, "home");
  await page.locator(".x-docstab").click();
  id = await openSettings(page);
  await clickIn(id, '.x-apptab[data-id="page-only"]');
  await expect.poll(settingsId).toBeUndefined();
  await inFront(page, "app");
  await expect(page.locator(".x-docstab")).toHaveCount(1);

  // Community: opened last, its tab is last. The two tabs of the board's own are never in front together, in either
  // order, in the bar or in settings.
  await page.locator(".c-tab.home").click();
  await page.getByRole("button", { name: "Add apps" }).click();
  await page.getByRole("menuitem", { name: "Community apps" }).click();
  await inFront(page, "community");
  expect(await page.evaluate(TABS)).toEqual(["Home", "Docs", "Page only", "Community"]);
  await page.locator(".x-docstab").click();
  await inFront(page, "docs");
  await page.locator(".x-commtab").click();
  await inFront(page, "community");
  id = await openSettings(page);
  await expect.poll(() => tabsIn(id)).toEqual(["Home", "Docs", "Page only", "Community"]);
  await clickIn(id, ".x-docstab");
  await expect.poll(settingsId).toBeUndefined();
  await inFront(page, "docs");
  id = await openSettings(page);
  await clickIn(id, ".x-commtab");
  await expect.poll(settingsId).toBeUndefined();
  await inFront(page, "community");
  await page.locator(".x-commtab").getByRole("button", { name: "Close Community" }).click();
  await inFront(page, "home");
  await expect(page.locator(".x-docstab")).toHaveCount(1);

  // Lobby reloads the board when an app is installed. The reload keeps the tab and what was in front: Docs in front,
  // then Docs behind Home.
  await page.locator(".x-docstab").click();
  await inFront(page, "docs");
  await installAndReload(page, "widget-only");
  await expect(page.locator(".x-docs h1")).toHaveText("Lobby and its apps", LOADED);
  await inFront(page, "docs");
  await page.locator(".c-tab.home").click();
  await installAndReload(page, "keeps-state");
  await expect(page.locator(".x-applist > .c-item").filter({ hasText: "Keeps state" })).toBeVisible(LOADED);
  await inFront(page, "home");
  await expect(page.locator(".x-docstab")).toHaveCount(1);

  // In settings' bar the tab is the one Home's bar shows, close button and all: the same place and the same width, so
  // its name does not move when settings opens.
  await page.locator(".x-docstab").click();
  await inFront(page, "docs");
  const box = `(() => { const b = document.querySelector(".x-docstab").getBoundingClientRect(); return [Math.round(b.left), Math.round(b.width)]; })()`;
  const onBoard = await page.evaluate(box);
  id = await openSettings(page);
  await expect.poll(() => inView(id, box)).toEqual(onBoard);

  // Its close button there closes Docs and leaves settings open; Home is in front underneath.
  await page.locator(".x-docs").evaluate((node) => node.scrollTo(0, 900));
  await clickIn(id, ".x-docstab .x");
  await expect.poll(() => tabsIn(id)).toEqual(["Home", "Page only"]);
  expect(await settingsId()).toBe(id);
  await expect(page.locator(".x-docstab")).toHaveCount(0);
  await escape(id);
  await expect.poll(settingsId).toBeUndefined();
  await inFront(page, "home");

  // Settings' Microapps page opens it too, beside its title, under the name the + menu gives it.
  await page.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(section: string): void } }).lobbyBoard.openSettings("microapps"));
  await expect.poll(async () => {
    const now = await settingsId();
    if (now === undefined) return false;
    id = now;
    return inView<boolean>(id, SHOWN).catch(() => false);
  }, LOADED).toBe(true);
  expect(await inView(id, `document.querySelector('.s-titlerow [data-key="docs"]').textContent.trim()`)).toBe("How to build apps");
  await clickIn(id, '[data-key="docs"]');
  await expect.poll(settingsId).toBeUndefined();
  await inFront(page, "docs");
  expect(await page.locator(".x-docs").evaluate((node) => node.scrollTop)).toBe(0);
  expect(errors).toEqual([]);
});

test("Community and Docs open last, are dragged among the apps' tabs as theirs are, and keep their places through a reload and in settings", async () => {
  test.setTimeout(90_000);
  const { page, errors } = await launch();
  await installAndReload(page, "keeps-state");
  await expect(page.locator(".x-applist > .c-item")).toHaveCount(2, LOADED);
  const home = page.locator(".c-tab.home");
  const openApp = async (name: string) => {
    await page.locator(".x-applist > .c-item").filter({ hasText: name }).click();
    await expect(page.locator(".x-apptab").filter({ hasText: name })).toHaveAttribute("aria-selected", "true");
    await home.click();
  };
  const tabs = () => page.evaluate(TABS);
  // A drag by the real pointer until the dragged tab's left edge is on the other tab's: it takes that tab's place.
  const drag = async (selector: string, onto: string) => {
    const from = (await page.locator(selector).boundingBox())!;
    const to = (await page.locator(onto).boundingBox())!;
    const y = from.y + from.height / 2;
    await page.mouse.move(from.x + from.width / 2, y);
    await page.mouse.down();
    for (let k = 1; k <= 10; k++) await page.mouse.move(from.x + from.width / 2 + ((to.x - from.x) * k) / 10, y);
    await page.mouse.up();
    // Let go, it stays where it was let go and eases on into its place: it never goes back to where it came from first.
    const left = await page.locator(selector).evaluate((t) => t.getBoundingClientRect().left);
    expect(Math.abs(left - to.x)).toBeLessThan(Math.abs(left - from.x));
  };

  // Each opens at the end of the strip, as an app does.
  await openApp("Page only");
  await page.getByRole("button", { name: "Add apps" }).click();
  await page.getByRole("menuitem", { name: "Community apps" }).click();
  await expect(page.locator(".x-commtab")).toHaveAttribute("aria-selected", "true");
  await home.click();
  await openApp("Keeps state");
  expect(await tabs()).toEqual(["Home", "Page only", "Community", "Keeps state"]);

  // Community is dragged to the front; an app's tab is dragged past it and another app, and main keeps the apps' new
  // order, as settings' bar shows.
  await drag(".x-commtab", '.x-apptab[data-id="page-only"]');
  await expect.poll(tabs).toEqual(["Home", "Community", "Page only", "Keeps state"]);
  await drag('.x-apptab[data-id="keeps-state"]', ".x-commtab");
  await expect.poll(tabs).toEqual(["Home", "Keeps state", "Community", "Page only"]);
  let id = await openSettings(page);
  await expect.poll(() => tabsIn(id)).toEqual(["Home", "Keeps state", "Community", "Page only"]);
  await escape(id);
  await expect.poll(settingsId).toBeUndefined();

  // Lobby's reload of the board keeps the order; Docs, opened after, is last.
  await installAndReload(page, "widget-only");
  await expect.poll(tabs, LOADED).toEqual(["Home", "Keeps state", "Community", "Page only"]);
  await openDocs(page);
  await expect(page.locator(".x-docstab")).toHaveAttribute("aria-selected", "true");
  await expect.poll(tabs).toEqual(["Home", "Keeps state", "Community", "Page only", "Docs"]);

  // Docs dragged between the two apps. Esc puts a drag of Community back, and Community dragged down over the page
  // goes back too: it never splits the window.
  await drag(".x-docstab", '.x-apptab[data-id="page-only"]');
  await expect.poll(tabs).toEqual(["Home", "Keeps state", "Community", "Docs", "Page only"]);
  const box = (await page.locator(".x-commtab").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(box.x + box.width / 2 - 20 * k, box.y + box.height / 2);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 30 * k);
  await page.mouse.up();
  await expect.poll(tabs).toEqual(["Home", "Keeps state", "Community", "Docs", "Page only"]);
  await expect(page.locator(".x-pair")).toHaveCount(0);

  // The app after them closed, then the one before: each stays after the app it followed while that app is open.
  await page.locator('.x-apptab[data-id="page-only"]').getByRole("button", { name: "Close Page only" }).click();
  await expect.poll(tabs).toEqual(["Home", "Keeps state", "Community", "Docs"]);
  id = await openSettings(page);
  await expect.poll(() => tabsIn(id)).toEqual(["Home", "Keeps state", "Community", "Docs"]);
  await escape(id);
  await expect.poll(settingsId).toBeUndefined();
  await page.locator('.x-apptab[data-id="keeps-state"]').getByRole("button", { name: "Close Keeps state" }).click();
  await expect.poll(tabs).toEqual(["Home", "Community", "Docs"]);
  expect(errors).toEqual([]);
});
