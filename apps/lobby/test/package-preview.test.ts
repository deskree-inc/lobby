import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { dmgName, tagName, zipName } from "../scripts/preview-names.mjs";

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies: Record<string, string>;
};

// The unsigned preview (issue #264): its packaging tool is a development dependency only, at the product owner's
// exact version, and its zip and tag carry the app's version.
it("@electron/packager is exactly 20.3.1 under devDependencies and absent from dependencies", () => {
  expect(pkg.devDependencies["@electron/packager"]).toBe("20.3.1");
  expect(pkg.dependencies ?? {}).not.toHaveProperty("@electron/packager");
});

it("package.json has a semver version", () => {
  expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
});

it("the zip, the disk image and the tag are named from the version", () => {
  expect(zipName("0.1.0")).toBe("Lobby-0.1.0-unsigned-arm64.zip");
  expect(dmgName("0.1.0")).toBe("Lobby-0.1.0-unsigned-arm64.dmg");
  expect(tagName("0.1.0")).toBe("v0.1.0-unsigned");
});
