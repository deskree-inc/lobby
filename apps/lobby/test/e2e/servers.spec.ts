import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby, loadedWithoutClick, withoutClick } from "./launch-lobby";

// Each launch gets temp folders of its own, and a temp home folder: Lobby lists servers only from folders inside the
// home folder, so the project the test starts a server in lives there, on Lobby's project list from the start. The
// servers probe is copied in beside the shipped fixtures. Nothing reads the person's own home folder. Lobby's dialog
// before a start is answered by the test stand-in (LOBBY_TEST_SERVER_ANSWER), which notes each ask in a file.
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
let asked: string;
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
  asked = path.join(temp("lobby-e2e-asked-"), "asked");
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

async function launch(answer: "start" | "dont-start" = "start"): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      HOME: home,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
      LOBBY_TEST_SERVER_ANSWER: answer,
      LOBBY_TEST_SERVER_ASKED: asked,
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

type Lobby = { lobby: { servers: { board(): Promise<unknown>; start(f: string, n: string): Promise<unknown>; stop(pid: number): Promise<unknown>; stopAll(): Promise<unknown> } } };

// A server of the person's own on the entry's port, in the project, started from a shell that leaves at once: not
// under Lobby, a tree of its own that the board lists. The test ends it itself, since it is in no started.json.
async function stranger(): Promise<number> {
  const pid = Number(execFileSync("/bin/sh", ["-c", `"$0" "$1" "$2" >/dev/null 2>&1 & echo $!`, process.execPath, fakeServer, String(port)],
    { cwd: project, encoding: "utf8" }).trim());
  await expect.poll(() => answers(port), LOADED).toBe(true);
  return pid;
}
const end = (pid: number) => { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } };

test("a shipped microapp does not hold servers at first sight, and board is refused", async () => {
  const frame = await frameOf(await launch());
  expect(await frame.evaluate(() => (window as unknown as Lobby).lobby.servers.board())).toBeNull();
  expect(JSON.parse(fs.readFileSync(path.join(userData, "grants.json"), "utf8"))["servers-probe"]).toEqual({ servers: false });
});


test("start without a click does nothing", async () => {
  grant(true);
  await launch();
  await loadedWithoutClick(app!, "servers-probe");
  const result = await withoutClick(app!, "servers-probe", `window.lobby.servers.start(${JSON.stringify(project)}, "web")`);
  expect(result).toBe(false);
  expect(await answers(port)).toBe(false);
  expect(fs.existsSync(asked)).toBe(false);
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
  expect(fs.readFileSync(asked, "utf8")).toBe("asked\n");
});

test("a second start of the unchanged entry asks nothing", async () => {
  grant(true);
  const page = await launch();
  const w = page.frameLocator('iframe[data-microapp="servers-probe"]');
  await frameOf(page);
  await w.getByRole("button", { name: "Start" }).click();
  await expect(w.locator(".out")).toHaveText('{"ok":true}', LOADED);
  await w.getByRole("button", { name: "Stop" }).click();
  await expect(w.locator(".out")).toHaveText("true", LOADED);
  await w.getByRole("button", { name: "Start" }).click();
  await expect(w.locator(".out")).toHaveText('{"ok":true}', LOADED);
  expect(await answers(port)).toBe(true);
  expect(fs.readFileSync(asked, "utf8")).toBe("asked\n");
});

test("Don't start starts nothing", async () => {
  grant(true);
  const page = await launch("dont-start");
  const w = page.frameLocator('iframe[data-microapp="servers-probe"]');
  await frameOf(page);
  await w.getByRole("button", { name: "Start" }).click();
  await expect(w.locator(".out")).toHaveText('{"ok":false,"reason":"declined"}', LOADED);
  expect(await answers(port)).toBe(false);
  expect(fs.readFileSync(asked, "utf8")).toBe("asked\n");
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
  expect(fs.existsSync(asked)).toBe(false);
});

test("stop and stopAll without a click stop nothing", async () => {
  grant(true);
  const pid = await stranger();
  try {
    await launch();
    await loadedWithoutClick(app!, "servers-probe");
    // (it is listed, so only the missing click keeps a stop from it)
    const board = JSON.stringify(await withoutClick(app!, "servers-probe", "window.lobby.servers.board()"));
    expect(board).toContain(`"pid":${pid}`);
    expect(await withoutClick(app!, "servers-probe", `window.lobby.servers.stop(${pid})`)).toBe(false);
    expect(await withoutClick(app!, "servers-probe", "window.lobby.servers.stopAll()")).toBe(false);
    expect(await answers(port)).toBe(true);
  } finally {
    end(pid);
  }
});

test("a stranger's working folder outside every project and repository never reaches a microapp's board", async () => {
  grant(true);
  // (a folder of the temp home, in no repository and on no project)
  const elsewhere = path.join(home, "elsewhere");
  fs.mkdirSync(elsewhere);
  const other = await freePort();
  const pid = Number(execFileSync("/bin/sh", ["-c", `"$0" "$1" "$2" >/dev/null 2>&1 & echo $!`, process.execPath, fakeServer, String(other)],
    { cwd: elsewhere, encoding: "utf8" }).trim());
  try {
    await expect.poll(() => answers(other), LOADED).toBe(true);
    await launch();
    await loadedWithoutClick(app!, "servers-probe");
    type Place = { name: string; folder?: string; servers: { running: { pid: number } | null }[]; loose: { pid: number }[] };
    const board = await withoutClick(app!, "servers-probe", "window.lobby.servers.board()") as { projects: { name: string; places: Place[] }[] };
    const json = JSON.stringify(board);
    expect(json).toContain(`"pid":${pid}`);
    const holds = (pl: Place) => pl.loose.some((r) => r.pid === pid) || pl.servers.some((s) => s.running?.pid === pid);
    const project = board.projects.find((p) => p.places.some(holds));
    expect(project?.name).toBe("elsewhere");
    const place = project?.places.find(holds);
    expect(place?.name).toBe("elsewhere");
    expect(place).not.toHaveProperty("folder");
    expect(json).not.toContain(elsewhere);
  } finally {
    end(pid);
  }
});

test("stop and stopAll with the servers switch off stop nothing, even right after a click", async () => {
  grant(false);
  const pid = await stranger();
  try {
    const page = await launch();
    const frame = await frameOf(page);
    // A real click in the frame first, so the refusal is the main process's, not the preload's.
    await page.frameLocator('iframe[data-microapp="servers-probe"]').locator("body").click({ position: { x: 4, y: 4 } });
    expect(await frame.evaluate((p) => (window as unknown as Lobby).lobby.servers.stop(p), pid)).toBe(false);
    expect(await frame.evaluate(() => (window as unknown as Lobby).lobby.servers.stopAll())).toBe(false);
    expect(await answers(port)).toBe(true);
  } finally {
    end(pid);
  }
});
