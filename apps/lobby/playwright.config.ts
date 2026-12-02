import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "test/e2e",
  outputDir: "out/test-results",
  reporter: "list",
  // One app at a time: parallel workers raced Electron's first-run unpacking ("Electron.app: File exists").
  workers: 1,
});
