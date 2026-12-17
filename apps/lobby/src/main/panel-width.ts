// The width of the side panels (the product owner, 2026-12-16): Home's list of installed apps and settings' sidebar
// are one width, and dragging either one's edge changes both. It is a layout choice, not a setting, so the board may
// change it as settings may; it is kept in panel.json in Lobby's folder, and a missing or broken file gives the default.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PANEL_DEFAULT, PANEL_MAX, PANEL_MIN } from "../shared/panel";
import { writePrivateSync } from "./private-file";

const FILE = "panel.json";

const panelWidthOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, value))) : undefined;

export function createPanelWidth(dir: string): { get(): number; set(value: unknown): number | undefined } {
  let width = PANEL_DEFAULT;
  try {
    width = panelWidthOf((JSON.parse(readFileSync(join(dir, FILE), "utf8")) as { width?: unknown }).width) ?? PANEL_DEFAULT;
  } catch {
    // The default.
  }
  return {
    get: () => width,
    // The width kept, or undefined when the value was not a number or did not change it.
    set(value) {
      const next = panelWidthOf(value);
      if (next === undefined || next === width) return undefined;
      width = next;
      try {
        writePrivateSync(dir, FILE, JSON.stringify({ width }));
      } catch {
        // Kept for this run only.
      }
      return width;
    },
  };
}
