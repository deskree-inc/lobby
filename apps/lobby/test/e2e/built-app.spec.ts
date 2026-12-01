import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

// Runs after the build that `pnpm --filter lobby e2e` does. The MCP library is a test tool only.
const out = path.join(__dirname, "../../out");

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

test("nothing under out/main or out/preload contains the string modelcontextprotocol", () => {
  for (const folder of ["main", "preload"]) {
    const files = filesUnder(path.join(out, folder));
    expect(files.length, `out/${folder} holds no file`).toBeGreaterThan(0);
    const hits = files.filter((file) => fs.readFileSync(file).includes("modelcontextprotocol")).map((file) => path.relative(out, file));
    expect(hits).toEqual([]);
  }
});
