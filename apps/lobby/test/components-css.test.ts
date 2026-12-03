import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const design = fileURLToPath(new URL("../../../design/", import.meta.url));
let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

it("components.css is what extract-components.mjs writes today", () => {
  dir = mkdtempSync(join(tmpdir(), "lobby-components-"));
  const out = join(dir, "components.css");
  execFileSync(process.execPath, [join(design, "extract-components.mjs"), out]);
  expect(readFileSync(out)).toEqual(readFileSync(join(design, "components.css")));
});
