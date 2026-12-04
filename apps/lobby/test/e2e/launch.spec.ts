import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Each launch gets fresh temp folders: the profile, an empty microapps folder and a Claude Code settings path
// that does not exist. Nothing here reads or writes a real one.
let temps: string[] = [];

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.afterEach(() => {
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

test("window opens on the board with the Home tab in its bar", async () => {
  const app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      LOBBY_USER_DATA: temp("lobby-e2e-"),
      LOBBY_MICROAPPS_DIR: temp("lobby-e2e-microapps-"),
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    },
  });
  const page = await app.firstWindow();
  expect(page.url()).toBe("lobby-app://board/");
  await expect(page.getByRole("banner").getByRole("tab", { name: "Home", selected: true })).toBeVisible();
  await app.close();
});
