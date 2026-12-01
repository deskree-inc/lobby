import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
  dependencies?: Record<string, string>;
};

it("package.json has no MCP library, react or react-dom under dependencies", () => {
  expect(Object.keys(pkg.dependencies ?? {}).filter((name) =>
    name.includes("modelcontextprotocol") || name === "react" || name === "react-dom")).toEqual([]);
});

it("package.json has an empty dependencies", () => {
  expect(pkg.dependencies).toEqual({});
});
