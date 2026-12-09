import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Home, driven as the person drives it: clicks, keys and the real pointer. Every launch gets temp folders of its
// own: the profile, a microapps folder holding only what the test installs (copies of the fixtures, or small
// microapps written here), and a Claude Code settings path that does not exist. Nothing here reads or writes a
// real one.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const FIRST_FEED = { timeout: 15_000 }; // the first state() can spend up to 5 s looking up the claude program
const CELL = 152;
const GAP = 12;
const MARKUP = "<img src=x onerror=alert(1)>";
// How long the pointer rests on a place before the board answers it: the board's own DWELL_MS, read from its source
// so the test's pause follows it without the board exporting it.
const DWELL_MS = (() => {
  const found = /const DWELL_MS = (\d+);/.exec(fs.readFileSync(path.join(__dirname, "../../src/renderer/board/board.ts"), "utf8"));
  if (!found) throw new Error("board.spec.ts: no \"const DWELL_MS = <n>;\" in src/renderer/board/board.ts, which the drag tests time their pause from");
  return Number(found[1]);
})();

let temps: string[] = [];
let userData: string;
let microapps: string;
let app: ElectronApplication | undefined;
let started: ChildProcess | undefined;          // an app a test started with Electron alone

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.mkdirSync(microapps);
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  if (started && started.exitCode === null && started.signalCode === null) {
    const gone = new Promise((resolve) => started!.once("close", resolve));
    started.kill();
    await gone;
  }
  started = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// A copy of a fixture microapp, under its own id or another one.
function install(fixture: string, as?: { id: string; name: string }): void {
  const dir = path.join(microapps, as?.id ?? fixture);
  fs.cpSync(path.join(fixtures, fixture), dir, { recursive: true });
  if (!as) return;
  const manifest = path.join(dir, "lobby.json");
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), ...as }));
}

// A small microapp written for the test: a widget of plain text at the sizes given, and a page if asked.
function tile(id: string, options: { name?: string; description?: string; sizes?: string[]; page?: boolean; widget?: boolean; icon?: string } = {}): string {
  const dir = path.join(microapps, id);
  fs.mkdirSync(dir);
  const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${id}</title></head><body><p>${id}</p></body></html>`;
  const manifest: Record<string, unknown> = {
    id, name: options.name ?? id, version: "1.0.0", description: options.description ?? `The ${id} tile.`, permissions: [],
  };
  if (options.widget !== false) {
    fs.writeFileSync(path.join(dir, "widget.html"), doc);
    manifest.widget = { file: "widget.html", sizes: options.sizes ?? ["small"] };
  }
  if (options.page) {
    fs.writeFileSync(path.join(dir, "page.html"), doc);
    manifest.page = "page.html";
  }
  if (options.icon) manifest.icon = options.icon;
  fs.writeFileSync(path.join(dir, "lobby.json"), JSON.stringify(manifest));
  return dir;
}

const saveBoard = (widgets: { id: string; size: string; column?: number; row?: number }[]) =>
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets }));

const savedBoard = (): { id: string; size: string }[] => {
  const file = path.join(userData, "board.json");
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { widgets: { id: string; size: string }[] }).widgets : [];
};
const savedOrder = () => savedBoard().map((w) => w.id);
// Where each saved widget is, as "column,row" of its top-left cell.
const savedPlaces = (): Record<string, string> => Object.fromEntries(
  (savedBoard() as { id: string; column?: number; row?: number }[]).map((w) => [w.id, `${w.column},${w.row}`]));

interface Launched { page: Page; errors: string[]; dialogs: string[] }

async function launch(extra: Record<string, string> = {}): Promise<Launched> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    LOBBY_USER_DATA: userData,
    LOBBY_MICROAPPS_DIR: microapps,
    LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    ...extra,
  };
  if (extra.LOBBY_E2E_INSTALL === undefined) delete env.LOBBY_E2E_INSTALL;
  app = await launchLobby({ args: ["."], env: env as Record<string, string> });
  const page = await app.firstWindow();
  // The board page's own uncaught errors and any dialog a page opens.
  const errors: string[] = [];
  const dialogs: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  // Drawn once the first layout and the apps list are in.
  await expect(page.locator(".x-applist > *").first()).toBeAttached();
  return { page, errors, dialogs };
}

async function restart(): Promise<Launched> {
  await app?.close();
  app = undefined;
  return launch();
}

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;
const run = (page: Page, name: string, input?: unknown) =>
  page.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run(n as string, i), [name, input] as const);

// Where each widget is drawn, as "column,row" of its top-left cell, read from the grid placement the page sets.
const positions = (page: Page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll<HTMLElement>(".x-board > .x-widget")].map((c) => [
    c.dataset.id!, `${parseInt(c.style.gridColumn, 10) - 1},${parseInt(c.style.gridRow, 10) - 1}`,
  ]),
));

const spans = (page: Page, id: string) => page.locator(`.x-widget[data-id="${id}"]`).evaluate((c: HTMLElement) => ({
  column: c.style.gridColumn, row: c.style.gridRow, width: c.getBoundingClientRect().width, height: c.getBoundingClientRect().height,
}));

const emptyCellsShown = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll<HTMLElement>(".x-board > .x-cell")].map((c) => `${parseInt(c.style.gridColumn, 10) - 1},${parseInt(c.style.gridRow, 10) - 1}`));

interface Grid { left: number; top: number; cell: number; gap: number }

// The grid's geometry, read from .x-board's computed style.
async function grid(page: Page): Promise<Grid> {
  const g = await page.locator(".x-board").evaluate((b) => {
    const r = b.getBoundingClientRect();
    const s = getComputedStyle(b);
    return { left: r.left, top: r.top, cell: parseFloat(s.gridAutoRows), gap: parseFloat(s.rowGap) };
  });
  expect(g.cell).toBe(CELL);
  expect(g.gap).toBe(GAP);
  return g;
}

const centre = (g: Grid, column: number, row: number) => ({
  x: g.left + column * (g.cell + g.gap) + g.cell / 2,
  y: g.top + row * (g.cell + g.gap) + g.cell / 2,
});

// The board at rest: every glide, landing and edit-mode colour change is a CSS transition inside .x-board.
const settled = (page: Page) =>
  expect.poll(() => page.locator(".x-board").evaluate((b) => b.getAnimations({ subtree: true }).length)).toBe(0);

// Edit widget layout, as Home's menu sends it: the menu is macOS's own, which a test cannot click.
const editLayout = () => app!.evaluate(({ BrowserWindow }) => {
  const lobby = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!;
  lobby.webContents.mainFrame.send("board:edit-layout");
});

async function edit(page: Page): Promise<void> {
  await editLayout();
  await expect(page.locator("html")).toHaveClass(/is-editing/);
  await expect(page.locator(".edit")).toHaveText("Done");
  for (const control of await page.locator(".x-widget .x-widget-edit").all()) await expect(control).toBeVisible();
  await settled(page);
}

// Picks up the widget whose top-left cell is `from`, by the middle of that cell, so the pointer's cell is where its
// top-left would land; and lifts it past the 4 px a click may move. The board ignores a press while it saves the
// previous drop, and the page shows nothing for that, so the press is tried again until the widget is lifted.
async function pickUp(page: Page, g: Grid, from: [number, number]): Promise<void> {
  const a = centre(g, ...from);
  await expect(async () => {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(a.x + 10, a.y + 10, { steps: 2 });
    try {
      await expect(page.locator("html")).toHaveClass(/is-arranging/, { timeout: 1_000 });
    } catch (e) {
      await page.mouse.up();
      throw e;
    }
  }).toPass({ timeout: 10_000 });
}

async function hold(page: Page, g: Grid, at: [number, number], dx = 0, dy = 0): Promise<void> {
  const b = centre(g, ...at);
  await page.mouse.move(b.x + dx, b.y + dy, { steps: 8 });
}

async function drag(page: Page, g: Grid, from: [number, number], to: [number, number]): Promise<void> {
  await pickUp(page, g, from);
  await hold(page, g, to);
  await page.mouse.up();
  // The drop is finished when nothing is lifted any more and the board is at rest: the next press must not land on a
  // widget still in motion.
  await expect(page.locator(".x-widget.is-lifted")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  await settled(page);
}

const widgetFrame = (page: Page, id: string) => page.frameLocator(`iframe[data-microapp="${id}"]`);

// The sessions feed: the ingest address the app wrote, and a hook posted to it.
async function ingestUrl(): Promise<string> {
  const conf = path.join(userData, "ingest-claude-code.conf");
  await expect.poll(() => (fs.existsSync(conf) ? fs.readFileSync(conf, "utf8") : ""), FIRST_FEED).toMatch(/^url = "/);
  return /"(.*)"/.exec(fs.readFileSync(conf, "utf8"))![1]!;
}

async function postHook(sessionId: string): Promise<void> {
  const hook = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/claude-code/hooks/PermissionRequest.json"), "utf8")) as object;
  const response = await fetch(await ingestUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...hook, session_id: sessionId }),
  });
  expect(response.status).toBe(200);
}

test("Add lists the widgets that are not on Home, and choosing one from an empty cell puts it in that cell and in board.json", async () => {
  for (const id of ["s1", "s2", "s3", "s4"]) tile(id);
  tile("wide", { name: "Wide", sizes: ["medium"] });
  tile("extra", { name: "Extra", description: "The one to add." });
  tile("later", { name: "Later", sizes: ["large", "small"] });
  tile("pageonly", { name: "Page only", widget: false, page: true });
  // Four small widgets and a medium one: the medium does not fit beside them, so the fifth cell of the first row is
  // empty and the medium starts the second row.
  saveBoard([{ id: "s1", size: "small" }, { id: "s2", size: "small" }, { id: "s3", size: "small" }, { id: "s4", size: "small" }, { id: "wide", size: "medium" }]);
  const { page, errors } = await launch();
  await expect.poll(() => positions(page)).toEqual({ s1: "0,0", s2: "1,0", s3: "2,0", s4: "3,0", wide: "0,1" });

  // Not editing: no empty cell shows.
  await expect(page.locator(".x-cell")).toHaveCount(0);
  await edit(page);
  expect(await emptyCellsShown(page)).toContain("4,0");

  const target = page.locator(".x-cell").nth((await emptyCellsShown(page)).indexOf("4,0"));
  await target.click();
  const list = target.locator(".x-addlist");
  await expect(list).toBeVisible();
  // Every microapp with a widget, by name only: those on Home have a checkmark and cannot be chosen.
  await expect(list.locator(".c-item:not(.is-added)")).toHaveText(["Extra", "Later"]);
  await expect(list.locator(".c-item.is-added")).toHaveCount(5);
  await expect(list.locator(".c-item.is-added").first()).toHaveAttribute("aria-disabled", "true");
  await expect(list.locator(".d")).toHaveCount(0);
  // The first widget it can add has the focus, not the search.
  await expect(list.locator(".c-item:not(.is-added)").first()).toBeFocused();

  await list.locator(".c-item.is-added").first().click({ force: true });
  await expect(list).toBeVisible();
  await list.getByRole("menuitem", { name: /Extra/ }).click();
  await expect(list).toHaveCount(0);
  await expect.poll(() => positions(page)).toEqual({ s1: "0,0", s2: "1,0", s3: "2,0", s4: "3,0", extra: "4,0", wide: "0,1" });
  await expect.poll(savedPlaces).toEqual({ s1: "0,0", s2: "1,0", s3: "2,0", s4: "3,0", extra: "4,0", wide: "0,1" });

  // The list now holds only what is left; a widget is added at its manifest's first size.
  const next = page.locator(".x-cell").first();
  await next.click();
  await expect(next.locator(".x-addlist .c-item:not(.is-added)")).toHaveText(["Later"]);
  // The search narrows the list by name, and Enter adds the first one not on Home.
  await next.locator(".x-addlist-search input").fill("lat");
  await expect(next.locator(".x-addlist .c-item:not([hidden])")).toHaveText(["Later"]);
  await next.locator(".x-addlist-search input").press("Enter");
  await expect.poll(() => savedBoard().find((w) => w.id === "later")?.size).toBe("large");

  // With every widget on Home, each has its checkmark and none can be chosen; a search with no match says so.
  await page.locator(".x-cell").first().click();
  await expect(page.locator(".x-addlist .c-item:not(.is-added)")).toHaveCount(0);
  await page.locator(".x-addlist-search input").fill("nothing like it");
  await expect(page.locator(".x-addlist-none")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a widget with more than one size has a resize handle at its bottom-right corner; dragging it grows and shrinks the widget, and Esc puts it back", async () => {
  tile("two", { name: "Two sizes", sizes: ["large", "small"] });
  tile("one", { name: "One size", sizes: ["medium"] });
  saveBoard([{ id: "two", size: "small" }, { id: "one", size: "medium" }]);
  const { page, errors } = await launch();
  const handle = page.getByRole("button", { name: "Resize Two sizes" });
  // Only in edit mode, and only on a widget with more than one size; no ⋯ menu.
  await expect(handle).toBeHidden();
  await edit(page);
  await expect(handle).toBeVisible();
  await expect(page.getByRole("button", { name: "Resize One size" })).toHaveCount(0);
  await expect(page.locator(".x-more")).toHaveCount(0);
  const g = await grid(page);

  // The arc sits on the card's corner: its box 6 px past the card's bottom-right.
  const card = await page.locator('.x-widget[data-id="two"]').boundingBox();
  const arc = await page.locator('.x-widget[data-id="two"] .x-resize').boundingBox();
  expect(Math.round(arc!.x + arc!.width - (card!.x + card!.width))).toBe(6);
  expect(Math.round(arc!.y + arc!.height - (card!.y + card!.height))).toBe(6);

  // Grab the arc at its middle and pull down and right by a cell: the card follows, the medium one moves aside.
  const grab = { x: card!.x + card!.width + 2, y: card!.y + card!.height + 2 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + g.cell, grab.y + g.cell, { steps: 10 });
  await expect(page.locator("html")).toHaveClass(/is-resizing/);
  // The card follows the pointer (a cell wider and taller, less the 2 px grab past its edge); the medium one beside it
  // already glides aside for the large size nearest.
  await expect.poll(() => page.locator('.x-widget[data-id="two"]').evaluate((c) => Math.round(c.getBoundingClientRect().width))).toBe(2 * CELL);
  await expect.poll(() => positions(page)).toMatchObject({ one: "2,0" });
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/is-resizing/);
  await expect.poll(savedBoard).toEqual([{ id: "two", size: "large", column: 0, row: 0 }, { id: "one", size: "medium", column: 2, row: 0 }]);
  await expect.poll(() => spans(page, "two")).toMatchObject({ column: "1 / span 2", row: "1 / span 2", width: 2 * CELL + GAP, height: 2 * CELL + GAP });

  // Pulled back up and Esc before letting go: the whole edit is cancelled, the resize saved before it too.
  const big = await page.locator('.x-widget[data-id="two"]').boundingBox();
  await page.mouse.move(big!.x + big!.width + 2, big!.y + big!.height + 2);
  await page.mouse.down();
  await page.mouse.move(big!.x + 40, big!.y + 40, { steps: 10 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/is-editing/);
  await expect.poll(savedBoard).toEqual([{ id: "two", size: "small", column: 0, row: 0 }, { id: "one", size: "medium", column: 1, row: 0 }]);
  await expect.poll(() => spans(page, "two")).toMatchObject({ width: CELL, height: CELL });

  // From the keyboard: the arrows step through the sizes.
  await edit(page);
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => savedBoard()[0]!.size).toBe("large");
  await expect(handle).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => savedBoard()[0]!.size).toBe("small");
  expect(errors).toEqual([]);
});

test("a widget's text is not selected by a drag or a right-click, and nothing in it drags out", async () => {
  tile("words", { name: "Words", page: true });
  saveBoard([{ id: "words", size: "small" }]);
  const { page, errors } = await launch();
  const widget = widgetFrame(page, "words");
  await expect(widget.getByText("words")).toBeVisible();
  const box = await page.locator('.x-widget[data-id="words"]').boundingBox();
  // A drag across the widget's text, then a right-click on it: nothing is selected.
  await page.mouse.move(box!.x + 4, box!.y + 4);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width - 4, box!.y + box!.height - 4, { steps: 6 });
  await page.mouse.up();
  const selected = () => widget.locator("body").evaluate(() => String(window.getSelection()));
  expect(await selected()).toBe("");
  expect(await widget.locator("p").evaluate((p) => {
    const select = new Event("selectstart", { bubbles: true, cancelable: true });
    const drag = new Event("dragstart", { bubbles: true, cancelable: true });
    return [p.dispatchEvent(select), p.dispatchEvent(drag), getComputedStyle(p).userSelect];
  })).toEqual([false, false, "none"]);
  expect(errors).toEqual([]);
});

test("Remove takes the widget off, and the last one leaves Home empty with its sentence", async () => {
  tile("first", { name: "First" });
  tile("second", { name: "Second" });
  saveBoard([{ id: "first", size: "small" }, { id: "second", size: "small" }]);
  const { page, errors } = await launch();
  await expect(page.locator(".x-empty")).toBeHidden();
  await edit(page);

  // The badge at the corner.
  await page.getByRole("button", { name: "Remove First" }).click();
  await expect(page.locator(".x-widget")).toHaveCount(1);
  await expect.poll(savedOrder).toEqual(["second"]);
  // The one left stays where it was.
  await expect.poll(() => positions(page)).toEqual({ second: "1,0" });

  // The last one. Still editing, Home keeps its grid of empty cells.
  await page.getByRole("button", { name: "Remove Second" }).click();
  await expect(page.locator(".x-widget")).toHaveCount(0);
  await expect.poll(savedOrder).toEqual([]);
  await expect(page.locator(".x-cell").first()).toBeVisible();
  await expect(page.locator(".x-empty")).toBeHidden();

  // Done: Home says it is empty, and its button starts editing again.
  await page.locator(".edit").click();
  const empty = page.locator(".x-empty");
  await expect(empty).toBeVisible();
  await expect(page.locator(".x-board")).toBeHidden();
  await expect(empty.locator(".h")).toHaveText("Home is empty");
  await expect(empty.locator("p")).toHaveText("Choose Edit Home, then an empty cell, to add a widget.");
  await empty.getByRole("button", { name: "Edit Home" }).click();
  await expect(page.locator("html")).toHaveClass(/is-editing/);
  await expect(page.locator(".x-cell").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a widget dragged onto another of its size swaps with it, onto any empty cell goes exactly there, and the places are the same after a restart", async () => {
  for (const id of ["a", "b", "c"]) tile(id);
  saveBoard(["a", "b", "c"].map((id) => ({ id, size: "small" })));
  let { page, errors } = await launch();
  await edit(page);
  const g = await grid(page);

  // a onto c: the two swap.
  await drag(page, g, [0, 0], [2, 0]);
  await expect.poll(savedPlaces).toEqual({ a: "2,0", b: "1,0", c: "0,0" });
  await expect.poll(() => positions(page)).toEqual({ c: "0,0", b: "1,0", a: "2,0" });

  // b onto an empty cell lower down: it goes there, and the others stay put.
  await drag(page, g, [1, 0], [3, 2]);
  await expect.poll(savedPlaces).toEqual({ a: "2,0", b: "3,2", c: "0,0" });
  await expect.poll(() => positions(page)).toEqual({ c: "0,0", a: "2,0", b: "3,2" });

  // A press that moves less than 4 px is a click: nothing is lifted and nothing moves.
  const c = centre(g, 0, 0);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x + 2, c.y + 2);
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  expect(await positions(page)).toEqual({ c: "0,0", a: "2,0", b: "3,2" });
  // Done keeps them.
  await page.locator(".edit").click();
  expect(await positions(page)).toEqual({ c: "0,0", a: "2,0", b: "3,2" });
  expect(errors).toEqual([]);

  ({ page, errors } = await restart());
  await expect.poll(() => positions(page)).toEqual({ c: "0,0", a: "2,0", b: "3,2" });
  expect(savedPlaces()).toEqual({ a: "2,0", b: "3,2", c: "0,0" });
  expect(errors).toEqual([]);
});

// The product owner, 2026-12-09: in edit mode each widget has a menu button whose menu moves it one place earlier
// or later in the board's order, read row by row. Everything after entering edit mode is a key press.
test("a widget can be moved from the keyboard, and its place is the same after a restart", async () => {
  tile("a", { name: "Alpha" });
  tile("b", { name: "Beta" });
  tile("c", { name: "Gamma" });
  saveBoard([{ id: "a", size: "small", column: 0, row: 0 }, { id: "b", size: "small", column: 1, row: 0 }, { id: "c", size: "small", column: 2, row: 0 }]);
  let { page, errors } = await launch();
  const moveButton = (name: string) => page.getByRole("button", { name: `Move ${name}`, exact: true });
  const menuOf = (name: string) => page.getByRole("menu", { name: `Move ${name}`, exact: true });
  const item = (name: string, label: string) => menuOf(name).getByRole("menuitem", { name: label, exact: true });
  const moveAlpha = moveButton("Alpha");
  const menu = menuOf("Alpha");
  const earlier = item("Alpha", "Move earlier");
  const later = item("Alpha", "Move later");
  // Outside edit mode the button is hidden.
  await expect(moveAlpha).toBeHidden();

  await edit(page);
  for (const name of ["Alpha", "Beta", "Gamma"]) await expect(moveButton(name)).toBeVisible();
  await expect(moveAlpha).toHaveAttribute("aria-haspopup", "menu");
  await expect(moveAlpha).toHaveAttribute("aria-expanded", "false");

  // Enter opens its menu: Move earlier, off for the first widget, then Move later, which takes the focus.
  await moveAlpha.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText(["Move earlier", "Move later"]);
  await expect(moveAlpha).toHaveAttribute("aria-expanded", "true");
  await expect(earlier).toHaveAttribute("aria-disabled", "true");
  await expect(later).toBeFocused();

  // Move later: Alpha and Beta swap. The menu closes and the focus is back on Alpha's menu button.
  await page.keyboard.press("Enter");
  await expect.poll(savedPlaces).toEqual({ a: "1,0", b: "0,0", c: "2,0" });
  await expect.poll(() => positions(page)).toEqual({ a: "1,0", b: "0,0", c: "2,0" });
  await expect(menu).toHaveCount(0);
  await expect(moveAlpha).toBeFocused();
  await expect(moveAlpha).toHaveAttribute("aria-expanded", "false");

  // Again from the same button: Enter, Tab to Move later, Enter. Alpha and Gamma swap.
  await page.keyboard.press("Enter");
  await expect(earlier).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(later).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(savedPlaces).toEqual({ a: "2,0", b: "0,0", c: "1,0" });
  await expect.poll(() => positions(page)).toEqual({ a: "2,0", b: "0,0", c: "1,0" });
  await expect(moveAlpha).toBeFocused();

  // Alpha is last now: Move later is off, and Move earlier takes it back one place.
  await page.keyboard.press("Enter");
  await expect(later).toHaveAttribute("aria-disabled", "true");
  await expect(earlier).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(savedPlaces).toEqual({ a: "1,0", b: "0,0", c: "2,0" });
  await expect.poll(() => positions(page)).toEqual({ a: "1,0", b: "0,0", c: "2,0" });
  await expect(moveAlpha).toBeFocused();

  // Esc closes only the menu and gives the focus back to its button; a second Esc puts the whole edit back.
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(moveAlpha).toBeFocused();
  await expect(moveAlpha).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("html")).toHaveClass(/is-editing/);
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).not.toHaveClass(/is-editing/);
  await expect.poll(savedPlaces).toEqual({ a: "0,0", b: "1,0", c: "2,0" });
  await expect.poll(() => positions(page)).toEqual({ a: "0,0", b: "1,0", c: "2,0" });

  // Done, from the keyboard, keeps a move.
  await edit(page);
  await moveAlpha.focus();
  await page.keyboard.press("Enter");
  await expect(later).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(savedPlaces).toEqual({ a: "1,0", b: "0,0", c: "2,0" });
  await expect(moveAlpha).toBeFocused();
  await page.locator(".edit").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).not.toHaveClass(/is-editing/);
  await expect(moveAlpha).toBeHidden();
  expect(await positions(page)).toEqual({ a: "1,0", b: "0,0", c: "2,0" });
  expect(savedPlaces()).toEqual({ a: "1,0", b: "0,0", c: "2,0" });
  expect(errors).toEqual([]);

  ({ page, errors } = await restart());
  await expect.poll(() => positions(page)).toEqual({ a: "1,0", b: "0,0", c: "2,0" });
  expect(savedPlaces()).toEqual({ a: "1,0", b: "0,0", c: "2,0" });
  expect(errors).toEqual([]);

  // The order is row by row: Move later on the widget ending a row swaps it with the first one on the next row.
  await app?.close();
  app = undefined;
  saveBoard([{ id: "a", size: "small", column: 0, row: 0 }, { id: "b", size: "small", column: 1, row: 0 }, { id: "c", size: "small", column: 0, row: 1 }]);
  ({ page, errors } = await launch());
  await edit(page);
  await moveButton("Beta").focus();
  await page.keyboard.press("Enter");
  await expect(item("Beta", "Move earlier")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(item("Beta", "Move later")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(savedPlaces).toEqual({ a: "0,0", b: "0,1", c: "1,0" });
  await expect.poll(() => positions(page)).toEqual({ a: "0,0", b: "0,1", c: "1,0" });
  await expect(moveButton("Beta")).toBeFocused();
  expect(errors).toEqual([]);
});

test("Esc, or leaving Home while editing, ends edit mode and puts back every move, resize, add and removal made in it", async () => {
  for (const id of ["a", "b"]) tile(id, { sizes: ["small", "medium"] });
  tile("extra");
  tile("app", { name: "App", widget: false, page: true });
  saveBoard([{ id: "a", size: "small" }, { id: "b", size: "small" }]);
  const { page, errors } = await launch();
  await edit(page);
  const g = await grid(page);
  const before = { a: "0,0", b: "1,0" };
  expect(await positions(page)).toEqual(before);

  await drag(page, g, [0, 0], [4, 3]);
  await expect.poll(savedPlaces).toEqual({ a: "4,3", b: "1,0" });
  expect((await run(page, "move_widget", { id: "b", size: "medium" })).ok).toBe(true);
  expect((await run(page, "add_widget", { id: "extra", column: 0, row: 0 })).ok).toBe(true);
  await expect.poll(savedOrder).toEqual(["a", "b", "extra"]);

  // An app comes to the front: Home is left.
  expect((await run(page, "open_microapp", { id: "app" })).ok).toBe(true);
  await expect(page.locator("html")).not.toHaveClass(/is-editing/);
  await expect.poll(savedBoard).toEqual([{ id: "a", size: "small", column: 0, row: 0 }, { id: "b", size: "small", column: 1, row: 0 }]);
  await page.locator(".c-tab.home").click();
  await expect.poll(() => positions(page)).toEqual(before);

  // Esc does the same, wherever the focus is on Home.
  await edit(page);
  await drag(page, g, [1, 0], [3, 3]);
  await expect.poll(savedPlaces).toEqual({ a: "0,0", b: "3,3" });
  await page.locator(".x-apps .c-sh").click();
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).not.toHaveClass(/is-editing/);
  await expect.poll(savedPlaces).toEqual({ a: "0,0", b: "1,0" });

  // A removal is put back too, at its place and size.
  await edit(page);
  await page.getByRole("button", { name: "Remove a" }).click();
  await expect.poll(savedOrder).toEqual(["b"]);
  await page.locator(".x-apptab").first().click();
  await expect(page.locator("html")).not.toHaveClass(/is-editing/);
  await expect.poll(savedPlaces).toEqual({ b: "1,0", a: "0,0" });
  expect(errors).toEqual([]);
});

test("dragging across widgets of different sizes never reverses a preview while the pointer stays in one cell", async () => {
  tile("a");
  tile("m", { sizes: ["medium"] });
  tile("b");
  tile("l", { sizes: ["large"] });
  tile("c");
  saveBoard([{ id: "a", size: "small" }, { id: "m", size: "medium" }, { id: "b", size: "small" }, { id: "l", size: "large" }, { id: "c", size: "small" }]);
  const { page, errors } = await launch();
  // Row 0: a m m b c; rows 1 and 2: l l, then empty cells.
  await expect.poll(() => positions(page)).toEqual({ a: "0,0", m: "1,0", b: "3,0", l: "0,1", c: "4,0" });
  await edit(page);
  const g = await grid(page);

  // Every distinct placement the page draws, in order.
  await page.evaluate(() => {
    const w = window as unknown as { seen: string[] };
    w.seen = [];
    const snap = () => [...document.querySelectorAll<HTMLElement>(".x-board > .x-widget")]
      .map((c) => `${c.dataset.id}@${c.style.gridColumn}/${c.style.gridRow}`).sort().join(" ");
    let last = snap();
    new MutationObserver(() => {
      const now = snap();
      if (now !== last) w.seen.push(now);
      last = now;
    }).observe(document.querySelector(".x-board")!, { attributes: true, subtree: true, attributeFilter: ["style"] });
  });
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen.splice(0));

  // Enters a cell, then wanders inside it for a while, the widgets gliding underneath: the preview may change once,
  // when the place is answered, and never again while the pointer stays. Where `certain`, it must change once.
  const dwellIn = async (at: [number, number], label: string, certain: boolean) => {
    await seen();
    const c = centre(g, ...at);
    // In one step, so the pointer is never in another cell on the way, where the board would rightly preview too.
    await page.mouse.move(c.x, c.y);
    for (const [dx, dy] of [[30, 0], [30, 30], [-30, 30], [-30, -30], [0, -30], [20, 10], [0, 0]] as const) {
      await page.mouse.move(c.x + dx, c.y + dy, { steps: 3 });
      // Paces the wander, so the widgets glide under a pointer that keeps moving, which is what this test measures.
      await page.waitForTimeout(60);
    }
    const changes: string[] = [];
    if (certain) {
      await expect.poll(async () => {
        changes.push(...(await seen()));
        return changes.length;
      }, { message: label }).toBeGreaterThanOrEqual(1);
    }
    // Sits out the board's pause (its own DWELL_MS), so a second, reversing preview would have had time to show: a
    // check that nothing more happens has no state to wait on.
    await page.waitForTimeout(DWELL_MS * 3);
    changes.push(...(await seen()));
    // A second change back to the start is the drag being put back (the window lost focus, or the board changed).
    const still = await page.locator("html").evaluate((h) => h.classList.contains("is-arranging"));
    expect(changes.length, `${label}: ${JSON.stringify(changes)}, still dragging: ${still}`).toBeLessThanOrEqual(1);
  };

  // The first cell of each pass is on another widget, so the preview there is certain: targetAt in grid.ts finds
  // that widget, and arranged swaps the two (small a over [1,0] is on m; medium m with its top-left on [0,0] is on a).
  // A small widget across a medium one, smalls, empty cells and a large one.
  await pickUp(page, g, [0, 0]);
  for (const [i, at] of ([[1, 0], [2, 0], [3, 0], [4, 0], [4, 1], [2, 1], [1, 1], [0, 2], [2, 2]] as [number, number][]).entries()) {
    await dwellIn(at, `small over ${at}`, i === 0);
  }
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  await expect(page.locator(".x-widget.is-lifted")).toHaveCount(0);
  await settled(page);
  expect(await positions(page)).toEqual({ a: "0,0", m: "1,0", b: "3,0", l: "0,1", c: "4,0" });

  // A medium widget across smalls, the large one and empty cells. Esc ended edit mode, so it starts again.
  await edit(page);
  await pickUp(page, g, [1, 0]);
  for (const [i, at] of ([[0, 0], [3, 0], [4, 0], [0, 1], [1, 2], [2, 1], [3, 2]] as [number, number][]).entries()) {
    await dwellIn(at, `medium over ${at}`, i === 0);
  }
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  await expect(page.locator(".x-widget.is-lifted")).toHaveCount(0);
  await settled(page);
  expect(await positions(page)).toEqual({ a: "0,0", m: "1,0", b: "3,0", l: "0,1", c: "4,0" });
  expect(savedOrder()).toEqual(["a", "m", "b", "l", "c"]);
  expect(errors).toEqual([]);
});

test("Esc puts a drag back and ends edit mode; dropping on the apps list and the window losing focus put a drag back and stay in it", async () => {
  for (const id of ["a", "b", "c"]) tile(id);
  tile("app", { name: "App", widget: false, page: true });
  saveBoard(["a", "b", "c"].map((id) => ({ id, size: "small" })));
  const { page, errors } = await launch();
  await edit(page);
  const g = await grid(page);
  const base = { a: "0,0", b: "1,0", c: "2,0" };
  const before = fs.readFileSync(path.join(userData, "board.json"), "utf8");

  // Each starts the same way: a held over c, the two shown swapped.
  const overC = async () => {
    await pickUp(page, g, [0, 0]);
    await hold(page, g, [2, 0]);
    await expect.poll(() => positions(page)).toEqual({ c: "0,0", b: "1,0", a: "2,0" });
  };
  const putBack = async (editing = true) => {
    await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
    await expect(page.locator(".x-widget.is-lifted")).toHaveCount(0);
    await expect.poll(() => positions(page)).toEqual(base);
    expect(fs.readFileSync(path.join(userData, "board.json"), "utf8")).toBe(before);
    if (editing) await expect(page.locator("html")).toHaveClass(/is-editing/);
    else await expect(page.locator("html")).not.toHaveClass(/is-editing/);
    await settled(page);
  };

  // Esc cancels the edit, the drag in hand with it.
  await overC();
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  expect(await positions(page)).toEqual(base);
  await page.mouse.up();
  await putBack(false);
  await edit(page);

  await overC();
  const apps = await page.locator(".x-applist").boundingBox();
  await page.mouse.move(apps!.x + apps!.width / 2, apps!.y + 20, { steps: 8 });
  // Off the grid the board answers "outside" by drawing the order at pick-up.
  await expect.poll(() => positions(page)).toEqual(base);
  await page.mouse.up();
  await putBack();

  // The window loses the focus. macOS moves the focus between windows only for the app in front, and the test
  // cannot take the front from whatever the person is using, so the page is sent the blur event Chromium sends it
  // then, while the pointer is still held.
  await overC();
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("blur")));
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  expect(await positions(page)).toEqual(base);
  await page.mouse.up();
  await putBack();
  expect(errors).toEqual([]);
});

test("a remove_widget that runs while that widget is being dragged ends the drag cleanly", async () => {
  for (const id of ["a", "b", "c"]) tile(id);
  saveBoard(["a", "b", "c"].map((id) => ({ id, size: "small" })));
  const { page, errors } = await launch();
  await edit(page);
  const g = await grid(page);

  await pickUp(page, g, [1, 0]);
  await hold(page, g, [2, 0]);
  await expect.poll(() => positions(page)).toEqual({ a: "0,0", c: "1,0", b: "2,0" });
  // The agent, or another command, removes the widget in hand.
  expect((await run(page, "remove_widget", { id: "b" })).ok).toBe(true);
  await expect(page.locator(".x-widget")).toHaveCount(2);
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  // c goes back to its own place: the preview was never saved.
  await expect.poll(() => positions(page)).toEqual({ a: "0,0", c: "2,0" });
  // The drop that follows does nothing.
  await hold(page, g, [0, 0]);
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  await expect(page.locator(".x-widget.is-lifted")).toHaveCount(0);
  await settled(page);
  expect(await positions(page)).toEqual({ a: "0,0", c: "2,0" });
  expect(savedOrder()).toEqual(["a", "c"]);

  // And the next drag works as ever.
  await drag(page, g, [2, 0], [0, 0]);
  await expect.poll(savedPlaces).toEqual({ a: "2,0", c: "0,0" });
  await expect.poll(() => positions(page)).toEqual({ c: "0,0", a: "2,0" });
  expect(errors).toEqual([]);
});

test("a microapp whose name and description hold <img src=x onerror=alert(1)> shows those characters in its card, in the add list and in the apps list, and adds no element", async () => {
  tile("markup", { name: MARKUP, description: MARKUP, page: true });
  tile("other", { name: "Other" });
  saveBoard([{ id: "markup", size: "small" }]);
  const { page, errors, dialogs } = await launch();

  // The card: the frame's title and its buttons' names.
  const card = page.locator('.x-widget[data-id="markup"]');
  await expect(card.locator("iframe")).toHaveAttribute("title", MARKUP);
  await edit(page);
  await expect(card.locator(".x-remove")).toHaveAttribute("aria-label", `Remove ${MARKUP}`);
  await expect(card.locator(".x-resize")).toHaveCount(0);

  // The apps list.
  const row = page.locator(".x-applist > .c-item");
  await expect(row.locator(".t")).toHaveText(MARKUP);
  await expect(row.locator(".d")).toHaveText(MARKUP);
  await expect(row).toHaveAttribute("title", `Open ${MARKUP}`);
  await expect(row.locator(".lead")).toHaveText("<");

  // The add list, once the widget is off Home.
  await card.locator(".x-remove").click();
  await expect(page.locator(".x-widget")).toHaveCount(0);
  await page.locator(".x-cell").first().click();
  await expect(page.locator(".x-addlist .t")).toHaveText([MARKUP, "Other"]);

  // A search for it, which the no-match line repeats, is text too.
  await page.locator(".x-apps .c-input").fill(`${MARKUP}x`);
  await expect(page.locator(".x-applist-none")).toHaveText(`No app matches "${MARKUP}x".`);

  await expect(page.locator("img")).toHaveCount(0);
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

test("the icon route serves only a .svg or .png file with an image type, and 404 for any other file a manifest names as its icon", async () => {
  const svg = fs.readFileSync(path.join(fixtures, "both/icon.svg"));
  // A 1 by 1 PNG.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  fs.writeFileSync(path.join(tile("svg-icon", { name: "Svg icon", widget: false, page: true, icon: "icon.svg" }), "icon.svg"), svg);
  tile("png-icon", { name: "Png icon", widget: false, page: true, icon: "art/icon.png" });
  fs.mkdirSync(path.join(microapps, "png-icon", "art"));
  fs.writeFileSync(path.join(microapps, "png-icon", "art", "icon.png"), png);
  fs.writeFileSync(path.join(tile("text-icon", { name: "Text icon", widget: false, page: true, icon: "icon.txt" }), "icon.txt"), "not an image");
  tile("page-icon", { name: "Page icon", widget: false, page: true, icon: "page.html" });
  fs.writeFileSync(path.join(tile("script-icon", { name: "Script icon", widget: false, page: true, icon: "icon.js" }), "icon.js"), "alert(1)");
  // A link named like an image to a file that is not one.
  const linked = tile("link-icon", { name: "Link icon", widget: false, page: true, icon: "icon.svg" });
  fs.symlinkSync("page.html", path.join(linked, "icon.svg"));
  tile("missing-icon", { name: "Missing icon", widget: false, page: true, icon: "gone.svg" });
  tile("no-icon", { name: "No icon", widget: false, page: true });
  const { page } = await launch();

  const icon = (id: string) => app!.evaluate(({ net }, i) => net.fetch(`lobby-app://board/_icons/${i}`)
    .then(async (r) => ({ status: r.status, type: r.status === 200 ? r.headers.get("content-type") : null, bytes: r.status === 200 ? (await r.arrayBuffer()).byteLength : 0 })), id);
  expect(await icon("svg-icon")).toEqual({ status: 200, type: "image/svg+xml", bytes: svg.length });
  expect(await icon("png-icon")).toEqual({ status: 200, type: "image/png", bytes: png.length });
  for (const id of ["text-icon", "page-icon", "script-icon", "link-icon", "missing-icon", "no-icon", "not-installed"]) {
    expect((await icon(id)).status, id).toBe(404);
  }

  // The apps list shows the two images, and the first letter of the name for the others.
  const lead = (name: string) => page.locator(".x-applist > .c-item").filter({ hasText: name }).locator(".lead");
  await expect.poll(() => lead("Svg icon").locator("img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  await expect.poll(() => lead("Png icon").locator("img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  for (const [name, letter] of [["Text icon", "T"], ["Page icon", "P"], ["Script icon", "S"], ["Link icon", "L"], ["Missing icon", "M"], ["No icon", "N"]]) {
    await expect(lead(name!), name).toHaveText(letter!);
    await expect(lead(name!).locator("img"), name).toHaveCount(0);
  }
});

test("the apps list shows only microapps with a page and filters as the person types; Esc in the search box clears it and does not leave edit mode", async () => {
  install("both");
  install("page-only");
  install("keeps-state");
  install("widget-only");
  saveBoard([]);
  const { page, errors } = await launch();
  const names = page.locator(".x-applist > .c-item .t");
  // In name order; Widget only has no page.
  await expect(names).toHaveText(["Both", "Keeps state", "Page only"]);

  const search = page.getByRole("searchbox", { name: "Search apps" });
  await search.pressSequentially("KEEPS");
  await expect(names).toHaveText(["Keeps state"]);
  // The description is searched too, as plain text.
  await search.fill("  no widget ");
  await expect(names).toHaveText(["Page only"]);
  await search.fill("(.*");
  await expect(names).toHaveCount(0);
  await expect(page.locator(".x-applist-none")).toHaveText('No app matches "(.*".');
  await search.fill("");
  await expect(names).toHaveText(["Both", "Keeps state", "Page only"]);

  await edit(page);
  await search.click();
  await search.pressSequentially("widget");
  await expect(names).toHaveText(["Both", "Page only"]);
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(names).toHaveText(["Both", "Keeps state", "Page only"]);
  await expect(page.locator("html")).toHaveClass(/is-editing/);
  await expect(page.locator(".edit")).toHaveText("Done");
  expect(errors).toEqual([]);
});

test("the bar has no Edit button; Edit widget layout starts edit mode, and Done takes Settings' place until it ends it", async () => {
  saveBoard([]);
  const { page, errors } = await launch();
  const done = page.locator(".edit");
  const gear = page.locator(".x-bar-end > .settings");
  await expect(done).toBeHidden();
  await expect(page.locator(".x-bar").getByRole("button")).toHaveText(["", ""]);   // Run a task and Settings, two icons
  const gearRight = await gear.evaluate((e) => Math.round(e.getBoundingClientRect().right));
  await editLayout();
  await expect(page.locator("html")).toHaveClass(/is-editing/);
  await expect(done).toBeVisible();
  await expect(done).toHaveText("Done");
  await expect(gear).toBeHidden();
  // In the gear's place, and small: 24 px tall, ending where the gear did, give or take its 4 px margin, once it has
  // eased in.
  const box = () => done.evaluate((e) => { const r = e.getBoundingClientRect(); return { right: Math.round(r.right), height: Math.round(r.height) }; });
  await expect.poll(async () => (await box()).height).toBe(24);
  expect(Math.abs((await box()).right - gearRight)).toBeLessThanOrEqual(4);
  // Neither reaches past the bar's 12 px end padding.
  expect(gearRight).toBeLessThanOrEqual(await page.evaluate(() => document.documentElement.clientWidth - 12));
  // They cross: the gear eases out as Done eases in, and the bar's end glides to Done's width.
  const swap = await page.locator(".x-bar-end").evaluate((e) => getComputedStyle(e).transitionProperty);
  expect(swap).toContain("width");
  await done.click();
  await expect(page.locator("html")).not.toHaveClass(/is-editing/);
  await expect(done).toBeHidden();
  await expect(gear).toBeVisible();
  expect(errors).toEqual([]);
});

test("Hide apps slides the list closed to the right with its Show button at the edge, Home ends centred in the window, and the choice is kept after a restart", async () => {
  const { page, errors } = await launch();
  const list = page.locator(".x-applist");
  const panelWidth = () => page.locator(".x-apps").evaluate((e) => Math.round(e.getBoundingClientRect().width));
  const showRight = () => page.locator(".x-collapse .ic").evaluate((e) => Math.round(document.documentElement.clientWidth - e.getBoundingClientRect().right));
  const centre = () => page.evaluate(() => {
    const r = document.querySelector(".x-home")!.getBoundingClientRect();
    return Math.round(r.left + r.width / 2 - document.documentElement.clientWidth / 2);
  });
  const top = () => page.locator(".x-board").evaluate((e) => Math.round(e.getBoundingClientRect().top));
  const boardTop = await top();
  await expect(list).toBeVisible();
  expect(await panelWidth()).toBe(332);
  await page.getByRole("button", { name: "Hide apps" }).click();
  await expect(list).toBeHidden();
  await expect(page.getByRole("button", { name: "Add apps" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Show apps" })).toBeFocused();
  await expect.poll(panelWidth).toBe(65);
  expect(await showRight()).toBe(24);
  await expect.poll(async () => Math.abs(await centre())).toBeLessThanOrEqual(1);
  expect(await top()).toBe(boardTop);

  const again = await restart();
  await expect(again.page.locator(".x-applist")).toBeHidden();
  await again.page.getByRole("button", { name: "Show apps" }).click();
  await expect(again.page.locator(".x-applist")).toBeVisible();
  await expect(again.page.getByRole("button", { name: "Hide apps" })).toBeFocused();
  expect(errors).toEqual([]);
});

test("Add apps offers a folder and a Git URL, which open Settings with that way's dialog, and Community apps, coming soon; its name stays while the menu is open", async () => {
  const { page, errors } = await launch();
  const add = page.getByRole("button", { name: "Add apps" });
  await add.click();
  const menu = page.getByRole("menu", { name: "Add apps" });
  await expect(menu.getByRole("menuitem")).toHaveText(["From a folder…", "From a Git URL…", "Community appsComing soon"]);
  await expect(menu.locator(".ic")).toHaveCount(0);
  await expect(menu.locator("hr")).toHaveCount(1);
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await expect(add.locator(".x-tip")).toHaveCSS("opacity", "1");
  // Community apps does nothing yet; it is disabled, so the click is forced past Playwright's wait for it to enable.
  await menu.getByRole("menuitem", { name: /Community apps/ }).click({ force: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Community apps/ })).toHaveAttribute("aria-disabled", "true");
  await menu.getByRole("menuitem", { name: "From a Git URL…" }).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(() => app!.evaluate(({ webContents }) =>
    webContents.getAllWebContents().find((w) => w.getURL().startsWith("lobby-app://settings/"))?.getURL())).toBe("lobby-app://settings/#add-git");
  expect(errors).toEqual([]);
});

test("an app opened from the list gets a tab beside Home, and the tab is still there after the board page reloads", async () => {
  install("keeps-state");
  install("page-only");
  // Installed after start, so that Lobby reloads the board page: its own reload, the only one it answers.
  const later = path.join(temp("lobby-e2e-import-"), "widget-only");
  fs.cpSync(path.join(fixtures, "widget-only"), later, { recursive: true });
  saveBoard([]);
  const { page, errors } = await launch({ LOBBY_E2E_INSTALL: "1" });
  const tab = page.locator(".x-apptab");
  const home = page.getByRole("tab", { name: "Home" });
  await expect(tab).toBeHidden();
  await expect(home).toHaveAttribute("aria-selected", "true");

  await page.locator(".x-applist > .c-item").filter({ hasText: "Keeps state" }).click();
  await expect(tab).toBeVisible();
  await expect(tab.locator(".t")).toHaveText("Keeps state");
  await expect(home).toHaveAttribute("aria-selected", "false");

  await page.evaluate(() => { (window as unknown as { beforeReload: boolean }).beforeReload = true; });
  await app!.evaluate((_e, dir) => (globalThis as unknown as { lobbyE2eInstalled: { install(d: string): Promise<void> } }).lobbyE2eInstalled.install(dir), later);
  // A new document: the marker the old one held is gone.
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { beforeReload?: boolean }).beforeReload).catch(() => "loading")).toBe("undefined");
  await expect(page.locator(".x-applist > *").first()).toBeAttached();
  await expect(tab).toBeVisible();
  await expect(tab.locator(".t")).toHaveText("Keeps state");
  await expect(home).toHaveAttribute("aria-selected", "false");

  // Home puts the board in front and keeps the tab; the tab brings the app back.
  await home.click();
  await expect(home).toHaveAttribute("aria-selected", "true");
  await expect(tab).toBeVisible();
  await expect(tab).toHaveAttribute("aria-selected", "false");
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(home).toHaveAttribute("aria-selected", "false");

  // A second app gets a tab of its own after the first, which stays open; closing it brings the first back.
  await home.click();
  await page.locator(".x-applist > .c-item").filter({ hasText: "Page only" }).click();
  await expect(page.locator(".x-apptab")).toHaveCount(2);
  await expect(page.locator(".x-apptab .t")).toHaveText(["Keeps state", "Page only"]);
  const second = page.locator(".x-apptab").nth(1);
  await expect(second).toHaveAttribute("aria-selected", "true");
  await second.locator(".x").click();
  await expect(page.locator(".x-apptab")).toHaveCount(1);
  await expect(tab).toHaveAttribute("aria-selected", "true");

  // Its close button closes it, and Home is the tab again.
  await tab.locator(".x").click();
  await expect(tab).toBeHidden();
  await expect(home).toHaveAttribute("aria-selected", "true");
  const open = ((await run(page, "list_microapps")).value as { id: string; open: string }[]).find((m) => m.id === "keeps-state")!.open;
  expect(open).not.toBe("inside");
  expect(errors).toEqual([]);
});

test("a microapp whose name holds <img src=x onerror=alert(1)> shows those characters in its tab, in Home's bar and in Settings' bar, and adds no element", async () => {
  tile("markup", { name: MARKUP, page: true });
  saveBoard([]);
  const { page, errors, dialogs } = await launch();
  const asText = async (bar: Page) => {
    const tab = bar.locator(".x-apptab");
    await expect(tab).toHaveCount(1);
    await expect(tab.locator(".t")).toHaveText(MARKUP);
    await expect(tab).toHaveAttribute("title", MARKUP);
    await expect(tab.locator(".x")).toHaveAttribute("aria-label", `Close ${MARKUP}`);
    await expect(tab.locator(".t > *")).toHaveCount(0);
  };

  // Home's bar.
  await page.locator(".x-applist > .c-item").filter({ hasText: MARKUP }).click();
  await asText(page);
  await expect(page.locator("img")).toHaveCount(0);

  // Settings' bar, drawn from the tabs open when it loads. Its dialogs are listened for from the moment its page is
  // found.
  await page.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
  let settings: Page | undefined;
  await expect.poll(() => {
    settings = app!.windows().find((p) => !p.isClosed() && p.url().startsWith("lobby-app://settings/"));
    return settings !== undefined;
  }).toBe(true);
  const settingsDialogs: string[] = [];
  settings!.on("dialog", (d) => {
    settingsDialogs.push(d.message());
    void d.dismiss();
  });
  await asText(settings!);
  await expect(settings!.locator(".c-tabs img")).toHaveCount(0);

  expect(settingsDialogs).toEqual([]);
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

test("Cmd-click on an app in the list opens its tab behind and Home stays in front", async () => {
  install("keeps-state");
  install("page-only");
  saveBoard([]);
  const { page, errors } = await launch();
  const home = page.locator(".c-tab.home");
  await page.locator(".x-applist > .c-item").filter({ hasText: "Keeps state" }).click({ modifiers: ["Meta"] });
  const tab = page.locator(".x-apptab");
  await expect(tab).toHaveCount(1);
  await expect(tab).toHaveAttribute("aria-selected", "false");
  await expect(home).toHaveAttribute("aria-selected", "true");
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});

test("a tab dragged past another changes places with it, and Esc puts a drag back", async () => {
  install("keeps-state");
  install("page-only");
  saveBoard([]);
  const { page, errors } = await launch();
  const home = page.locator(".c-tab.home");
  for (const name of ["Keeps state", "Page only"]) {
    await page.locator(".x-applist > .c-item").filter({ hasText: name }).click();
    await expect(page.locator(".x-apptab").filter({ hasText: name })).toBeVisible();
    await home.click();
  }
  const names = page.locator(".x-apptab .t");
  await expect(names).toHaveText(["Keeps state", "Page only"]);
  const drag = async (dx: number, cancel = false) => {
    const box = (await page.locator(".x-apptab").first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    for (let k = 1; k <= 10; k++) await page.mouse.move(box.x + box.width / 2 + (dx * k) / 10, box.y + box.height / 2);
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
  };

  await drag(140, true);
  await expect(names).toHaveText(["Keeps state", "Page only"]);
  await drag(140);
  await expect(names).toHaveText(["Page only", "Keeps state"]);
  const tabs = ((await run(page, "list_microapps")).value as { id: string; open: string }[]).filter((m) => m.open === "inside").length;
  expect(tabs).toBe(2);
  expect(errors).toEqual([]);
});

// The tabs at rest: a pair coming together or apart moves its tabs for up to 0.7 s, and a press measured mid-move lands
// beside the tab.
const still = (page: Page) => page.waitForFunction(() => document.getAnimations().length === 0);

test("a tab dragged down onto the right half of the page in front splits the window with it; a half dragged down leaves it, and closing a half ends it", async () => {
  install("keeps-state");
  install("page-only");
  saveBoard([]);
  const { page, errors } = await launch();
  for (const name of ["Keeps state", "Page only"]) {
    await page.locator(".x-applist > .c-item").filter({ hasText: name }).click({ modifiers: ["Meta"] });
  }
  await page.locator(".x-apptab").filter({ hasText: "Page only" }).click();
  const box = (await still(page).then(() => page.locator(".x-apptab").first().boundingBox()))!;
  const width = await page.evaluate(() => innerWidth);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let k = 1; k <= 12; k++) await page.mouse.move(box.x + (width * 0.75 - box.x) * k / 12, box.y + 300 * k / 12);
  await page.mouse.up();
  const pair = page.locator(".x-pair");
  await expect(pair.locator(".t")).toHaveText(["Page only", "Keeps state"]);
  await expect(pair).toHaveClass(/\bon\b/);
  await expect(page.locator(".x-divider")).toBeVisible();

  // A half dragged down onto the page leaves the split; split again for the close below.
  const half = (await still(page).then(() => pair.locator(".x-apptab").nth(1).boundingBox()))!;
  await page.mouse.move(half.x + half.width / 2, half.y + half.height / 2);
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(half.x + half.width / 2, half.y + (300 * k) / 10);
  await page.mouse.up();
  await expect(pair).toHaveCount(0);
  await expect(page.locator(".x-apptab .t")).toHaveText(["Page only", "Keeps state"]);
  const again = (await still(page).then(() => page.locator(".x-apptab").nth(1).boundingBox()))!;
  await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2);
  await page.mouse.down();
  for (let k = 1; k <= 12; k++) await page.mouse.move(again.x + (width * 0.75 - again.x) * k / 12, again.y + 300 * k / 12);
  await page.mouse.up();
  await expect(pair).toHaveCount(1);
  // The Separate button at the pair's right end separates them too; split again for the close below.
  await pair.locator(".x-unsplit").click();
  await expect(pair).toHaveCount(0);
  // The tab not in front splits with the one that is.
  const third = (await still(page).then(() => page.locator(".x-apptab:not(.on)").boundingBox()))!;
  await page.mouse.move(third.x + third.width / 2, third.y + third.height / 2);
  await page.mouse.down();
  for (let k = 1; k <= 12; k++) await page.mouse.move(third.x + (width * 0.75 - third.x) * k / 12, third.y + 300 * k / 12);
  await page.mouse.up();
  await expect(pair).toHaveCount(1);

  await pair.locator(".x-apptab").nth(1).locator(".x").click();
  await expect(pair).toHaveCount(0);
  await expect(page.locator(".x-apptab")).toHaveCount(1);
  await expect(page.locator(".x-divider")).toBeHidden();
  expect(errors).toEqual([]);
});

test("after a widget's process is killed, the other widget still updates and the board still answers", async () => {
  install("sessions-probe");
  install("sessions-probe", { id: "second-probe", name: "Second probe" });
  saveBoard([{ id: "sessions-probe", size: "medium" }, { id: "second-probe", size: "medium" }]);
  const { page } = await launch();
  for (const id of ["sessions-probe", "second-probe"]) {
    await expect(widgetFrame(page, id).getByText("granted: true;")).toBeVisible(FIRST_FEED);
  }

  const pids = await app!.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows()[0]!.webContents.mainFrame;
    const of = (site: string) => main.frames.find((f) => f.url.startsWith(`lobby-app://${site}/`))!.osProcessId;
    return { board: main.osProcessId, first: of("m-sessions-probe"), second: of("m-second-probe") };
  });
  expect(new Set(Object.values(pids)).size).toBe(3);
  process.kill(pids.first, "SIGKILL");
  await expect.poll(() => {
    try {
      process.kill(pids.first, 0);
      return true;
    } catch {
      return false;
    }
  }).toBe(false);

  // Playwright counts a page as crashed once any of its frames' processes dies, so from here the board and the
  // widgets are read and driven from the main process, in the frames themselves.
  const inFrame = (site: string, script: string) => app!.evaluate(({ BrowserWindow }, [where, js]) => {
    const main = BrowserWindow.getAllWindows()[0]!.webContents.mainFrame;
    // A frame whose process died throws when asked for its address.
    const at = (f: Electron.WebFrameMain) => { try { return f.url; } catch { return ""; } };
    const frame = where === "board" ? main : main.frames.find((f) => at(f).startsWith(`lobby-app://${where}/`));
    return frame ? frame.executeJavaScript(js) as Promise<unknown> : Promise.resolve(undefined);
  }, [site, script] as const);
  const text = (site: string) => inFrame(site, "document.body.innerText").then((t) => String(t ?? "")).catch(() => "");

  await postHook("00000000-0000-4000-8000-000000000001");
  await expect.poll(() => text("m-second-probe")).toContain("claude-code:00000000-0000-4000-8000-000000000001 waiting");

  // The board itself still answers: edit mode starts, and the dead widget can be taken off.
  await editLayout();
  await expect.poll(() => inFrame("board", `document.documentElement.classList.contains("is-editing")`)).toBe(true);
  await inFrame("board", `document.querySelector('[aria-label="Remove Sessions probe"]').click()`);
  await expect.poll(savedOrder).toEqual(["second-probe"]);
  await postHook("00000000-0000-4000-8000-000000000002");
  await expect.poll(() => text("m-second-probe")).toContain("claude-code:00000000-0000-4000-8000-000000000002 waiting");
});

test("every control is reachable and operable from the keyboard", async () => {
  tile("a", { name: "Alpha", sizes: ["small", "medium"] });
  tile("b", { name: "Beta" });
  tile("c", { name: "Gamma" });
  install("keeps-state");
  saveBoard([{ id: "a", size: "small" }, { id: "b", size: "small" }]);
  const { page, errors } = await launch();
  // Each widget's frame runs in a process of its own, and focus passes through a frame for a moment while it loads.
  // So wait until both frames have shown their pages: the order read below must not depend on how fast they load.
  for (const id of ["a", "b"]) await expect(widgetFrame(page, id).getByText(id, { exact: true })).toBeVisible();

  // What Tab reaches on the board page, starting from the Home tab, by name: its label, else its title, else its text.
  const tabOrder = async (count: number) => {
    await page.getByRole("tab", { name: "Home" }).focus();
    const names: string[] = [];
    for (let i = 0; i < count; i++) {
      await page.keyboard.press("Tab");
      // Focus inside a widget's frame, which runs in a process of its own, reads as the board's body; and focus
      // leaving one lands a moment later. So the stop is read once the focus is somewhere.
      const read = async () => {
        const name = await page.evaluate(() => {
          const e = document.activeElement as HTMLElement | null;
          if (!e || e === document.body) return "(page)";
          if (e instanceof HTMLIFrameElement) return "(frame)";
          return e.getAttribute("aria-label") || e.title || e.textContent!.trim();
        });
        if (name !== "(page)") return name;
        const inWidget = (await Promise.all(page.frames().filter((f) => f !== page.mainFrame())
          .map((f) => f.evaluate(() => document.hasFocus()).catch(() => false)))).includes(true);
        return inWidget ? "(frame)" : name;
      };
      let name = "(page)";
      await expect.poll(async () => (name = await read())).not.toBe("(page)");
      names.push(name);
    }
    // A widget's frame takes stops of its own once its page has loaded; what is inside it is the microapp's.
    return names.filter((n) => n !== "(frame)");
  };
  expect((await tabOrder(9)).slice(0, 7)).toEqual(["Run a task", "Settings", "Add apps", "Hide apps", "Search apps", "Open Keeps state", "Home"]);
  const edit = page.locator(".edit");
  await expect(edit).toBeHidden();
  await editLayout();
  await expect(page.locator("html")).toHaveClass(/is-editing/);
  await expect(edit).toHaveText("Done");
  await expect(page.locator(".x-bar-end > .settings")).toBeHidden();

  // Done in Settings' place: Settings is hidden while editing.
  expect((await tabOrder(10)).slice(0, 8)).toEqual(["Done", "Remove Alpha", "Move Alpha", "Resize Alpha", "Remove Beta", "Move Beta", "Add a widget here", "Add a widget here"]);

  // An empty cell opens the add list with the first widget it can add focused; Enter adds it.
  await page.locator(".x-cell").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".x-addlist")).toBeVisible();
  await expect(page.locator(".x-addlist .c-item:not(.is-added)").first()).toBeFocused();
  await expect(page.locator(".x-addlist .c-item:not(.is-added) .t")).toHaveText(["Gamma"]);
  await page.keyboard.press("Enter");
  await expect.poll(savedOrder).toEqual(["a", "b", "c"]);

  // The resize handle: the arrows step through the widget's sizes.
  await page.getByRole("button", { name: "Resize Alpha" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => savedBoard().find((w) => w.id === "a")?.size).toBe("medium");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => savedBoard().find((w) => w.id === "a")?.size).toBe("small");
  await page.getByRole("button", { name: "Remove Alpha" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(savedOrder).toEqual(["b", "c"]);
  // The corner badge.
  await page.getByRole("button", { name: "Remove Beta" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(savedOrder).toEqual(["c"]);
  // Esc cancels the whole edit: Gamma comes off, Alpha and Beta come back as they were.
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).not.toHaveClass(/is-editing/);
  await expect.poll(savedPlaces).toEqual({ a: "0,0", b: "1,0" });

  // The apps list: search, then open a row; its tab's close button closes it, Home keeps it open behind the board,
  // and its tab brings it back.
  await page.getByRole("searchbox", { name: "Search apps" }).focus();
  await page.keyboard.type("keeps");
  await page.keyboard.press("Tab");
  await expect(page.locator(".x-applist > .c-item").first()).toBeFocused();
  await page.keyboard.press("Enter");
  const tab = page.locator(".x-apptab");
  await expect(tab).toBeVisible();
  await tab.locator(".x").focus();
  await page.keyboard.press("Enter");
  await expect(tab).toBeHidden();
  await page.locator(".x-applist > .c-item").first().focus();
  await page.keyboard.press(" ");
  await expect(tab).toBeVisible();
  await page.getByRole("tab", { name: "Home" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Home" })).toHaveAttribute("aria-selected", "true");
  await expect(tab).toBeVisible();
  await tab.focus();
  await page.keyboard.press("Enter");
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await tab.locator(".x").focus();
  await page.keyboard.press("Enter");
  await expect(tab).toBeHidden();

  // Settings opens the settings view over the window.
  await page.getByRole("button", { name: "Settings" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.contentView.children
    .some((v) => (v as { webContents?: Electron.WebContents }).webContents?.getURL().startsWith("lobby-app://settings/")))).toBe(true);
  expect(errors).toEqual([]);
});

// What each microapp is using (Task 30): the board asks with usage(), which reads app.getAppMetrics() in the main
// process. Each read is counted there, by wrapping that call, as host.spec.ts's timer test does.
async function countReads(): Promise<{ calls: () => Promise<number>; reset: () => Promise<void> }> {
  await app!.evaluate(({ app: electronApp }) => {
    const read = electronApp.getAppMetrics.bind(electronApp);
    const counter = globalThis as unknown as { metricsCalls: number };
    counter.metricsCalls = 0;
    electronApp.getAppMetrics = () => {
      counter.metricsCalls += 1;
      return read();
    };
  });
  return {
    calls: () => app!.evaluate(() => (globalThis as unknown as { metricsCalls: number }).metricsCalls),
    reset: () => app!.evaluate(() => { (globalThis as unknown as { metricsCalls: number }).metricsCalls = 0; }),
  };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const USAGE_TEXT = /^\d+\.\d MB · \d+\.\d% CPU$/;
const appRow = (page: Page, id: string) => page.locator(`.x-applist > .c-item[data-id="${id}"]`);

test("the microapps view shows memory and processor use beside a microapp whose widget is on the board", async () => {
  install("both");
  install("page-only");
  saveBoard([{ id: "both", size: "medium" }]);
  const { page, errors } = await launch();
  const both = appRow(page, "both");
  await expect(both.locator(".x-usage")).toHaveText(USAGE_TEXT, { timeout: 15_000 });
  const text = await both.locator(".x-usage").textContent();
  expect(Number(/^(\d+\.\d) MB/.exec(text!)![1])).toBeGreaterThan(0);
  expect(Number.isFinite(Number(/ (\d+\.\d)% CPU$/.exec(text!)![1]))).toBe(true);
  await expect(appRow(page, "page-only")).toBeVisible();
  await expect(appRow(page, "page-only").locator(".x-usage")).toHaveCount(0);

  // A refresh changes the numbers in place: the row is the same node, still in the list.
  await both.evaluate((row) => { (window as unknown as { bothRow: Element }).bothRow = row; });
  const reads = await countReads();
  await expect.poll(reads.calls, { timeout: 7_000 }).toBeGreaterThanOrEqual(1);
  await pause(500);
  expect(await both.evaluate((row) => {
    const before = (window as unknown as { bothRow: Element }).bothRow;
    return before === row && before.isConnected;
  })).toBe(true);
  await expect(both.locator(".x-usage")).toHaveText(USAGE_TEXT);
  expect(errors).toEqual([]);
});

test("nothing asks for usage while the microapps view is closed", async () => {
  test.setTimeout(60_000);
  install("both");
  saveBoard([{ id: "both", size: "medium" }]);
  const { page } = await launch();
  await expect(appRow(page, "both").locator(".x-usage")).toHaveText(USAGE_TEXT, { timeout: 15_000 });
  // Hidden with Hide apps: a read already sent lands in the first second.
  await page.getByRole("button", { name: "Hide apps" }).click();
  await pause(1_000);
  const reads = await countReads();
  await pause(10_000);
  expect(await reads.calls()).toBe(0);

  // Shown again: it asks at once, then every 5 seconds.
  await page.getByRole("button", { name: "Show apps" }).click();
  await expect.poll(reads.calls, { timeout: 2_000 }).toBeGreaterThanOrEqual(1);
  await expect.poll(reads.calls, { timeout: 7_000 }).toBeGreaterThanOrEqual(2);

  // An app in front hides the list too.
  expect((await run(page, "open_microapp", { id: "both" })).ok).toBe(true);
  await expect(page.locator("body")).toHaveClass(/has-front/);
  await pause(1_000);
  await reads.reset();
  await pause(6_000);
  expect(await reads.calls()).toBe(0);
});

test("nothing asks for usage while the board page reports itself hidden, and it asks again at once when visible", async () => {
  test.setTimeout(60_000);
  install("both");
  saveBoard([{ id: "both", size: "medium" }]);
  const { page, errors } = await launch();
  await expect(appRow(page, "both").locator(".x-usage")).toHaveText(USAGE_TEXT, { timeout: 15_000 });
  const reads = await countReads();
  // What Chromium does when the window is hidden or minimised, done in the page itself: a window Playwright drives never
  // reports hidden (see the next test), so the state is set on the document and the event sent as Chromium sends it.
  const report = (state: "hidden" | "visible") => page.evaluate((s) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
  await report("hidden");
  await pause(1_000);
  await reads.reset();
  await pause(6_000);
  expect(await reads.calls()).toBe(0);
  await report("visible");
  await expect.poll(reads.calls, { timeout: 2_000 }).toBeGreaterThanOrEqual(1);
  expect(errors).toEqual([]);
});

// Runs a script with Electron alone, not through Playwright, and gives its exit code and standard output.
async function runAlone(args: string[], env: Record<string, string | undefined>): Promise<{ code: number | null; stdout: string }> {
  const child = spawn(require("electron") as unknown as string, args, { env, stdio: ["ignore", "pipe", "ignore"] });
  started = child;
  let stdout = "";
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return { code, stdout };
}

// Whether this Mac tells a page its window was hidden right now: a bare window of Electron's own is shown, hidden and
// asked. With the screen locked, a hidden window was seen still reporting visible, so no page can be told then.
const WINDOW_CONTROL = `
const { app, BrowserWindow } = require("electron");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.setPath("userData", process.env.CONTROL_USER_DATA);
app.whenReady().then(async () => {
  app.setActivationPolicy("accessory");
  const w = new BrowserWindow({ width: 320, height: 200, show: false });
  await w.loadURL("data:text/html,control");
  w.showInactive();
  await wait(1000);
  w.hide();
  await wait(1000);
  process.stdout.write("control " + (await w.webContents.executeJavaScript("document.visibilityState")) + "\\n");
  app.exit(0);
});
`;

// Playwright keeps every page it drives counted as visible (its focus emulation), so a window it drives never tells
// the board it was minimised or hidden. This test starts the built app with Electron alone: a script loaded ahead of
// Lobby's main process counts the reads, minimises and hides the window, and prints what it saw as one line.
const WINDOW_PROBE = `
const { app, BrowserWindow } = require("electron");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let calls = 0;
app.whenReady().then(async () => {
  const read = app.getAppMetrics.bind(app);
  app.getAppMetrics = () => { calls += 1; return read(); };
  let w;
  while (!(w = BrowserWindow.getAllWindows()[0]) || !w.isVisible()) await wait(100);
  // Kept above other windows, without taking focus, so no other window can cover it while it should be read.
  w.setAlwaysOnTop(true);
  const state = () => w.webContents.executeJavaScript("document.visibilityState");
  const until = async (ms) => { for (const end = Date.now() + ms; calls === 0 && Date.now() < end;) await wait(50); };
  const seen = {};
  await until(15000);
  seen.shown = calls;
  w.minimize();
  await wait(1000);
  calls = 0;
  await wait(6000);
  seen.minimised = { calls, state: await state() };
  w.restore();
  await until(4000);
  seen.restored = calls;
  w.hide();
  await wait(1000);
  calls = 0;
  await wait(6000);
  seen.hidden = { calls, state: await state() };
  w.showInactive();
  await until(4000);
  seen.shownAgain = calls;
  process.stdout.write("usage-probe " + JSON.stringify(seen) + "\\n");
  app.exit(0);
});
`;

// Opt-in (LOBBY_E2E_REAL_WINDOW=1): it needs macOS to report real windows hidden, which stops while the screen is
// locked and can change mid-run, so it fails the gate at random. The page-side test above runs on every gate.
test("nothing asks for usage while Lobby's window is minimised or hidden", async () => {
  test.skip(process.env.LOBBY_E2E_REAL_WINDOW !== "1", "opt-in: set LOBBY_E2E_REAL_WINDOW=1 with the screen unlocked");
  test.setTimeout(60_000);
  install("both");
  saveBoard([{ id: "both", size: "medium" }]);
  const control = path.join(temp("lobby-e2e-control-"), "control.cjs");
  fs.writeFileSync(control, WINDOW_CONTROL);
  const told = await runAlone([control], { ...process.env, CONTROL_USER_DATA: temp("lobby-e2e-control-profile-") });
  expect(told.code).toBe(0);
  test.skip(!told.stdout.includes("control hidden"),
    `this Mac does not tell a page its window is hidden now (a bare Electron window said "${told.stdout.trim()}"); the screen may be locked`);

  const probe = path.join(temp("lobby-e2e-probe-"), "probe.cjs");
  fs.writeFileSync(probe, WINDOW_PROBE);
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: temp("lobby-e2e-home-"), // a temp home folder, as launchLobby gives
    LOBBY_USER_DATA: userData,
    LOBBY_MICROAPPS_DIR: microapps,
    LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    LOBBY_E2E_QUIET: "1",
  };
  delete env.LOBBY_E2E_INSTALL;
  const { code, stdout } = await runAlone(["-r", probe, path.join(__dirname, "../..")], env);
  expect(code).toBe(0);
  const line = stdout.split("\n").find((l) => l.startsWith("usage-probe "));
  expect(line, stdout).toBeDefined();
  const seen = JSON.parse(line!.slice("usage-probe ".length)) as Record<string, unknown>;
  expect(seen.shown).toBeGreaterThanOrEqual(1);
  expect(seen.minimised).toEqual({ calls: 0, state: "hidden" });
  expect(seen.restored).toBeGreaterThanOrEqual(1);
  expect(seen.hidden).toEqual({ calls: 0, state: "hidden" });
  expect(seen.shownAgain).toBeGreaterThanOrEqual(1);
});

test("no usage number leads to a warning, a cap or a closed microapp", async () => {
  test.setTimeout(60_000);
  // A widget that holds a large array and keeps the processor busy, from a script on its own site.
  const dir = tile("heavy", { name: "Heavy", page: true, sizes: ["small"] });
  fs.writeFileSync(path.join(dir, "widget.html"),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>heavy</title></head><body><p>heavy</p><script src="widget.js"></script></body></html>`);
  fs.writeFileSync(path.join(dir, "widget.js"), [
    "const held = new Float64Array(8_000_000).fill(1);",
    "setInterval(() => { const end = Date.now() + 40; while (Date.now() < end) held[0] += 1; }, 50);",
    "",
  ].join("\n"));
  saveBoard([{ id: "heavy", size: "small" }]);
  const { page, errors, dialogs } = await launch();
  const heavy = appRow(page, "heavy");
  await expect(heavy.locator(".x-usage")).toHaveText(USAGE_TEXT, { timeout: 15_000 });
  const boardFile = path.join(userData, "board.json");
  const board = fs.readFileSync(boardFile, "utf8");
  const windows = app!.windows().length;

  const reads = await countReads();
  await expect.poll(reads.calls, { timeout: 12_000 }).toBeGreaterThanOrEqual(2);
  await pause(500);
  const handle = await page.locator('iframe[data-microapp="heavy"]').elementHandle();
  const frame = await handle!.contentFrame();
  expect(await frame!.evaluate(() => document.body.innerText.trim())).toBe("heavy");
  expect(fs.readFileSync(boardFile, "utf8")).toBe(board);
  expect(app!.windows().length).toBe(windows);
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
  expect(await heavy.evaluate((row) => [...row.children].map((c) => c.className))).toEqual(["lead x-appicon", "body", "x-usage"]);
  await expect(page.locator(".x-applist").locator("[role=alert], [role=status], [aria-live]")).toHaveCount(0);
});
