import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Footprint as it ships, from the repository's microapps folder. Each launch gets temp folders and a temp home folder
// holding one Claude Code session that ran in one project, a folder with 2 MB of dependencies.
const shipped = path.join(__dirname, "../../../../microapps");
const PAGE = "lobby-app://m-footprint/page.html";
const ASK_URL = "lobby-app://ask/";
const LOADED = { timeout: 15_000 };

let temps: string[] = [];
let userData: string;
let home: string;
let project: string;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  home = temp("lobby-e2e-home-");
  project = path.join(home, "orbit");
  fs.mkdirSync(path.join(project, "node_modules", "left-pad"), { recursive: true });
  fs.writeFileSync(path.join(project, "node_modules", "left-pad", "index.js"), Buffer.alloc(2 * 1024 * 1024, 1));
  fs.writeFileSync(path.join(project, "index.js"), "console.log(1);\n");
  const sessions = path.join(home, ".claude", "projects", "orbit");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, "made-up-session.jsonl"), `${JSON.stringify({ type: "user", cwd: project })}\n`);
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "footprint", size: "small" }] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

const held = () => {
  const file = path.join(userData, "grants.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).footprint ?? {} : {};
};

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      // Only PATH's absolute folders. pnpm puts ./node_modules/.bin first, and Lobby does not offer Always while PATH
      // holds a folder named from wherever the command runs (run-command.ts), so the Run dialog below would not.
      PATH: (process.env.PATH ?? "").split(":").filter((dir) => path.isAbsolute(dir)).join(":"),
      HOME: home,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: shipped,
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    },
  });
  return app.firstWindow();
}

const widget = (board: Page) => board.frameLocator('iframe[data-microapp="footprint"]');

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean }>;
async function openPage(board: Page): Promise<Page> {
  await expect(board.locator('iframe[data-microapp="footprint"]')).toBeAttached(LOADED);
  expect(await board.evaluate(() =>
    (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run("open_microapp", { id: "footprint" }))).toMatchObject({ ok: true });
  let found: Page | undefined;
  await expect.poll(() => (found = app!.windows().find((p) => !p.isClosed() && p.url().startsWith(PAGE))) !== undefined, LOADED).toBe(true);
  await found!.waitForLoadState("load");
  return found!;
}

async function askWindow(): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(() => (found = app!.windows().find((w) => !w.isClosed() && w.url().startsWith(ASK_URL))) !== undefined, LOADED).toBe(true);
  await expect(found!.locator("#a-title")).not.toBeEmpty(LOADED);
  return found!;
}

// (sessions is held at first sight, as for every shipped microapp; commands never is)
test("Footprint is listed as shipped, its widget says it needs permission, and commands is off", async () => {
  const board = await launch();
  await expect(widget(board).getByText("Needs permission to measure")).toBeVisible(LOADED);
  expect(held().sessions).toBe(true);
  expect(held().commands).not.toBe(true);
});

test("its page opens on the empty state", async () => {
  const page = await openPage(await launch());
  await expect(page.getByText("Footprint shows how much disk space your projects and their caches use.")).toBeVisible(LOADED);
  await expect(page.getByText("Requires: Permission to see your agent sessions and run programs")).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow" })).toBeVisible();
});

test("Allow asks for sessions and commands in Lobby's dialog, and once allowed it measures through the Run dialog", async () => {
  test.setTimeout(90_000);
  const page = await openPage(await launch());
  await page.getByRole("button", { name: "Allow" }).click();
  const ask = await askWindow();
  await expect(ask.locator("#a-title")).toContainText("Footprint wants to");
  await ask.getByRole("button", { name: "Allow", exact: true }).click();
  await expect.poll(() => [held().sessions, held().commands], LOADED).toEqual([true, true]);

  // No other click: the Run dialog comes up on its own, with Lobby's sentence, then Footprint's purpose after "It says:".
  // Always is offered, so the command is there too, folded under "Show command": the program and each argument, no folder.
  await expect(page.getByText("Measuring your projects")).toBeVisible(LOADED);
  const run = await askWindow();
  await expect(run.locator("#a-title")).toHaveText("Footprint wants to run a command.");
  await expect(run.locator("#a-says")).toHaveText("It says: to measure disk space used by your projects.");
  await expect(run.getByRole("button", { name: "Always run" })).toBeVisible();
  const toggle = run.getByRole("button", { name: "Show command" });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(run.locator("#a-command")).toBeHidden();
  await toggle.click();
  await expect(run.locator("#a-command")).toBeVisible();
  await expect(run.locator("#a-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(run.locator("#a-lines dt")).toHaveText(["Program", "Argument", "Argument"]);
  const values = await run.locator("#a-lines dd").allTextContents();
  expect(values).toContain('"/bin/sh"');
  expect(values).toContain('"-c"');
  await expect(run.getByRole("button", { name: "Run once" })).toBeVisible();
  await run.getByRole("button", { name: "Run once" }).click();

  await expect(page.locator("#title")).toHaveText("Projects by disk size", { timeout: 60_000 });
  await expect(page.locator("#d-name-text")).toHaveText("orbit");
  await expect(page.locator("#d-second")).toHaveText("1");
  await expect(page.locator("#total-deps")).toHaveText("2 MB");
});
