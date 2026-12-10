// Footprint, shipped with Lobby, sends its whole scan as one argument to /bin/sh. Lobby refuses an argument over 1000
// characters and a command the Run dialog's bound cannot hold, before any dialog shows, so the page would only go
// back to its empty state. This keeps the script inside both.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { commandDialog, fitsDialog } from "./run-command";

const script = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../../../microapps/footprint/scan.sh"), "utf8").trim();

it("Footprint's scan fits in one argument and in the Run dialog's bound, even from a long folder", () => {
  expect(script.length).toBeLessThanOrEqual(1000);
  const folder = "/Users/a-rather-long-account-name/Library/Application Support/lobby/microapp-data/footprint/work";
  expect(fitsDialog(commandDialog("Footprint", ["/bin/sh", "-c", script], folder, undefined, "to measure disk space used by your projects"))).toBe(true);
});
