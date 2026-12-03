// Home is a grid of square cells, like a phone's home screen. A widget takes 1 cell (small), 2 side by side
// (medium) or 2 by 2 (large). Widgets keep their order and each takes the first free place that fits it, reading
// row by row, so the board has no gaps except where a wide widget could not fit at the end of a row.

export interface Span { columns: number; rows: number }
export interface Placed { id: string; column: number; row: number; columns: number; rows: number }

export function cellsFor(size: string, columns: number): Span {
  const wide = size === "small" ? 1 : 2;
  const tall = size === "large" ? 2 : 1;
  return { columns: Math.max(1, Math.min(wide, columns)), rows: tall };
}

// How many cells fit across a length, at cell size `cell` with `gap` between cells.
export function fitting(length: number, cell: number, gap: number): number {
  return Math.max(1, Math.floor((length + gap) / (cell + gap)));
}

export function place(widgets: { id: string; size: string }[], columns: number): Placed[] {
  const taken = new Set<string>();
  const free = (column: number, row: number, span: Span) => {
    if (column + span.columns > columns) return false;
    for (let r = row; r < row + span.rows; r++) {
      for (let c = column; c < column + span.columns; c++) if (taken.has(`${c},${r}`)) return false;
    }
    return true;
  };
  const placed: Placed[] = [];
  for (const widget of widgets) {
    const span = cellsFor(widget.size, columns);
    let row = 0;
    let column = 0;
    while (!free(column, row, span)) {
      column++;
      if (column >= columns) {
        column = 0;
        row++;
      }
    }
    for (let r = row; r < row + span.rows; r++) {
      for (let c = column; c < column + span.columns; c++) taken.add(`${c},${r}`);
    }
    placed.push({ id: widget.id, column, row, ...span });
  }
  return placed;
}

// The cells no widget covers, in a grid of `columns` by `rows`, row by row.
export function emptyCells(placed: Placed[], columns: number, rows: number): { column: number; row: number }[] {
  const taken = new Set<string>();
  for (const p of placed) {
    for (let r = p.row; r < p.row + p.rows; r++) {
      for (let c = p.column; c < p.column + p.columns; c++) taken.add(`${c},${r}`);
    }
  }
  const cells: { column: number; row: number }[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) if (!taken.has(`${column},${row}`)) cells.push({ column, row });
  }
  return cells;
}

export function rowsUsed(placed: Placed[]): number {
  return placed.reduce((most, p) => Math.max(most, p.row + p.rows), 0);
}

// Arranging. Dropping a widget on another swaps their places in the order; dropping it on an empty cell moves it to
// the place in the order that cell stands for. Both start from the order as it was when the drag began.
export function swapped<T extends { id: string }>(order: T[], a: string, b: string): T[] {
  const i = order.findIndex((w) => w.id === a);
  const j = order.findIndex((w) => w.id === b);
  if (i < 0 || j < 0 || i === j) return order;
  const next = [...order];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

// The place in the order a widget put on a cell takes: after every widget that starts before that cell.
export function orderIndexAt(placed: Placed[], column: number, row: number): number {
  return placed.filter((p) => p.row < row || (p.row === row && p.column < column)).length;
}

export function movedToCell<T extends { id: string; size: string }>(order: T[], id: string, column: number, row: number, columns: number): T[] {
  const moving = order.find((w) => w.id === id);
  if (!moving) return order;
  const rest = order.filter((w) => w.id !== id);
  const before = orderIndexAt(place(rest, columns), column, row);
  return [...rest.slice(0, before), moving, ...rest.slice(before)];
}

// The cell nearest a point measured from the grid's top-left. Gaps belong to the nearest cell, so an answer never
// stalls while a drag crosses one; the column is held inside the grid.
export function cellAt(x: number, y: number, cell: number, gap: number, columns: number): { column: number; row: number } {
  const step = cell + gap;
  return {
    column: Math.min(columns - 1, Math.max(0, Math.floor((x + gap / 2) / step))),
    row: Math.max(0, Math.floor((y + gap / 2) / step)),
  };
}

// The saved order can hold widgets Home does not draw (a microapp that lost its widget in an update keeps its entry
// until Lobby restarts). The order Home arranged is put back into the slots its widgets hold in the saved order, so
// those entries stay where they are and every index sent to move_widget is an index in the saved order.
export function spread(saved: string[], arrangedShown: string[]): string[] {
  const drawn = new Set(arrangedShown);
  let next = 0;
  return saved.map((id) => (drawn.has(id) ? arrangedShown[next++]! : id));
}

// The move_widget calls that turn one order into another, one widget at a time, each with its index then.
export function movesBetween(from: string[], to: string[]): { id: string; index: number }[] {
  const now = [...from];
  const moves: { id: string; index: number }[] = [];
  to.forEach((id, index) => {
    if (now[index] === id) return;
    now.splice(now.indexOf(id), 1);
    now.splice(index, 0, id);
    moves.push({ id, index });
  });
  return moves;
}

// What a dragged widget is over, read from the layout as it was when it was picked up. The answer depends on the
// pointer's cell alone, never on the preview the answer produces, so the preview cannot feed back into itself.
export type Target = { kind: "self" } | { kind: "widget"; id: string } | { kind: "cell"; column: number; row: number };

export function targetAt(base: Placed[], id: string, column: number, row: number): Target {
  const hit = base.find((p) => column >= p.column && column < p.column + p.columns && row >= p.row && row < p.row + p.rows);
  if (!hit) return { kind: "cell", column, row };
  return hit.id === id ? { kind: "self" } : { kind: "widget", id: hit.id };
}

// The order a drop on that target makes: the order at pick-up for its own place, the two swapped for another
// widget, and the widget moved to that cell's place in the order for an empty cell.
export function arranged<T extends { id: string; size: string }>(base: T[], id: string, target: Target, columns: number): T[] {
  if (target.kind === "widget") return swapped(base, id, target.id);
  if (target.kind === "cell") return movedToCell(base, id, target.column, target.row, columns);
  return base;
}
