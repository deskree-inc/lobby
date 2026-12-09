import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Each launch gets temp folders of its own, and a temp home folder: Lobby lists servers only from folders inside the
// home folder, so the project the test starts a server in lives there, on Lobby's project list from the start. The
// servers probe is copied in beside the shipped fixtures. Nothing reads the person's own home folder.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const probe = path.join(__dirname, "../fixtures/servers-probe");
const fakeServer = path.join(__dirname, "../fake-server.mjs");
const LOADED = { timeout: 15_000 };

let temps: string[] = [];
let userData: string;
let microapps: string;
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
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.cpSync(fixtures, microapps, { recursive: true });
  fs.cpSync(probe, path.join(microapps, "servers-probe"), { recursive: true });
  home = temp("lobby-e2e-home-");
  project = path.join(home, "orbit");
  port = await freePort();
  fs.mkdirSync(path.join(project, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(project, ".claude", "launch.json"), JSON.stringify({
    configurations: [{ name: "web", runtimeExecutable: process.execPath, runtimeArgs: [fakeServer, String(port)], port }],
  }));
  fs.writeFileSync(path.join(userData, "projects.json"), JSON.stringify({ folders: [project] }));
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "servers-probe", size: "small" }] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // A server the test started outlives Lobby by design; the test ends it.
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
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "servers-probe": { servers: on } }));

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      HOME: home,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    },
  });
  return app.firstWindow();
}

async function frameOf(page: Page): Promise<Frame> {
  await expect(page.frameLocator('iframe[data-microapp="servers-probe"]').locator("body[data-done=yes]")).toBeAttached(LOADED);
  const frame = await (await page.locator('iframe[data-microapp="servers-probe"]').elementHandle())?.contentFrame();
  if (!frame) throw new Error("no frame for servers-probe");
  return frame;
}

type Lobby = { lobby: { servers: { board(): Promise<unknown>; start(f: string, n: string): Promise<unknown> } } };

test("a shipped microapp does not hold servers at first sight, and board is refused", async () => {
  const frame = await frameOf(await launch());
  expect(await frame.evaluate(() => (window as unknown as Lobby).lobby.servers.board())).toBeNull();
  expect(JSON.parse(fs.readFileSync(path.join(userData, "grants.json"), "utf8"))["servers-probe"]).toEqual({ servers: false });
});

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

test("start without a click does nothing", async () => {
  grant(true);
  await launch();
  await loadedWithoutClick("servers-probe");
  const result = await withoutClick("servers-probe", `window.lobby.servers.start(${JSON.stringify(project)}, "web")`);
  expect(result).toBe(false);
  expect(await answers(port)).toBe(false);
});

test("start after a click starts the fake server, and stop ends it", async () => {
  grant(true);
  const page = await launch();
  const w = page.frameLocator('iframe[data-microapp="servers-probe"]');
  await frameOf(page);
  await w.getByRole("button", { name: "Start" }).click();
  await expect(w.locator(".out")).toHaveText('{"ok":true}', LOADED);
  expect(await answers(port)).toBe(true);
  await w.getByRole("button", { name: "Stop" }).click();
  await expect(w.locator(".out")).toHaveText("true", LOADED);
  expect(await answers(port)).toBe(false);
});

test("a folder not on the project list is refused", async () => {
  grant(true);
  const elsewhere = path.join(home, "elsewhere");
  fs.cpSync(path.join(project, ".claude"), path.join(elsewhere, ".claude"), { recursive: true });
  const page = await launch();
  const frame = await frameOf(page);
  // A real click in the frame first, so the refusal is the main process's, not the preload's.
  await page.frameLocator('iframe[data-microapp="servers-probe"]').locator("body").click({ position: { x: 4, y: 4 } });
  const result = await frame.evaluate((folder) => (window as unknown as Lobby).lobby.servers.start(folder, "web"), elsewhere);
  expect(result).toEqual({ ok: false, reason: "not-found" });
  expect(await answers(port)).toBe(false);
});
