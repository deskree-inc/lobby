import { execFileSync } from "node:child_process";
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

test("a hook posted by the forwarding script shows under Needs you", async () => {
  const app = await electron.launch({ args: ["."] });
  const page = await app.firstWindow();
  const region = page.getByRole("region", { name: "Needs you" });
  await expect(region).toBeVisible();

  // The app writes the address file once it listens; it is one curl config line, readable by its owner only.
  const conf = path.join(userData, "ingest-claude-code.conf");
  await expect.poll(() => fs.existsSync(conf)).toBe(true);
  await expect
    .poll(() => fs.readFileSync(conf, "utf8"))
    .toMatch(/^url = "http:\/\/127\.0\.0\.1:\d+\/[^"]*"\n?$/);
  expect(fs.statSync(conf).mode & 0o777).toBe(0o600);

  // The script finds its address file in its own folder, so it runs from the copy beside it.
  const fixture = fs.readFileSync(
    path.join(__dirname, "../fixtures/claude-code/hooks/PermissionRequest.json"),
  );
  execFileSync("/bin/sh", [path.join(userData, "hook-forward.sh"), "claude-code"], { input: fixture });

  // The script has exited: the event must reach the window within 500 ms.
  await expect(region.getByText("PermissionRequest")).toBeVisible({ timeout: 500 });
  await app.close();
});
