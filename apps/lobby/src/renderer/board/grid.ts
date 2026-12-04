// Home's grid, measured: how many cells fit, and which cell a point is nearest. Where widgets go is board-places.ts,
// shared with the main process.

// How many cells fit across a length, at cell size `cell` with `gap` between cells.
export function fitting(length: number, cell: number, gap: number): number {
  return Math.max(1, Math.floor((length + gap) / (cell + gap)));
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
