import { defineConfig } from "@playwright/test";

// The tests of the packaged preview (issue #264), run on their own after `pnpm run package`: packaged-static.ts by
// `pnpm --filter lobby e2e:packaged`, packaged-launch.ts by `pnpm --filter lobby e2e:packaged-launch`. Neither is a
// *.spec.ts, so playwright.config.ts and `pnpm --filter lobby e2e` never collect them.
export default defineConfig({
  testDir: ".",
  testMatch: ["packaged-static.ts", "packaged-launch.ts"],
  outputDir: "../../out/packaged-results",
  reporter: "list",
  workers: 1,
});
