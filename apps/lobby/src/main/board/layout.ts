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
// The saved entry of a widget whose microapp is blocked now: kept in board.json, never on the board.
export interface Held { id: string; size?: string; column?: number; row?: number; at: number }

const FILE = "board.json";

// Writes nothing: the file is first written by a command, so an early start does not use up the first start. A
// first-start entry is a microapp's id, at its first size, or an id with the size it starts at.
export async function loadLayout(dir: string, registry: MicroappRegistry,
  firstStart: (string | { id: string; size: WidgetSize })[]): Promise<BoardLayout> {
  const saved = await read(dir);
  // A file that is missing or broken counts as no layout: the first-start board.
  const entries = saved ?? firstStart.map((e) => (typeof e === "string" ? { id: e } : e));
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

// Writes nothing. `at` counts the entries loadLayout keeps and the ones held here together, in file order, so each held
// entry inserted at its `at`, in ascending order, gives back the file's order.
export async function loadHeld(dir: string, registry: MicroappRegistry, blocked: (id: string) => boolean): Promise<Held[]> {
  const saved = await read(dir);
  if (saved === undefined) return [];
  const held: Held[] = [];
  const seen = new Set<string>();
  let at = 0;
  for (const entry of saved) {
    if (!isPlainObject(entry) || typeof entry.id !== "string" || seen.has(entry.id)) continue;
    const m = registry.get(entry.id);
    if (m?.widget) {
      // An entry loadLayout keeps.
      seen.add(entry.id);
      at++;
    } else if (m === undefined && blocked(entry.id)) {
      seen.add(entry.id);
      held.push({
        id: entry.id,
        ...(typeof entry.size === "string" ? { size: entry.size } : {}),
        ...(isSpot(entry.column, entry.row) ? { column: entry.column as number, row: entry.row as number } : {}),
        at: at++,
      });
    }
  }
  return held;
}

export async function saveLayout(dir: string, layout: BoardLayout, held: Held[] = []): Promise<void> {
  const widgets: { id: string; size?: string; column?: number; row?: number }[] =
    layout.widgets.map(({ id, size, column, row }) => ({ id, size, column, row }));
  for (const { id, size, column, row, at } of [...held].sort((a, b) => a.at - b.at)) {
    widgets.splice(at, 0, { id, ...(size !== undefined ? { size } : {}), ...(column !== undefined && row !== undefined ? { column, row } : {}) });
  }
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
