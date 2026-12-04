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

const saveBoard = (widgets: { id: string; size: string }[]) =>
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets }));

const savedBoard = (): { id: string; size: string }[] => {
  const file = path.join(userData, "board.json");
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { widgets: { id: string; size: string }[] }).widgets : [];
};
const savedOrder = () => savedBoard().map((w) => w.id);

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

async function edit(page: Page): Promise<void> {
  await page.locator(".edit").click();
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
  // Only microapps with a widget that is not on Home, each with its name and description.
  await expect(list.getByRole("menuitem")).toHaveText(["ExtraThe one to add.", "LaterThe later tile."]);

  await list.getByRole("menuitem", { name: /Extra/ }).click();
  await expect(list).toHaveCount(0);
  await expect.poll(() => positions(page)).toEqual({ s1: "0,0", s2: "1,0", s3: "2,0", s4: "3,0", extra: "4,0", wide: "0,1" });
  await expect.poll(savedBoard).toEqual([
    { id: "s1", size: "small" }, { id: "s2", size: "small" }, { id: "s3", size: "small" }, { id: "s4", size: "small" },
    { id: "extra", size: "small" }, { id: "wide", size: "medium" },
  ]);

  // The list now holds only what is left; a widget is added at its manifest's first size.
  const next = page.locator(".x-cell").first();
  await next.click();
  await expect(next.locator(".x-addlist").getByRole("menuitem")).toHaveText(["LaterThe later tile."]);
  await next.locator(".x-addlist").getByRole("menuitem").click();
  await expect.poll(() => savedBoard().find((w) => w.id === "later")?.size).toBe("large");

  // With every widget on Home, the list says so.
  await page.locator(".x-cell").first().click();
  await expect(page.locator(".x-addlist")).toContainText("Every widget is already on Home.");
  await expect(page.locator(".x-addlist").getByRole("menuitem")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a widget's menu has Size, Reload and Remove, and Size offers only the sizes its manifest lists", async () => {
  tile("two", { name: "Two sizes", sizes: ["large", "small"] });
  tile("one", { name: "One size", sizes: ["medium"] });
  saveBoard([{ id: "two", size: "small" }, { id: "one", size: "medium" }]);
  const { page, errors } = await launch();
  await edit(page);

  await page.getByRole("button", { name: "Two sizes menu" }).click();
  const menu = page.locator('.x-widget[data-id="two"] > .c-menu');
  await expect(menu).toBeVisible();
  // Smallest first, the one in use checked, and no Medium: the manifest does not list it.
  await expect(menu.locator(".c-sh")).toHaveText("Size");
  await expect(menu.getByRole("menuitemradio")).toHaveText(["Small, 1 cell", "Large, 4 cells"]);
  await expect(menu.getByRole("menuitemradio", { name: "Small, 1 cell" })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitemradio", { name: "Large, 4 cells" })).toHaveAttribute("aria-checked", "false");
  await expect(menu.getByRole("menuitem")).toHaveText(["Reload", "Remove"]);

  await menu.getByRole("menuitemradio", { name: "Large, 4 cells" }).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(savedBoard).toEqual([{ id: "two", size: "large" }, { id: "one", size: "medium" }]);
  await expect.poll(() => spans(page, "two")).toMatchObject({ column: "1 / span 2", row: "1 / span 2", width: 2 * CELL + GAP, height: 2 * CELL + GAP });

  // A widget with one size has no Size part.
  await page.getByRole("button", { name: "One size menu" }).click();
  const single = page.locator('.x-widget[data-id="one"] > .c-menu');
  await expect(single.locator(".c-sh")).toHaveCount(0);
  await expect(single.getByRole("menuitemradio")).toHaveCount(0);
  await expect(single.getByRole("menuitem")).toHaveText(["Reload", "Remove"]);
  // One menu open at a time, and a click elsewhere closes it.
  await expect(page.locator(".x-widget > .c-menu")).toHaveCount(1);
  await page.locator(".x-apps .c-sh").click();
  await expect(page.locator(".c-menu")).toHaveCount(0);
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
  await expect.poll(() => positions(page)).toEqual({ second: "0,0" });

  // The menu's Remove. Still editing, Home keeps its grid of empty cells.
  await page.getByRole("button", { name: "Second menu" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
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

test("dragging a widget onto another swaps them, onto an empty cell moves it, and the order is the same after a restart", async () => {
  for (const id of ["a", "b", "c"]) tile(id);
  saveBoard(["a", "b", "c"].map((id) => ({ id, size: "small" })));
  let { page, errors } = await launch();
  await edit(page);
  const g = await grid(page);

  // a onto c: the two swap.
  await drag(page, g, [0, 0], [2, 0]);
  await expect.poll(savedOrder).toEqual(["c", "b", "a"]);
  await expect.poll(() => positions(page)).toEqual({ c: "0,0", b: "1,0", a: "2,0" });

  // b onto the empty cell at the start of the second row: it moves to that cell's place in the order, the end.
  await drag(page, g, [1, 0], [0, 1]);
  await expect.poll(savedOrder).toEqual(["c", "a", "b"]);
  await expect.poll(() => positions(page)).toEqual({ c: "0,0", a: "1,0", b: "2,0" });

  // A press that moves less than 4 px is a click: nothing is lifted and nothing moves.
  const c = centre(g, 0, 0);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x + 2, c.y + 2);
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  expect(await positions(page)).toEqual({ c: "0,0", a: "1,0", b: "2,0" });
  expect(errors).toEqual([]);

  ({ page, errors } = await restart());
  await expect.poll(() => positions(page)).toEqual({ c: "0,0", a: "1,0", b: "2,0" });
  expect(savedOrder()).toEqual(["c", "a", "b"]);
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
    expect(changes.length, label).toBeLessThanOrEqual(1);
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

  // A medium widget across smalls, the large one and empty cells.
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

test("Esc, dropping on the apps list, and the window losing focus each put a drag back", async () => {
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
  const putBack = async () => {
    await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
    await expect(page.locator(".x-widget.is-lifted")).toHaveCount(0);
    await expect.poll(() => positions(page)).toEqual(base);
    expect(fs.readFileSync(path.join(userData, "board.json"), "utf8")).toBe(before);
    // Still editing: Esc ended the drag, not edit mode.
    await expect(page.locator("html")).toHaveClass(/is-editing/);
    await settled(page);
  };

  await overC();
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  expect(await positions(page)).toEqual(base);
  await page.mouse.up();
  await putBack();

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
  await expect.poll(() => positions(page)).toEqual({ a: "0,0", c: "1,0" });
  // The drop that follows does nothing.
  await hold(page, g, [0, 0]);
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/is-arranging/);
  await expect(page.locator(".x-widget.is-lifted")).toHaveCount(0);
  await settled(page);
  expect(await positions(page)).toEqual({ a: "0,0", c: "1,0" });
  expect(savedOrder()).toEqual(["a", "c"]);

  // And the next drag works as ever.
  await drag(page, g, [1, 0], [0, 0]);
  await expect.poll(savedOrder).toEqual(["c", "a"]);
  await expect.poll(() => positions(page)).toEqual({ c: "0,0", a: "1,0" });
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
  await expect(card.locator(".x-more")).toHaveAttribute("aria-label", `${MARKUP} menu`);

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
  await expect(page.locator(".x-addlist .d").first()).toHaveText(MARKUP);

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

  // Its close button closes it, and Home is the tab again.
  await tab.locator(".x").click();
  await expect(tab).toBeHidden();
  await expect(home).toHaveAttribute("aria-selected", "true");
  const open = ((await run(page, "list_microapps")).value as { id: string; open: string }[]).find((m) => m.id === "keeps-state")!.open;
  expect(open).not.toBe("inside");
  expect(errors).toEqual([]);
});

test("after a widget's process is killed, the other widget still updates, and Reload brings the first one back with its feed", async () => {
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

  // The board itself still answers, and the dead widget's menu still has Reload.
  expect(await inFrame("board", `(() => {
    document.querySelector(".edit").click();
    document.querySelector('[aria-label="Sessions probe menu"]').click();
    return [...document.querySelectorAll('.x-widget[data-id="sessions-probe"] > .c-menu [role="menuitem"]')].map((e) => e.textContent);
  })()`)).toEqual(["Reload", "Remove"]);
  await inFrame("board", `[...document.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent === "Reload").click()`);
  await expect.poll(() => text("m-sessions-probe"), FIRST_FEED).toContain("claude-code:00000000-0000-4000-8000-000000000001 waiting");
  const after = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.mainFrame.frames
    .find((f) => { try { return f.url.startsWith("lobby-app://m-sessions-probe/"); } catch { return false; } })!.osProcessId);
  expect(after).not.toBe(pids.first);
  // Both widgets now update.
  await postHook("00000000-0000-4000-8000-000000000002");
  for (const site of ["m-sessions-probe", "m-second-probe"]) {
    await expect.poll(() => text(site)).toContain("claude-code:00000000-0000-4000-8000-000000000002 waiting");
  }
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
  expect((await tabOrder(8)).slice(0, 5)).toEqual(["Edit", "Settings", "Search apps", "Open Keeps state", "Home"]);
  const edit = page.locator(".edit");
  await edit.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveClass(/is-editing/);
  await expect(edit).toHaveText("Done");

  expect((await tabOrder(9)).slice(0, 7)).toEqual(["Done", "Settings", "Remove Alpha", "Alpha menu", "Remove Beta", "Beta menu", "Add a widget here"]);

  // An empty cell opens the add list with its first item focused; Enter adds it.
  await page.locator(".x-cell").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".x-addlist")).toBeVisible();
  await expect(page.locator(".x-addlist .c-item").first()).toBeFocused();
  await expect(page.locator(".x-addlist .c-item .t")).toHaveText(["Gamma"]);
  await page.keyboard.press("Enter");
  await expect.poll(savedOrder).toEqual(["a", "b", "c"]);

  // The widget's menu: Space opens it on its first item, Tab walks it, Enter chooses.
  await page.getByRole("button", { name: "Alpha menu" }).focus();
  await page.keyboard.press(" ");
  const menu = page.locator('.x-widget[data-id="a"] > .c-menu');
  await expect(menu.getByRole("menuitemradio", { name: "Small, 1 cell" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu.getByRole("menuitemradio", { name: "Medium, 2 cells" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => savedBoard().find((w) => w.id === "a")?.size).toBe("medium");
  await page.getByRole("button", { name: "Alpha menu" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(menu.getByRole("menuitem", { name: "Reload" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu.getByRole("menuitem", { name: "Remove" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(savedOrder).toEqual(["b", "c"]);
  // Esc closes an open menu first, then leaves edit mode.
  await page.getByRole("button", { name: "Beta menu" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".c-menu")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".c-menu")).toHaveCount(0);
  await expect(page.locator("html")).toHaveClass(/is-editing/);
  // The corner badge.
  await page.getByRole("button", { name: "Remove Beta" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(savedOrder).toEqual(["c"]);
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).not.toHaveClass(/is-editing/);

  // The apps list: search, then open a row; its tab's close button and Home close it.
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
  await expect(tab).toBeHidden();

  // Settings opens the settings view over the window.
  await page.getByRole("button", { name: "Settings" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.contentView.children
    .some((v) => (v as { webContents?: Electron.WebContents }).webContents?.getURL().startsWith("lobby-app://settings/")))).toBe(true);
  expect(errors).toEqual([]);
});
