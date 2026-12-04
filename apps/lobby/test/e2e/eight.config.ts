import { defineConfig } from "@playwright/test";

// The eight-player measurement (stage 4 Task 98), run on its own: eight.ts is no *.spec.ts, so playwright.config.ts and
// `pnpm --filter lobby e2e` never collect it. The command is in docs/experiments/eight-players.md.
export default defineConfig({
  testDir: ".",
  testMatch: "eight.ts",
  outputDir: "../../out/eight-results",
  reporter: "list",
  workers: 1,
});
