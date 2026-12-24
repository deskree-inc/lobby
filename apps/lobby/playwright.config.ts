import { readFileSync } from "node:fs";
import Module from "node:module";
import { dirname, resolve } from "node:path";
import { defineConfig } from "@playwright/test";

// template.spec.ts imports the importer, which imports a file's text as Vite gives it ("./x.js?raw"). Playwright's own
// loader does not know that ending, and one test file it cannot load stops the whole run.
type Load = (request: string, parent: { filename: string } | undefined, isMain: boolean) => unknown;
const loader = Module as unknown as { _load: Load };
const load = loader._load;
loader._load = (request, parent, isMain) => request.endsWith("?raw") && parent
  ? { __esModule: true, default: readFileSync(resolve(dirname(parent.filename), request.slice(0, -"?raw".length)), "utf8") }
  : load(request, parent, isMain);

export default defineConfig({
  testDir: "test/e2e",
  outputDir: "out/test-results",
  reporter: "list",
  // One app at a time: parallel workers raced Electron's first-run unpacking ("Electron.app: File exists").
  workers: 1,
});
