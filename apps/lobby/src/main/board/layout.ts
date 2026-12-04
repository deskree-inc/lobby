// The board, saved in the config folder's board.json. Each widget keeps the cell it was put on (column and row, from
// the top-left); a file from before places existed, or a place that overlaps another, is settled on load.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BOARD_COLUMNS, isSpot, settle, withPlaces } from "../../shared/board-places";
import type { WidgetSize } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import { writePrivate } from "../private-file";

export interface Placed { id: string; size: WidgetSize; column: number; row: number }
export interface BoardLayout { widgets: Placed[] }             // the array's order settles clashes: earlier wins

const FILE = "board.json";

// Writes nothing: the file is first written by a command, so an early start does not use up the first start.
export async function loadLayout(dir: string, registry: MicroappRegistry, firstStart: string[]): Promise<BoardLayout> {
  const saved = await read(dir);
  // A file that is missing or broken counts as no layout: the first-start board.
  const entries = saved ?? firstStart.map((id) => ({ id }));
  const widgets: { id: string; size: WidgetSize; column?: number; row?: number }[] = [];
  for (const entry of entries) {
    if (!isPlainObject(entry) || typeof entry.id !== "string") continue;
    const sizes = registry.get(entry.id)?.widget?.sizes;
    if (!sizes || widgets.some((w) => w.id === entry.id)) continue;
    const size = sizes.find((s) => s === entry.size) ?? sizes[0]!;
    widgets.push(isSpot(entry.column, entry.row) ? { id: entry.id, size, column: entry.column as number, row: entry.row as number } : { id: entry.id, size });
  }
  return { widgets: withPlaces(widgets, settle(widgets, BOARD_COLUMNS)) as Placed[] };
}

export async function saveLayout(dir: string, layout: BoardLayout): Promise<void> {
  const widgets = layout.widgets.map(({ id, size, column, row }) => ({ id, size, column, row }));
  await writePrivate(dir, FILE, `${JSON.stringify({ widgets }, null, 2)}\n`);
}

// The saved entries, or undefined when the file is missing, unreadable or not of the board's shape.
async function read(dir: string): Promise<unknown[] | undefined> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(dir, FILE), "utf8"));
    return isPlainObject(raw) && Array.isArray(raw.widgets) ? raw.widgets : undefined;
  } catch {
    return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
