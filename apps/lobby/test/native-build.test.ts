import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
  scripts: Record<string, string>;
  devDependencies: Record<string, string>;
};

// The window add-on (ADR 0028) is built against Electron's headers; a version bump has to bump both.
it("build:native targets the Electron version the app uses", () => {
  expect(pkg.scripts["build:native"]).toContain(`--target=${pkg.devDependencies.electron}`);
});
