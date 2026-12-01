import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

// Each launch gets a fresh profile folder, never the home-directory default.
// Playwright passes process.env to Electron, and the main process reads LOBBY_USER_DATA.
let userData: string;

test.beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "lobby-e2e-"));
  process.env.LOBBY_USER_DATA = userData;
});

test.afterEach(() => {
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  delete process.env.LOBBY_USER_DATA;
  fs.rmSync(userData, { recursive: true, force: true });
});

test("window opens with the two home areas", async () => {
  const app = await electron.launch({ args: ["."] });
  const page = await app.firstWindow();
  await expect(page.getByRole("region", { name: "Needs you" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Microapps" })).toBeVisible();
  await app.close();
});

test("a page asking for the microphone is refused", async () => {
  const app = await electron.launch({ args: ["."] });
  const page = await app.firstWindow();
  const outcome = await page.evaluate(() =>
    navigator.mediaDevices.getUserMedia({ audio: true }).then(
      () => "granted",
      (error: Error) => error.name,
    ),
  );
  expect(outcome).toBe("NotAllowedError");
  await app.close();
});
