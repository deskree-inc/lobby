// Where each widget sits on Home: a fixed grid of square cells, 5 across and as many rows down as it needs. A widget
// takes 1 cell (small), 2 side by side (medium) or 2 by 2 (large), and stays at the cell it was put on, wherever that is
// (the product owner, 2026-12-04): Home is not packed from the top-left. Two widgets never overlap. The main process
// and the board both settle places with these functions, so what the board previews is what the main process saves.

export const BOARD_COLUMNS = 5;

export interface Span { columns: number; rows: number }
export interface Spot { column: number; row: number }
// A saved widget. A widget saved before places existed, or added without one, has none until it is settled.
export interface BoardWidget { id: string; size: string; column?: number; row?: number }
export interface Placed { id: string; column: number; row: number; columns: number; rows: number }

export function cellsFor(size: string, columns: number): Span {
  const wide = size === "small" ? 1 : 2;
  const tall = size === "large" ? 2 : 1;
  return { columns: Math.max(1, Math.min(wide, columns)), rows: tall };
}

export const isSpot = (column: unknown, row: unknown): boolean =>
  typeof column === "number" && Number.isInteger(column) && column >= 0 && typeof row === "number" && Number.isInteger(row) && row >= 0;

const key = (column: number, row: number) => `${column},${row}`;

function takenBy(placed: Placed[]): Set<string> {
  const taken = new Set<string>();
  for (const p of placed) take(taken, p, p);
  return taken;
}

function take(taken: Set<string>, at: Spot, span: Span): void {
  for (let r = at.row; r < at.row + span.rows; r++) for (let c = at.column; c < at.column + span.columns; c++) taken.add(key(c, r));
}

function fits(taken: Set<string>, at: Spot, span: Span, columns: number): boolean {
  if (at.column < 0 || at.row < 0 || at.column + span.columns > columns) return false;
  for (let r = at.row; r < at.row + span.rows; r++) for (let c = at.column; c < at.column + span.columns; c++) if (taken.has(key(c, r))) return false;
  return true;
}

// The first place reading row by row where the span fits.
function firstFree(taken: Set<string>, span: Span, columns: number): Spot {
  for (let row = 0; ; row++) for (let column = 0; column + span.columns <= columns; column++) if (fits(taken, { column, row }, span, columns)) return { column, row };
}

// The free place nearest `near`, for a widget pushed out of its own: the closest by straight distance, and of two as
// close, the higher, then the one more to the left. There is always room below everything.
function nearestFree(taken: Set<string>, span: Span, columns: number, near: Spot): Spot {
  let lowest = near.row;
  for (const k of taken) lowest = Math.max(lowest, Number(k.split(",")[1]));
  let best: Spot | undefined;
  let bestDistance = Infinity;
  for (let row = 0; row <= lowest + 1; row++) {
    for (let column = 0; column + span.columns <= columns; column++) {
      if (!fits(taken, { column, row }, span, columns)) continue;
      const distance = Math.hypot(column - near.column, row - near.row);
      if (distance < bestDistance - 1e-9) {
        best = { column, row };
        bestDistance = distance;
      }
    }
  }
  return best ?? firstFree(taken, span, columns);
}

// Every widget's place, settling any that have none or cannot have theirs. The ids in `first` are settled first, in
// that order, so they keep the place they were given; then the rest in the list's order. A widget that keeps its
// place stays put; one whose place is taken goes to the free place nearest it; one with no place takes the first free.
export function settle(widgets: BoardWidget[], columns: number, first: string[] = []): Placed[] {
  const rank = (w: BoardWidget) => {
    const i = first.indexOf(w.id);
    return i < 0 ? first.length : i;
  };
  const ordered = widgets.map((w, i) => ({ w, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i);
  const taken = new Set<string>();
  const out = new Map<string, Placed>();
  for (const { w } of ordered) {
    const span = cellsFor(w.size, columns);
    let at: Spot;
    if (w.column !== undefined && w.row !== undefined) {
      const wanted = { column: Math.min(w.column, columns - span.columns), row: w.row };
      at = fits(taken, wanted, span, columns) ? wanted : nearestFree(taken, span, columns, wanted);
    } else {
      at = firstFree(taken, span, columns);
    }
    take(taken, at, span);
    out.set(w.id, { id: w.id, ...at, ...span });
  }
  return widgets.map((w) => out.get(w.id)!);
}

// The saved widgets with the places settle gave them.
export function withPlaces(widgets: BoardWidget[], placed: Placed[]): BoardWidget[] {
  return widgets.map((w, i) => ({ id: w.id, size: w.size, column: placed[i]!.column, row: placed[i]!.row }));
}

// One widget put on a cell, given a new size, or both. It takes that place; a widget it lands on alone and that fits
// where it came from goes there (the two swap), and any other it covers goes to the free place nearest its own.
export function moveTo(widgets: BoardWidget[], id: string, to: { column?: number; row?: number; size?: string }, columns: number): BoardWidget[] {
  const before = settle(widgets, columns);
  const i = widgets.findIndex((w) => w.id === id);
  if (i < 0) return withPlaces(widgets, before);
  const was = before[i]!;
  const size = to.size ?? widgets[i]!.size;
  const span = cellsFor(size, columns);
  const at = { column: Math.max(0, Math.min(to.column ?? was.column, columns - span.columns)), row: Math.max(0, to.row ?? was.row) };
  const next = withPlaces(widgets, before);
  next[i] = { id, size, ...at };
  const covered = before.filter((p) => p.id !== id && overlaps(p, { ...at, ...span }));
  const first = [id];
  if (covered.length === 1 && (to.column !== undefined || to.row !== undefined)) {
    const other = next.findIndex((w) => w.id === covered[0]!.id);
    next[other] = { ...next[other]!, column: was.column, row: was.row };
    first.push(covered[0]!.id);
  }
  return withPlaces(next, settle(next, columns, first));
}

// A new widget at a cell, or at the first free place when none is given.
export function addAt(widgets: BoardWidget[], added: { id: string; size: string }, at: Spot | undefined, columns: number): BoardWidget[] {
  const now = withPlaces(widgets, settle(widgets, columns));
  if (!at) {
    const placed = settle([...now, { id: added.id, size: added.size }], columns);
    return withPlaces([...now, added], placed);
  }
  const next = [...now, { ...added, ...at }];
  return withPlaces(next, settle(next, columns, [added.id]));
}

function overlaps(a: Spot & Span, b: Spot & Span): boolean {
  return a.column < b.column + b.columns && b.column < a.column + a.columns && a.row < b.row + b.rows && b.row < a.row + a.rows;
}

export function rowsUsed(placed: Placed[]): number {
  return placed.reduce((most, p) => Math.max(most, p.row + p.rows), 0);
}

// The cells no widget covers, in a grid of `columns` by `rows`, row by row.
export function emptyCells(placed: Placed[], columns: number, rows: number): Spot[] {
  const taken = takenBy(placed);
  const cells: Spot[] = [];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) if (!taken.has(key(column, row))) cells.push({ column, row });
  return cells;
}

export const samePlaces = (a: BoardWidget[], b: BoardWidget[]): boolean =>
  a.length === b.length && a.every((w, i) => w.id === b[i]!.id && w.size === b[i]!.size && w.column === b[i]!.column && w.row === b[i]!.row);
