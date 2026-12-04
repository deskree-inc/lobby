import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Every launch gets temp folders of its own: the profile, a copy of the fixture microapps, and a Claude Code
// settings path that does not exist. Nothing here reads or writes a real one.
const fixtures = path.join(__dirname, "../fixtures/microapps");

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

async function launch(extra: Record<string, string> = {}): Promise<Page> {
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
  await expect(page.locator(".x-bar")).toBeVisible();
  return page;
}

const boardPolicy = () => app!.evaluate(({ net }) => net.fetch("lobby-app://board/").then((r) => r.headers.get("content-security-policy")));
// The ids the board is answered with, or null while its document is being replaced.
const listed = (page: Page) => page.evaluate(async () =>
  ((await (window as unknown as { lobbyBoard: { microapps(): Promise<{ id: string }[]> } }).lobbyBoard.microapps()).map((m) => m.id)))
  .catch(() => null);
const markerType = (page: Page) => page.evaluate(() => typeof (window as unknown as { beforeInstall?: boolean }).beforeInstall).catch(() => "navigating");
// The probe's widget, placed by the saved layout, has had its sessions read answered as granted.
const probeAnswered = (page: Page) => expect(page.frameLocator('iframe[data-microapp="sessions-probe"]').getByText("granted: true;"))
  .toBeVisible({ timeout: 15_000 });
const setMarker = (page: Page) => page.evaluate(() => { (window as unknown as { beforeInstall: boolean }).beforeInstall = true; });

test("after an install while the board is showing, the board page's policy lists the new microapp's site", async () => {
  fs.rmSync(path.join(microapps, "widget-only"), { recursive: true });
  const copy = path.join(temp("lobby-e2e-import-"), "widget-only");
  fs.cpSync(path.join(fixtures, "widget-only"), copy, { recursive: true });
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [{ id: "sessions-probe", size: "medium" }] }));
  const page = await launch({ LOBBY_E2E_INSTALL: "1" });
  await probeAnswered(page);
  expect(await boardPolicy()).not.toContain("lobby-app://m-widget-only");
  expect(await listed(page)).not.toContain("widget-only");

  await setMarker(page);
  expect(await markerType(page)).toBe("boolean");
  await app!.evaluate((_e, dir) => (globalThis as unknown as { lobbyE2eInstalled: { install(d: string): Promise<void> } }).lobbyE2eInstalled.install(dir), copy);
  // The board was loaded again: the marker its old document held is gone.
  await expect.poll(() => markerType(page)).toBe("undefined");
  expect(await boardPolicy()).toContain("lobby-app://m-widget-only");
  // The reloaded board is still answered as the board.
  await expect.poll(() => listed(page)).toContain("widget-only");
  // A widget placed on the reloaded board is recognised again: its library call is answered.
  await probeAnswered(page);
  expect(fs.readdirSync(path.join(userData, "microapps"))).toEqual(["widget-only"]);

  await setMarker(page);
  await app!.evaluate((_e, id) => (globalThis as unknown as { lobbyE2eInstalled: { uninstall(i: string): Promise<void> } }).lobbyE2eInstalled.uninstall(id), "widget-only");
  await expect.poll(() => markerType(page)).toBe("undefined");
  expect(await boardPolicy()).not.toContain("lobby-app://m-widget-only");
  await expect.poll(() => listed(page)).toEqual(expect.arrayContaining(["sessions-probe"]));
  expect(await listed(page)).not.toContain("widget-only");
  expect(fs.readdirSync(path.join(userData, "microapps"))).toEqual([]);
});

test("an imported microapp holds nothing at first sight", async () => {
  fs.rmSync(path.join(microapps, "both"), { recursive: true });
  const imported = path.join(userData, "microapps", "both");
  fs.cpSync(path.join(fixtures, "both"), imported, { recursive: true });
  const digest = createHash("sha256").update(fs.readFileSync(path.join(imported, "lobby.json"))).digest("hex");
  fs.writeFileSync(path.join(userData, "installed.json"), JSON.stringify([
    { id: "both", version: "1.0.0", source: { kind: "folder", path: "a folder" }, approvedAt: 1, manifestDigest: digest },
  ]));
  const page = await launch();
  const grants = JSON.parse(fs.readFileSync(path.join(userData, "grants.json"), "utf8"));
  expect(grants.both).toEqual({ sessions: false });
  expect(grants["sessions-probe"]).toEqual({ sessions: true });
  expect(await listed(page)).toContain("both");
});

test("without LOBBY_E2E_INSTALL the test hook is absent", async () => {
  await launch();
  expect(await app!.evaluate(() => typeof (globalThis as { lobbyE2eInstalled?: unknown }).lobbyE2eInstalled)).toBe("undefined");
});
