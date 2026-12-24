import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { DeskStatus } from "../../src/shared/library";
import { launchLobby } from "./launch-lobby";

// One mouse and keyboard for several computers (ADR 0095), through two real Lobbys that pair in Lobby's own dialogs. A
// stand-in takes the native program's place, so the test never holds the mouse of the person at the machine. The last
// test runs the real program, only on Linux and only where LOBBY_DESK_SCREENS names two X screens nobody uses, such as
// ":91 :92", a window manager on each, xdotool and xterm.
type Ready = Extract<DeskStatus, { state: "ready" }>;
const ASK_URL = "lobby-app://ask/";
const REAL = path.join(__dirname, "../../native/desk/build/lobby-desk");
const SCREENS = (process.env.LOBBY_DESK_SCREENS ?? "").split(" ").filter(Boolean);
const PORT = "24917";

let temps: string[] = [];
let apps: ElectronApplication[] = [];
const temp = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lobby-e2e-desk-")); temps.push(dir); return dir; };

test.afterEach(async () => {
  for (const app of apps) await app.close();
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  apps = [];
  temps = [];
});

interface Side { app: ElectronApplication; page: Page; log: string; userData: string }
async function start(on: boolean, display?: string): Promise<Side> {
  const userData = temp(), microapps = path.join(temp(), "microapps"), stand = temp();
  const dir = path.join(microapps, "desk-probe");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "lobby.json"), JSON.stringify({
    id: "desk-probe", name: "Desk probe", version: "1.0.0", description: "A page that shares the mouse when the test says so.", page: "page.html", permissions: ["desk"],
  }));
  fs.writeFileSync(path.join(dir, "page.html"), `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Desk probe</title>\n<script src="page.js" defer></script>\n</head>\n<body><button id="add">Add</button><button id="join">Join</button></body>\n</html>\n`);
  fs.writeFileSync(path.join(dir, "page.js"), `
window.told = [];
window.answers = [];
window.lobby.desk.onChange((s) => window.told.push(s));
document.getElementById("add").onclick = async () => window.answers.push(await window.lobby.desk.add());
document.getElementById("join").onclick = async () => window.answers.push(await window.lobby.desk.join());
`);
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [] }));
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "desk-probe": { desk: on } }));
  const log = path.join(stand, "log"), program = path.join(stand, "program");
  fs.writeFileSync(program, `#!/bin/sh\necho ready\nwhile read -r line; do [ "$line" = alive ] || echo "$line" >> "${log}"; done\n`, { mode: 0o755 });
  const app = await launchLobby({
    args: [path.join(__dirname, "../.."), `--user-data-dir=${userData}`],
    env: { ...process.env as Record<string, string>, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps, LOBBY_CLAUDE_SETTINGS: path.join(temp(), "settings.json"),
      LOBBY_DESK_PORT: PORT, LOBBY_DESK_PROGRAM: display ? REAL : program, ...(display ? { DISPLAY: display } : {}) },
  });
  apps.push(app);
  const board = await app.firstWindow();
  await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
  const opened = app.waitForEvent("window", { predicate: (w) => w.url().startsWith("lobby-app://m-desk-probe/"), timeout: 15_000 });
  await board.evaluate(() => (window as unknown as { lobbyBoard: { run(n: string, i: unknown): Promise<unknown> } }).lobbyBoard.run("open_microapp", { id: "desk-probe", where: "inside" }));
  return { app, page: await opened, log, userData };
}
type Lib = { lobby: { desk: { status(): Promise<DeskStatus>; add(): Promise<unknown>; place(id: string, at: { x: number; y: number }): Promise<unknown>; remove(id: string): Promise<unknown> } }; answers: unknown[]; told: DeskStatus[] };
const status = (s: Side) => s.page.evaluate(() => (window as unknown as Lib).lobby.desk.status()) as Promise<Ready>;
const answers = (s: Side) => s.page.evaluate(() => (window as unknown as Lib).answers);
const ask = async (s: Side, button: "#add" | "#join") => {
  const shown = s.app.waitForEvent("window", { predicate: (w) => w.url().startsWith(ASK_URL) });
  await s.page.locator(button).click();
  return shown;
};
async function pair(main: Side, other: Side): Promise<void> {
  const showing = await ask(main, "#add");
  const code = (await showing.locator("#a-code").textContent())!;
  expect(code).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/u);
  const asking = await ask(other, "#join");
  await asking.locator("#a-join-text").fill(code.toLowerCase());
  await asking.locator("#a-join-name").fill("127.0.0.1");
  const closed = showing.waitForEvent("close");
  await expect(asking.locator("#a-join-go")).toBeEnabled();
  await asking.locator("#a-join-go").click();
  await closed;                                                    // by itself, once the code was used
  await expect.poll(() => answers(main)).toEqual([{ ok: true }]);
  await expect.poll(() => answers(other)).toEqual([{ ok: true }]);
  await expect.poll(async () => (await status(main)).computers[0]?.able).toBe(true);
}

test("with the switch off, a page is told so and no dialog opens", async () => {
  const one = await start(false);
  expect(await status(one)).toEqual({ state: "off" });
  await one.page.locator("#add").click();
  await expect.poll(() => answers(one)).toEqual([{ ok: false, reason: "Sharing the mouse and keyboard is switched off for this microapp." }]);
});

test("two Lobbys pair with a code in Lobby's own dialogs, and the page arranges them", async () => {
  test.setTimeout(90_000);
  const main = await start(true), other = await start(true);

  // A wrong code says so and asks again, with what was typed still there.
  const first = await ask(other, "#join");
  await first.locator("#a-join-text").fill("nonsense");
  await expect(first.locator("#a-join-go")).toBeEnabled();
  const again = other.app.waitForEvent("window", { predicate: (w) => w.url().startsWith(ASK_URL) });
  await first.locator("#a-join-go").click();
  const second = await again;
  await expect(second.locator("#a-join-error")).toHaveText("The code is ten letters and numbers.");
  await expect(second.locator("#a-join-text")).toHaveValue("nonsense");
  await second.locator("#a-cancel").click();
  await expect.poll(() => answers(other)).toEqual([{ ok: false, reason: "The person closed Lobby's dialog." }]);
  await other.page.evaluate(() => { (window as unknown as Lib).answers = []; });

  await pair(main, other);
  expect((await status(other)).main).toMatchObject({ connected: true, moving: false });
  await expect.poll(() => fs.existsSync(main.log) && fs.readFileSync(main.log, "utf8")).toContain("open right\n");
  const [c] = (await status(main)).computers;
  expect(await main.page.evaluate((id) => (window as unknown as Lib).lobby.desk.place(id, { x: 0, y: -1 }), c.id)).toEqual({ ok: true });
  await expect.poll(() => fs.readFileSync(main.log, "utf8")).toContain("open up\n");
  await expect.poll(() => main.page.evaluate(() => ((window as unknown as Lib).told.at(-1) as Ready).computers[0].at)).toEqual({ x: 0, y: -1 });

  // The page never learns the key or the address, and the file that holds the key is the person's alone.
  const saved = fs.readFileSync(path.join(main.userData, "desk.json"), "utf8");
  const { key } = (JSON.parse(saved) as { computers: { key: string }[] }).computers[0];
  const told = JSON.stringify(await main.page.evaluate(() => (window as unknown as Lib).told));
  expect(told).not.toContain(key);
  expect(told).not.toContain("127.0.0.1");
  if (process.platform !== "win32") expect(fs.statSync(path.join(main.userData, "desk.json")).mode & 0o777).toBe(0o600);
});

test("the real program: the pointer crosses, types, copies and comes home", async () => {
  test.skip(process.platform !== "linux" || SCREENS.length !== 2 || !fs.existsSync(REAL), "needs LOBBY_DESK_SCREENS and build:desk");
  test.setTimeout(90_000);
  const [a, b] = SCREENS;
  const x = (display: string, ...args: string[]) => execFileSync("xdotool", args, { env: { ...process.env, DISPLAY: display }, encoding: "utf8" });
  const at = (display: string) => Number(/x:(\d+)/u.exec(x(display, "getmouselocation"))![1]);
  const copy = (s: Side, text: string) => s.app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);
  const copied = (s: Side) => s.app.evaluate(({ clipboard }) => clipboard.readText());
  const main = await start(true, a), other = await start(true, b);
  await pair(main, other);
  await copy(main, "from the main one ✓");
  x(b, "mousemove", "700", "300");
  x(a, "mousemove", "600", "400");
  const push = () => { x(a, "mousemove_relative", "2000", "0"); for (let i = 0; i < 4; i += 1) x(a, "mousemove_relative", "12", "0"); };
  push();
  await expect.poll(async () => (await status(main)).computers[0].active).toBe(true);
  await expect.poll(() => at(b)).toBeLessThan(100);           // it was at 700: it came in on the left
  await expect.poll(() => copied(other)).toBe("from the main one ✓");
  const held = at(a);
  for (let i = 0; i < 20; i += 1) x(a, "mousemove_relative", "10", "0");
  await expect.poll(() => at(b)).toBeGreaterThan(150);
  expect(at(a)).toBe(held);                                        // the main computer's own pointer stays put

  // Typed on one computer after a click there, read by a terminal on the other. (Lobby's own windows take no focus here.)
  const typed = path.join(temp(), "typed");
  const terminal = spawn("xterm", ["-geometry", "200x60+0+0", "-e", "sh", "-c", `read -r line; printf %s "$line" > "${typed}"`], { env: { ...process.env, DISPLAY: b } });
  await expect.poll(() => { try { return x(b, "search", "--onlyvisible", "--class", "xterm").trim(); } catch { return ""; } }).not.toBe("");
  x(a, "mousemove_relative", "10", "0");
  x(a, "click", "1");
  x(a, "type", "--delay", "40", "Hi there, 100%");
  x(a, "key", "Return");
  await expect.poll(() => (fs.existsSync(typed) ? fs.readFileSync(typed, "utf8") : "")).toBe("Hi there, 100%");
  terminal.kill();

  await copy(other, "from the other one");
  x(a, "keydown", "ctrl", "keydown", "alt", "key", "Escape", "keyup", "alt", "keyup", "ctrl");
  await expect.poll(async () => (await status(main)).computers[0].active).toBe(false);
  await expect.poll(() => copied(main)).toBe("from the other one");
  const before = at(b);
  x(a, "mousemove_relative", "--", "-50", "0");
  expect(at(b)).toBe(before);

  // The other computer goes away while it has the mouse: it comes straight back.
  push();
  await expect.poll(async () => (await status(main)).computers[0].active).toBe(true);
  await other.app.close();
  apps = apps.filter((o) => o !== other.app);
  await expect.poll(async () => (await status(main)).computers[0]).toMatchObject({ active: false, connected: false });
});
