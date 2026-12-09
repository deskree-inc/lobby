import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
// The unsigned preview (issue #264) checks for no updates and contacts no update feed. The packaged test scans the
// built app the same way (test/e2e/packaged-static.ts).
const UPDATER = ["autoUpdater", "setFeedURL", "checkForUpdates", "update.electronjs.org"];

it("no file under src names an updater or an update feed", () => {
  const hits: string[] = [];
  for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const text = readFileSync(file, "utf8");
    for (const word of UPDATER) if (text.includes(word)) hits.push(`${file}: ${word}`);
  }
  expect(hits).toEqual([]);
});
