import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { policyFor } from "../../src/main/host/scheme";
import { launchLobby } from "./launch-lobby";

// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, and a Claude Code
// settings path that does not exist. Nothing here reads or writes a real one. Every open, move and close is a
// command run from the board page, as the person's board and the agent run them.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const KEEPS = "lobby-app://m-keeps-state/page.html";
const FIRST_FEED = { timeout: 15_000 }; // the first state() can spend up to 5 s looking up the claude program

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
    env: {
      ...process.env,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    },
  });
  const board = await app.firstWindow();
  await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
  return board;
}

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;
const run = (board: Page, name: string, input?: unknown) =>
  board.evaluate(([n, i]) => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run(n as string, i), [name, input] as const);

const openOf = async (board: Page, id: string) =>
  ((await run(board, "list_microapps")).value as { id: string; open: string }[]).find((m) => m.id === id)!.open;

// The Playwright page of a microapp's full page, found by the address it loaded.
async function pageOf(url: string, not?: Page): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(() => {
    found = app!.windows().find((p) => p !== not && !p.isClosed() && p.url() === url);
    return found !== undefined;
  }).toBe(true);
  await found!.waitForLoadState("load");
  return found!;
}

// Read in the main process: Lobby's own window is the one whose page is the board.
const windowCount = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

const lobbyChildren = () => app!.evaluate(({ BrowserWindow }) => {
  const lobby = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"));
  return lobby ? lobby.contentView.children.length : -1;
});

// The contents id and process id of the open page at an address.
const contentsOf = (url: string) => app!.evaluate(({ webContents }, u) => {
  const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().startsWith(u));
  return c ? { id: c.id, pid: c.getOSProcessId() } : undefined;
}, url);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const read = (page: Page) => page.evaluate(() => (window as unknown as { lobby: { sessions: { read(): Promise<unknown> } } }).lobby.sessions.read());

const state = (page: Page) => page.evaluate(() => ({
  text: (document.querySelector(".field") as HTMLInputElement).value,
  count: document.querySelector(".count")!.textContent,
}));

async function typeAndRaise(page: Page): Promise<void> {
  await page.fill(".field", "kept text");
  await page.click(".raise");
  await page.click(".raise");
  expect(await state(page)).toEqual({ text: "kept text", count: "2" });
}

// Every value onSurface delivers, recorded in the board page.
const watchSurface = (board: Page) => board.evaluate(() => {
  const w = window as unknown as { surfaces: unknown[]; lobbyBoard: { onSurface(cb: (v: unknown) => void): () => void } };
  w.surfaces = [];
  w.lobbyBoard.onSurface((v) => w.surfaces.push(v));
});
const surfacesSeen = (board: Page) => board.evaluate(() => (window as unknown as { surfaces: unknown[] }).surfaces);
// The strip an open page sits below is the board's bar, whose height the window reports from where macOS put the
// traffic lights.
const barHeight = (board: Page) => board.evaluate(() =>
  (window as unknown as { lobbyBoard: { chrome(): Promise<{ barHeight: number }> } }).lobbyBoard.chrome()).then((c) => c.barHeight);

test("open_microapp opens the page inside Lobby below the board's bar, and list_microapps says open inside", async () => {
  const board = await launch();
  const SURFACE_HEADER_HEIGHT = await barHeight(board);
  expect(await run(board, "open_microapp", { id: "keeps-state" })).toEqual({ ok: true, value: { id: "keeps-state", where: "inside" } });
  const page = await pageOf(KEEPS);
  const { id } = (await contentsOf(KEEPS))!;
  const placed = () => app!.evaluate(({ BrowserWindow }, contentsId) => {
    const lobby = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!;
    const views = lobby.contentView.children.filter((v) => (v as { webContents?: { id: number } }).webContents?.id === contentsId);
    const [width, height] = lobby.getContentSize();
    return { views: views.length, bounds: views[0]?.getBounds(), width, height };
  }, id);
  const first = await placed();
  expect(first.views).toBe(1);
  expect(first.bounds).toEqual({ x: 0, y: SURFACE_HEADER_HEIGHT, width: first.width, height: first.height! - SURFACE_HEADER_HEIGHT });

  await app!.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!.setContentSize(1300, 720);
  });
  await expect.poll(async () => (await placed()).bounds).toEqual({ x: 0, y: SURFACE_HEADER_HEIGHT, width: 1300, height: 720 - SURFACE_HEADER_HEIGHT });

  expect(await openOf(board, "keeps-state")).toBe("inside");
  expect(await windowCount()).toBe(1);
  expect(await page.evaluate(() => location.href)).toBe(KEEPS);
});

test("close_microapp destroys it: its process is gone, and the board is as it was", async () => {
  const board = await launch();
  const children = await lobbyChildren();
  const layout = await run(board, "read_board");
  await run(board, "open_microapp", { id: "keeps-state" });
  await pageOf(KEEPS);
  const { pid } = (await contentsOf(KEEPS))!;
  expect(alive(pid)).toBe(true);

  expect(await run(board, "close_microapp", { id: "keeps-state" })).toEqual({ ok: true, value: { id: "keeps-state" } });
  await expect.poll(() => alive(pid)).toBe(false);
  expect(await lobbyChildren()).toBe(children);
  expect(await run(board, "read_board")).toEqual(layout);
  expect(await openOf(board, "keeps-state")).toBe("no");
});

test("opening a second microapp inside keeps the first open behind it, each with its own tab", async () => {
  const board = await launch();
  await watchSurface(board);
  const last = async () => (await surfacesSeen(board)).at(-1);
  const children = await lobbyChildren();
  await run(board, "open_microapp", { id: "keeps-state" });
  await pageOf(KEEPS);
  const { pid } = (await contentsOf(KEEPS))!;

  expect(await run(board, "open_microapp", { id: "page-only" })).toMatchObject({ ok: true });
  await expect.poll(last).toEqual({ tabs: [{ id: "keeps-state", name: "Keeps state" }, { id: "page-only", name: "Page only" }], front: "page-only", outside: [] });
  expect(alive(pid)).toBe(true);
  expect(await openOf(board, "keeps-state")).toBe("inside");
  expect(await openOf(board, "page-only")).toBe("inside");
  expect(await lobbyChildren()).toBe(children + 2);
});

test("open_microapp with where outside, on a page that is inside, moves it out with its typed text and its counter kept, and where inside moves it back with both kept", async () => {
  const board = await launch();
  await run(board, "open_microapp", { id: "keeps-state" });
  const page = await pageOf(KEEPS);
  const { id } = (await contentsOf(KEEPS))!;
  await typeAndRaise(page);

  expect(await run(board, "open_microapp", { id: "keeps-state", where: "outside" })).toEqual({ ok: true, value: { id: "keeps-state", where: "outside" } });
  expect(await windowCount()).toBe(2);
  const outside = await app!.evaluate(({ BrowserWindow }) => {
    const other = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith("lobby-app://board/"))!;
    return other.contentView.children.map((v) => (v as { webContents?: { id: number } }).webContents?.id);
  });
  expect(outside).toEqual([id]);
  expect(await state(page)).toEqual({ text: "kept text", count: "2" });
  expect(await openOf(board, "keeps-state")).toBe("outside");

  expect(await run(board, "open_microapp", { id: "keeps-state", where: "inside" })).toEqual({ ok: true, value: { id: "keeps-state", where: "inside" } });
  await expect.poll(windowCount).toBe(1);
  expect((await contentsOf(KEEPS))!.id).toBe(id);
  expect(await state(page)).toEqual({ text: "kept text", count: "2" });
  expect(await openOf(board, "keeps-state")).toBe("inside");
});

test("showHome hides the page inside and keeps it open, and open_microapp inside shows it again with its typed text and counter kept", async () => {
  const board = await launch();
  await watchSurface(board);
  const last = async () => (await surfacesSeen(board)).at(-1);
  await run(board, "open_microapp", { id: "keeps-state" });
  const page = await pageOf(KEEPS);
  const { id, pid } = (await contentsOf(KEEPS))!;
  await typeAndRaise(page);
  const visible = () => app!.evaluate(({ BrowserWindow }, wc) => {
    const lobby = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!;
    const view = lobby.contentView.children.find((v) => (v as { webContents?: { id: number } }).webContents?.id === wc);
    return view === undefined ? "gone" : view.getVisible();
  }, id);

  await board.evaluate(() => (window as unknown as { lobbyBoard: { showHome(): void } }).lobbyBoard.showHome());
  await expect.poll(last).toEqual({ tabs: [{ id: "keeps-state", name: "Keeps state" }], front: null, outside: [] });
  expect(await visible()).toBe(false);
  expect(alive(pid)).toBe(true);
  expect(await openOf(board, "keeps-state")).toBe("inside");

  expect(await run(board, "open_microapp", { id: "keeps-state", where: "inside" })).toEqual({ ok: true, value: { id: "keeps-state", where: "inside" } });
  await expect.poll(last).toEqual({ tabs: [{ id: "keeps-state", name: "Keeps state" }], front: "keeps-state", outside: [] });
  expect(await visible()).toBe(true);
  expect((await contentsOf(KEEPS))!.id).toBe(id);
  expect(await state(page)).toEqual({ text: "kept text", count: "2" });
});

test("closing the outside window closes the microapp, and list_microapps says open no", async () => {
  const board = await launch();
  await run(board, "open_microapp", { id: "keeps-state", where: "outside" });
  await pageOf(KEEPS);
  const { pid } = (await contentsOf(KEEPS))!;
  expect(await windowCount()).toBe(2);

  // The window's own close button.
  await app!.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith("lobby-app://board/"))!.close();
  });
  await expect.poll(() => openOf(board, "keeps-state")).toBe("no");
  await expect.poll(() => alive(pid)).toBe(false);
  await expect.poll(windowCount).toBe(1);
});

test("open_microapp with where outside opens it outside without it ever being inside", async () => {
  const board = await launch();
  await watchSurface(board);
  const children = await lobbyChildren();

  expect(await run(board, "open_microapp", { id: "keeps-state", where: "outside" })).toEqual({ ok: true, value: { id: "keeps-state", where: "outside" } });
  await pageOf(KEEPS);
  expect(await windowCount()).toBe(2);
  expect(await lobbyChildren()).toBe(children);
  expect(await openOf(board, "keeps-state")).toBe("outside");
  // The board hears only that it is outside: no value ever shows it inside.
  await expect.poll(async () => (await surfacesSeen(board)).at(-1)).toEqual({ tabs: [], front: null, outside: ["keeps-state"] });
  for (const v of await surfacesSeen(board)) expect(v).toMatchObject({ tabs: [], front: null });
});

test("nothing opens outside unless outside was asked for", async () => {
  const board = await launch();
  await app!.evaluate(({ app: electronApp }) => {
    const g = globalThis as unknown as { created: number };
    g.created = 0;
    electronApp.on("browser-window-created", () => { g.created++; });
  });
  const created = () => app!.evaluate(() => (globalThis as unknown as { created: number }).created);
  const steady = async () => {
    expect(await windowCount()).toBe(1);
    expect(await created()).toBe(0);
  };

  expect(await run(board, "open_microapp", { id: "keeps-state" })).toMatchObject({ ok: true });
  const page = await pageOf(KEEPS);
  await steady();
  expect(await run(board, "open_microapp", { id: "keeps-state", where: "inside" })).toMatchObject({ ok: true });
  await steady();
  expect(await run(board, "open_microapp", { id: "page-only" })).toMatchObject({ ok: true });
  await steady();
  // Still open behind page-only's tab (each app keeps its tab), so the same page comes to the front.
  expect(await run(board, "open_microapp", { id: "keeps-state", where: "inside" })).toMatchObject({ ok: true });
  const again = page;
  expect(again.isClosed()).toBe(false);
  await steady();
  expect(await run(board, "bring_forward")).toEqual({ ok: true, value: null });
  await steady();
  expect(await again.evaluate(() => window.open("lobby-app://m-keeps-state/page.html"))).toBeNull();
  await steady();
  expect(await openOf(board, "keeps-state")).toBe("inside");
});

test("a full page has an opaque origin and no storage, cannot leave its site in three attempts, and its sessions read is refused without the permission", async () => {
  const board = await launch();
  await run(board, "open_microapp", { id: "keeps-state" });
  const page = await pageOf(KEEPS);
  await page.fill(".field", "still here");
  expect(await page.evaluate(() => origin)).toBe("null");
  expect(await page.evaluate(() => {
    try {
      return typeof localStorage.getItem("x");
    } catch (e) {
      return (e as Error).name;
    }
  })).toBe("SecurityError");

  // Each navigation the main process stops is counted, so a test waits on the stop, not on a time.
  await app!.evaluate(({ webContents }) => {
    const c = webContents.getAllWebContents().find((w) => w.getURL().startsWith("lobby-app://m-keeps-state/"))!;
    const g = globalThis as unknown as { stopped: number };
    g.stopped = 0;
    c.on("will-frame-navigate", (event) => { if (event.defaultPrevented) g.stopped++; });
  });
  const stopped = () => app!.evaluate(() => (globalThis as unknown as { stopped: number }).stopped);

  // The same target three times: a guard that read the address a blocked frame reports would let one through.
  for (let i = 1; i <= 3; i++) {
    await page.evaluate(() => { location.href = "lobby-app://m-sessions-probe/widget.html"; });
    await expect.poll(stopped).toBe(i);
  }
  await page.evaluate(() => { location.href = "http://outside.invalid/"; });
  await expect.poll(stopped).toBe(4);
  expect(await page.evaluate(() => window.open("lobby-app://m-page-only/page.html"))).toBeNull();

  expect(await page.evaluate(() => location.href)).toBe(KEEPS);
  expect(await page.evaluate(() => (document.querySelector(".field") as HTMLInputElement).value)).toBe("still here");
  expect(await windowCount()).toBe(1);
  expect(await read(page)).toEqual({ granted: false, records: [], harnesses: [] });
  // The page shares the default session, whose handlers refuse every web permission.
  expect(await app!.evaluate(({ session, webContents }) =>
    webContents.getAllWebContents().find((w) => w.getURL().startsWith("lobby-app://m-keeps-state/"))!.session === session.defaultSession)).toBe(true);
  expect(await page.evaluate(() => navigator.mediaDevices?.getUserMedia({ audio: true }).then(() => "granted", (e: Error) => e.name) ?? "no media devices"))
    .not.toBe("granted");

  // A navigation within its own site is allowed, and the new document is not recorded.
  await page.evaluate(() => { location.href = "lobby-app://m-keeps-state/page.html"; });
  await expect.poll(() => page.evaluate(() => (document.querySelector(".field") as HTMLInputElement | null)?.value).catch(() => "loading")).toBe("");
  expect(await stopped()).toBe(4);
  expect(await page.evaluate(() => (window as unknown as { lobby: { sessions: { read(): Promise<unknown> } } })
    .lobby.sessions.read().then(() => "answered", () => "refused"))).toBe("refused");
});

test("every response a full page loads carries sandbox allow-scripts, the stylesheet and the script too", async () => {
  const board = await launch();
  await run(board, "open_microapp", { id: "keeps-state" });
  const page = await pageOf(KEEPS);
  const expected = policyFor("m-keeps-state") + "; sandbox allow-scripts";
  for (const file of ["page.html", "style.css", "page.js", "_lobby/tokens.css", "missing.txt"]) {
    const url = `lobby-app://m-keeps-state/${file}`;
    const got = await app!.evaluate(({ net }, u) => net.fetch(u).then((r) => ({ status: r.status, csp: r.headers.get("content-security-policy") })), url);
    expect(got, file).toEqual({ status: file === "missing.txt" ? 404 : 200, csp: expected });
  }
  // Lobby's own sites are not microapps' and carry no sandbox: the board's and the settings view's pages, their
  // design files, their 404s and their 405s.
  for (const url of ["lobby-app://board/", "lobby-app://board/_lobby/tokens.css", "lobby-app://board/missing.txt",
    "lobby-app://settings/", "lobby-app://settings/_lobby/tokens.css", "lobby-app://settings/missing.txt"]) {
    for (const method of ["GET", "POST"]) {
      const csp = await app!.evaluate(({ net }, [u, m]) => net.fetch(u!, { method: m }).then((r) => r.headers.get("content-security-policy")), [url, method]);
      expect(csp, `${method} ${url}`).toBeTruthy();
      expect(csp, `${method} ${url}`).not.toContain("sandbox");
    }
  }
  // The stylesheet applied and the script ran.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--keeps").trim())).toBe("applied");
  await page.click(".raise");
  expect(await state(page)).toEqual({ text: "", count: "1" });
});

test("onSurface tells the board which microapps are open inside and which is in front, and no tabs when none is", async () => {
  const board = await launch();
  // The board's first load finished: a load that ends after the first open tells the board that open a second time.
  await expect.poll(() => board.evaluate(() => document.readyState)).toBe("complete");
  await watchSurface(board);
  const last = async () => (await surfacesSeen(board)).at(-1);
  const one = { tabs: [{ id: "keeps-state", name: "Keeps state" }], front: "keeps-state", outside: [] };
  const none = { tabs: [], front: null, outside: [] };
  const out = { tabs: [], front: null, outside: ["keeps-state"] };

  await run(board, "open_microapp", { id: "keeps-state" });
  await expect.poll(last).toEqual(one);
  await run(board, "close_microapp", { id: "keeps-state" });
  await expect.poll(last).toEqual(none);

  await run(board, "open_microapp", { id: "keeps-state" });
  await expect.poll(last).toEqual(one);
  await run(board, "open_microapp", { id: "keeps-state", where: "outside" });
  await expect.poll(last).toEqual(out);
  // The board is also told once when its page finishes loading, which may land after the watch began.
  const seen = await surfacesSeen(board);
  expect(seen[0] !== undefined && JSON.stringify(seen[0]) === JSON.stringify(none) && seen.length === 5 ? seen.slice(1) : seen).toEqual([one, none, one, out]);
});

test("onSurface lists a microapp open outside, and drops it when it comes back or closes", async () => {
  const board = await launch();
  await expect.poll(() => board.evaluate(() => document.readyState)).toBe("complete");
  await watchSurface(board);
  const last = async () => (await surfacesSeen(board)).at(-1);
  const keepsInside = [{ id: "keeps-state", name: "Keeps state" }];

  await run(board, "open_microapp", { id: "keeps-state", where: "outside" });
  await expect.poll(last).toEqual({ tabs: [], front: null, outside: ["keeps-state"] });
  // In the order they moved out.
  await run(board, "open_microapp", { id: "page-only", where: "outside" });
  await expect.poll(last).toEqual({ tabs: [], front: null, outside: ["keeps-state", "page-only"] });
  await run(board, "open_microapp", { id: "keeps-state", where: "inside" });
  await expect.poll(last).toEqual({ tabs: keepsInside, front: "keeps-state", outside: ["page-only"] });
  // Nothing inside changes here, and the board is still told.
  await run(board, "close_microapp", { id: "page-only" });
  await expect.poll(last).toEqual({ tabs: keepsInside, front: "keeps-state", outside: [] });

  await run(board, "open_microapp", { id: "keeps-state", where: "outside" });
  await expect.poll(last).toEqual({ tabs: [], front: null, outside: ["keeps-state"] });
  // The outside window's own close button.
  await app!.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((w) => w.getTitle() === "Keeps state")!.close();
  });
  await expect.poll(last).toEqual({ tabs: [], front: null, outside: [] });
});

test("Bring back into Lobby in the apps list moves an outside microapp inside with its state kept", async () => {
  const board = await launch();
  const row = (id: string) => board.locator(`.x-applist > .c-item[data-id="${id}"]`);
  const bringBack = board.getByRole("button", { name: "Bring back into Lobby: Keeps state", exact: true });
  await run(board, "open_microapp", { id: "keeps-state" });
  const page = await pageOf(KEEPS);
  const { id } = (await contentsOf(KEEPS))!;
  await typeAndRaise(page);

  await run(board, "open_microapp", { id: "keeps-state", where: "outside" });
  await expect(bringBack).toBeVisible();
  await expect(bringBack).toHaveText("Bring back into Lobby");
  await expect(row("keeps-state").locator(".x-bringback")).toHaveCount(1);
  await expect(row("page-only").locator(".x-bringback")).toHaveCount(0);
  // On a line of its own under the name, inside the row, and the name keeps its width.
  const rowBox = (await row("keeps-state").boundingBox())!;
  const body = (await row("keeps-state").locator(".body").boundingBox())!;
  const control = (await bringBack.boundingBox())!;
  expect(body.width).toBeGreaterThan(0);
  expect(control.y).toBeGreaterThanOrEqual(body.y + body.height);
  expect(control.x).toBeCloseTo(body.x, 0);
  expect(control.x + control.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  expect(control.y + control.height).toBeLessThanOrEqual(rowBox.y + rowBox.height);

  // The keyboard.
  await bringBack.focus();
  await expect(bringBack).toBeFocused();
  await bringBack.press("Enter");
  await expect.poll(windowCount).toBe(1);
  expect(await openOf(board, "keeps-state")).toBe("inside");
  expect((await contentsOf(KEEPS))!.id).toBe(id);
  expect(await state(page)).toEqual({ text: "kept text", count: "2" });
  await expect(bringBack).toHaveCount(0);

  // Opened straight outside, and its window closed: the tabs stay empty throughout.
  await run(board, "close_microapp", { id: "keeps-state" });
  await run(board, "open_microapp", { id: "keeps-state", where: "outside" });
  await expect(bringBack).toBeVisible();
  await app!.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((w) => w.getTitle() === "Keeps state")!.close();
  });
  await expect(bringBack).toHaveCount(0);
  // The mouse.
  await run(board, "open_microapp", { id: "keeps-state", where: "outside" });
  await bringBack.click();
  await expect.poll(windowCount).toBe(1);
  expect(await openOf(board, "keeps-state")).toBe("inside");
});

test("the outside window's title is the microapp's name, and a name that holds markup shows as those characters", async () => {
  const name = "<img src=x onerror=alert(1)>";
  const manifest = path.join(microapps, "keeps-state", "lobby.json");
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), name }));
  const board = await launch();
  await run(board, "open_microapp", { id: "keeps-state", where: "outside" });
  await pageOf(KEEPS);
  const title = () => app!.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith("lobby-app://board/"))!.getTitle());
  expect(await title()).toBe(name);
  // The page's own <title> never replaces it.
  expect(await title()).not.toBe("Keeps state");
});

test("a library call from a page that was closed and opened again is answered, and one from the old document is not", async () => {
  const board = await launch();
  await run(board, "open_microapp", { id: "keeps-state" });
  const old = await pageOf(KEEPS);
  expect(await read(old)).toEqual({ granted: false, records: [], harnesses: [] });
  const { id: oldId } = (await contentsOf(KEEPS))!;

  await run(board, "close_microapp", { id: "keeps-state" });
  await run(board, "open_microapp", { id: "keeps-state" });
  const fresh = await pageOf(KEEPS, old);
  expect(await read(fresh)).toEqual({ granted: false, records: [], harnesses: [] });

  expect(await app!.evaluate(({ webContents }, id) => {
    const c = webContents.fromId(id);
    return c === undefined || c.isDestroyed();
  }, oldId)).toBe(true);
  await expect(read(old)).rejects.toThrow();
});

test("closing Lobby's window closes every open page, inside and outside, and a new window opens microapps again", async () => {
  const board = await launch();
  await run(board, "open_microapp", { id: "page-only", where: "outside" });
  await run(board, "open_microapp", { id: "keeps-state" });
  await pageOf(KEEPS);
  await pageOf("lobby-app://m-page-only/page.html");
  const pids = [(await contentsOf(KEEPS))!.pid, (await contentsOf("lobby-app://m-page-only/"))!.pid];
  expect(await windowCount()).toBe(2);

  await app!.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!.close();
  });
  await expect.poll(windowCount).toBe(0);
  for (const pid of pids) await expect.poll(() => alive(pid)).toBe(false);

  const next = app!.waitForEvent("window");
  await app!.evaluate(({ app: electronApp }) => { electronApp.emit("activate"); });
  const again = await next;
  await expect.poll(() => again.url()).toBe("lobby-app://board/");
  await expect.poll(() => again.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
  expect(await run(again, "open_microapp", { id: "keeps-state" })).toEqual({ ok: true, value: { id: "keeps-state", where: "inside" } });
  await expect.poll(() => openOf(again, "keeps-state")).toBe("inside");
  expect(await windowCount()).toBe(1);
});

// What a closing page saves as it goes is kept: its calls are still its microapp's (ADR 0093).
const sayGoodbye = (page: Page, word: string) => page.evaluate((w) => {
  const lobby = (window as unknown as { lobby: { state: { set(key: string, value: string): Promise<void> } } }).lobby;
  addEventListener("beforeunload", () => undefined);
  addEventListener("pagehide", () => { void lobby.state.set("goodbye", w); });
}, word);
const goodbye = async (board: Page) => {
  await run(board, "open_microapp", { id: "keeps-state" });
  return (await pageOf(KEEPS)).evaluate(() =>
    (window as unknown as { lobby: { state: { get(key: string): Promise<unknown> } } }).lobby.state.get("goodbye"));
};

test("a page's goodbye reaches Lobby when its tab closes", async () => {
  const board = await launch();
  await run(board, "open_microapp", { id: "keeps-state" });
  const page = await pageOf(KEEPS);
  await sayGoodbye(page, "tab");
  await run(board, "close_microapp", { id: "keeps-state" });
  await expect.poll(() => page.isClosed()).toBe(true);
  expect(await goodbye(board)).toBe("tab");
});

test("a page's goodbye reaches Lobby when Lobby's window closes", async () => {
  test.skip(process.platform !== "darwin", "only on macOS does Lobby keep running with no window");
  const board = await launch();
  await run(board, "open_microapp", { id: "keeps-state" });
  const page = await pageOf(KEEPS);
  await sayGoodbye(page, "window");
  await app!.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!.close();
  });
  await expect.poll(() => page.isClosed()).toBe(true);
  const next = app!.waitForEvent("window");
  await app!.evaluate(({ app: electronApp }) => { electronApp.emit("activate"); });
  const again = await next;
  await expect.poll(() => again.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
  expect(await goodbye(again)).toBe("window");
});

// The views in Lobby's window, lowest first, each named by the address of its contents.
const stack = () => app!.evaluate(({ BrowserWindow }) => {
  const lobby = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!;
  const [width, height] = lobby.getContentSize();
  return {
    views: lobby.contentView.children.map((v) => {
      const c = (v as { webContents?: { id: number; getURL(): string } }).webContents;
      return { url: c?.getURL() ?? "", id: c?.id ?? -1, bounds: v.getBounds() };
    }),
    width: width!, height: height!,
  };
});

const SETTINGS = "lobby-app://settings/";
const openSettings = (board: Page) => board.evaluate(() => (window as unknown as { lobbyBoard: { openSettings(): void } }).lobbyBoard.openSettings());
const closeSettings = async () => (await pageOf(SETTINGS)).evaluate(() => (window as unknown as { lobbySettings: { close(): void } }).lobbySettings.close());

// The settings view is the topmost view and covers the whole window; the page is below it.
// Settings on top, over the given page and any other page open inside.
async function settingsAbove(page: string): Promise<void> {
  await expect.poll(async () => {
    const urls = (await stack()).views.map((v) => v.url);
    return urls.at(-1)?.startsWith(SETTINGS) === true && urls.some((u) => u.startsWith(page));
  }).toBe(true);
  const { views, width, height } = await stack();
  expect(views.at(-1)!.bounds).toEqual({ x: 0, y: 0, width, height });
}

test("opening settings while a page is inside puts settings above it, and closing settings leaves the page as it was", async () => {
  const board = await launch();
  await run(board, "open_microapp", { id: "keeps-state" });
  const page = await pageOf(KEEPS);
  await typeAndRaise(page);
  const before = (await stack()).views;
  expect(before.map((v) => v.url)).toEqual([KEEPS]);

  await openSettings(board);
  await settingsAbove(KEEPS);

  await closeSettings();
  await expect.poll(async () => (await stack()).views).toEqual(before);
  expect(await openOf(board, "keeps-state")).toBe("inside");
  expect(await state(page)).toEqual({ text: "kept text", count: "2" });
});

test("opening or moving a page inside while settings is open keeps settings above it, and closing settings leaves the page as it was", async () => {
  const board = await launch();
  await openSettings(board);
  await pageOf(SETTINGS);

  // Opened inside after settings.
  expect(await run(board, "open_microapp", { id: "keeps-state" })).toMatchObject({ ok: true });
  await pageOf(KEEPS);
  await settingsAbove(KEEPS);

  // Moved inside from its own window after settings: it joins the page already inside, both still below settings.
  const ONLY = "lobby-app://m-page-only/page.html";
  expect(await run(board, "open_microapp", { id: "page-only", where: "outside" })).toMatchObject({ ok: true });
  const only = await pageOf(ONLY);
  await only.evaluate(() => { document.body.dataset.kept = "yes"; });
  expect(await run(board, "open_microapp", { id: "page-only", where: "inside" })).toMatchObject({ ok: true });
  await settingsAbove(ONLY);
  const { views, width, height } = await stack();
  const SURFACE_HEADER_HEIGHT = await barHeight(board);
  expect(views[0]!.bounds).toEqual({ x: 0, y: SURFACE_HEADER_HEIGHT, width, height: height - SURFACE_HEADER_HEIGHT });

  await closeSettings();
  await expect.poll(async () => (await stack()).views).toEqual(views.slice(0, -1));
  expect(await openOf(board, "page-only")).toBe("inside");
  expect(await openOf(board, "keeps-state")).toBe("inside");
  expect(await only.evaluate(() => document.body.dataset.kept)).toBe("yes");
});

// The sessions feed: the ingest address the app wrote, and a hook posted to it.
async function ingestUrl(): Promise<string> {
  const conf = path.join(userData, "ingest-claude-code.conf");
  await expect.poll(() => (fs.existsSync(conf) ? fs.readFileSync(conf, "utf8") : ""), FIRST_FEED).toMatch(/^url = "http/);
  return /"(.*)"/.exec(fs.readFileSync(conf, "utf8"))![1]!;
}

async function postHook(sessionId: string): Promise<void> {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/claude-code/hooks/PermissionRequest.json"), "utf8"));
  const response = await fetch(await ingestUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...fixture, session_id: sessionId }),
  });
  expect(response.status).toBe(200);
}

test("a sessions change reaches a full page as a push, inside and after it moves outside, and not once its sessions permission is switched off", async () => {
  test.setTimeout(60_000);
  const BOTH = "lobby-app://m-both/page.html";
  const [a, b, c] = ["00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2", "00000000-0000-4000-8000-0000000000a3"];
  const board = await launch();
  expect(await run(board, "open_microapp", { id: "both" })).toEqual({ ok: true, value: { id: "both", where: "inside" } });
  const page = await pageOf(BOTH);
  const { id } = (await contentsOf(BOTH))!;
  await page.evaluate(() => { document.body.dataset.kept = "yes"; });
  // The page never reads the feed: each line it shows came by push.
  const feed = page.locator(".feed li");
  const kept = () => page.evaluate(() => document.body.dataset.kept);
  const pushes = () => page.evaluate(() => Number(document.body.dataset.pushes ?? 0));

  // Inside.
  await postHook(a);
  await expect(feed.filter({ hasText: `claude-code:${a} waiting` })).toHaveCount(1, FIRST_FEED);
  expect(await kept()).toBe("yes");

  // Outside, the same document.
  expect(await run(board, "open_microapp", { id: "both", where: "outside" })).toEqual({ ok: true, value: { id: "both", where: "outside" } });
  expect(await windowCount()).toBe(2);
  expect((await contentsOf(BOTH))!.id).toBe(id);
  await postHook(b);
  await expect(feed.filter({ hasText: `claude-code:${b} waiting` })).toHaveCount(1);
  expect(await kept()).toBe("yes");

  // Its sessions permission switched off in the settings view: the next push holds no record.
  await openSettings(board);
  const settings = await pageOf(SETTINGS);
  await expect.poll(() => settings.evaluate(() => typeof (window as unknown as { lobbySettings?: unknown }).lobbySettings)).toBe("object");
  await settings.evaluate(() => (window as unknown as { lobbySettings: { setPermission(id: string, key: string, on: boolean): Promise<void> } })
    .lobbySettings.setPermission("both", "sessions", false));
  await expect(feed).toHaveText(["granted: false"]);

  // A change after that is pushed, and the push holds none of it.
  const n = await pushes();
  await postHook(c);
  await expect.poll(pushes).toBeGreaterThan(n);
  await expect(feed).toHaveText(["granted: false"]);
  await expect(feed.filter({ hasText: c })).toHaveCount(0);
  expect(await kept()).toBe("yes");
  expect(JSON.parse(fs.readFileSync(path.join(userData, "grants.json"), "utf8")).both).toEqual({ sessions: false });
});
