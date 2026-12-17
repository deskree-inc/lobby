import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
// Lobby updates itself through one module (ADR 0071): src/main/updates.ts holds the feed and its rules, and index.ts
// alone hands it Electron's updater. Every other file, every page and preload included, names neither. The packaged
// test scans the built app the same way (test/e2e/packaged-static.ts).
const UPDATER = ["autoUpdater", "setFeedURL", "checkForUpdates", "quitAndInstall"];
const FEED = ["update.electronjs.org"];
const MAY_NAME_THE_UPDATER = ["main/index.ts"];
// The feed's name also appears in the words the Updates page shows next to its switch.
const MAY_NAME_THE_FEED = ["main/updates.ts", "main/updates.test.ts", "renderer/settings/settings.ts"];

it("only index.ts names Electron's updater, and only the updates module and the Updates page name the feed", () => {
  const hits: string[] = [];
  for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const name = relative(SRC, file).split(sep).join("/");
    const text = readFileSync(file, "utf8");
    for (const word of UPDATER) if (text.includes(word) && !MAY_NAME_THE_UPDATER.includes(name)) hits.push(`${name}: ${word}`);
    for (const word of FEED) if (text.includes(word) && !MAY_NAME_THE_FEED.includes(name)) hits.push(`${name}: ${word}`);
  }
  expect(hits).toEqual([]);
});
