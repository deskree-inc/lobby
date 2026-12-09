import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";
import { painted } from "./widget-frame";

// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, a Claude Code settings
// path that does not exist, and the file the dialog's stand-in writes a line to each time it is asked. The stand-in
// answers Run once, so a dialog that was shown would have let the command run. No real dialog is shown.
const fixtures = path.join(__dirname, "../fixtures/microapps");
const LOADED = { timeout: 15_000 };
const OFF = "Direct commands are switched off for this microapp.";

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let asked: string;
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
  asked = path.join(temp("lobby-e2e-asked-"), "asked");
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "command-probe": { commands: true } }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

function board(widgets: { id: string; size: string }[]): void {
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets }));
}

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: userData,
      LOBBY_MICROAPPS_DIR: microapps,
      LOBBY_CLAUDE_SETTINGS: claudeSettings,
      LOBBY_TEST_COMMAND_ANSWER: "run-once",
      LOBBY_TEST_COMMAND_ASKED: asked,
    },
  });
  return app.firstWindow();
}

const widget = (page: Page, id: string) => page.frameLocator(`iframe[data-microapp="${id}"]`);

async function frameOf(page: Page, id: string): Promise<Frame> {
  const handle = await page.locator(`iframe[data-microapp="${id}"]`).elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error(`no frame for ${id}`);
  return frame;
}

const askedLines = () => (fs.existsSync(asked) ? fs.readFileSync(asked, "utf8").split("\n").filter(Boolean) : []);

test("command-probe runs a command and shows its output", async () => {
  board([{ id: "command-probe", size: "small" }]);
  const page = await launch();
  const probe = widget(page, "command-probe");
  await expect(probe.locator("body[data-done=yes]")).toBeAttached(LOADED);
  await painted(page, "command-probe");
  await probe.getByRole("button", { name: "Run" }).click();
  await expect(probe.getByText("stdout: hello from the command probe")).toBeVisible(LOADED);
  await expect(probe.getByText("code: 0")).toBeVisible();
  expect(askedLines()).toEqual(["asked"]);
  const work = path.join(userData, "microapp-data", "command-probe", "work");
  expect(fs.statSync(work).mode & 0o777).toBe(0o700);
});

test("the intruder's run is refused without a dialog", async () => {
  // A small program of the test's own that would leave a marker file if it ever ran.
  const scripts = temp("lobby-e2e-script-");
  const script = path.join(scripts, "marker.js");
  fs.writeFileSync(script, `require("node:fs").writeFileSync(process.argv[2], "ran");`);
  const marker = path.join(scripts, "marker");

  board([{ id: "intruder", size: "small" }]);
  const page = await launch();
  await expect(widget(page, "intruder").locator("body[data-done=yes]")).toBeAttached(LOADED);
  const intruder = await frameOf(page, "intruder");
  const result = await intruder.evaluate((argv) =>
    (window as unknown as { lobby: { commands: { run(argv: string[]): Promise<unknown> } } }).lobby.commands.run(argv),
  [process.execPath, script, marker]);
  expect(result).toEqual({ ok: false, reason: OFF });
  expect(askedLines()).toEqual([]);
  expect(fs.existsSync(marker)).toBe(false);
  expect(fs.existsSync(path.join(userData, "microapp-data", "intruder", "work"))).toBe(false);
});
