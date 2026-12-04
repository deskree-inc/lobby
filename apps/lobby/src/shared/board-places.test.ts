import fc from "fast-check";
import { expect, it } from "vitest";
import { addAt, cellsFor, emptyCells, moveTo, rowsUsed, settle, type BoardWidget, type Placed } from "./board-places";

const at = (widgets: BoardWidget[]) => Object.fromEntries(widgets.map((w) => [w.id, [w.column, w.row]]));

function noOverlap(placed: Placed[], columns: number): void {
  const seen = new Set<string>();
  for (const p of placed) {
    expect(p.column + p.columns).toBeLessThanOrEqual(columns);
    for (let r = p.row; r < p.row + p.rows; r++) {
      for (let c = p.column; c < p.column + p.columns; c++) {
        expect(seen.has(`${c},${r}`)).toBe(false);
        seen.add(`${c},${r}`);
      }
    }
  }
}

it("small is one cell, medium two side by side, large two by two, and none wider than the grid", () => {
  expect(cellsFor("small", 5)).toEqual({ columns: 1, rows: 1 });
  expect(cellsFor("medium", 5)).toEqual({ columns: 2, rows: 1 });
  expect(cellsFor("large", 5)).toEqual({ columns: 2, rows: 2 });
  expect(cellsFor("large", 1)).toEqual({ columns: 1, rows: 2 });
});

it("a widget with a place keeps it, rows above it left empty", () => {
  const placed = settle([{ id: "a", size: "small", column: 3, row: 2 }], 5);
  expect(placed).toEqual([{ id: "a", column: 3, row: 2, columns: 1, rows: 1 }]);
  expect(rowsUsed(placed)).toBe(3);
  expect(emptyCells(placed, 5, 3)).toHaveLength(14);
});

it("widgets with no place take the first free place reading row by row, around the placed ones", () => {
  const placed = settle([{ id: "a", size: "small", column: 0, row: 0 }, { id: "b", size: "medium" }, { id: "c", size: "large" }], 5);
  expect(placed.map((p) => [p.id, p.column, p.row])).toEqual([["a", 0, 0], ["b", 1, 0], ["c", 3, 0]]);
});

it("of two saved on one place, the earlier keeps it and the later goes to the free place nearest it", () => {
  const placed = settle([{ id: "a", size: "small", column: 2, row: 1 }, { id: "b", size: "small", column: 2, row: 1 }], 5);
  expect(placed[0]).toMatchObject({ column: 2, row: 1 });
  expect(placed[1]).toMatchObject({ column: 2, row: 0 });
});

it("a wide widget saved past the last column is held inside the grid", () => {
  expect(settle([{ id: "a", size: "medium", column: 4, row: 0 }], 5)[0]).toMatchObject({ column: 3, row: 0 });
});

it("a widget moved to an empty cell goes exactly there and the others stay put", () => {
  const board = [{ id: "a", size: "small", column: 0, row: 0 }, { id: "b", size: "small", column: 1, row: 0 }];
  expect(at(moveTo(board, "a", { column: 4, row: 3 }, 5))).toEqual({ a: [4, 3], b: [1, 0] });
});

it("a widget moved onto another of its size swaps with it", () => {
  const board = [{ id: "a", size: "small", column: 0, row: 0 }, { id: "b", size: "small", column: 3, row: 2 }];
  expect(at(moveTo(board, "a", { column: 3, row: 2 }, 5))).toEqual({ a: [3, 2], b: [0, 0] });
});

it("a widget it covers that cannot fit where it came from goes to the free place nearest its own", () => {
  const board = [{ id: "s", size: "small", column: 0, row: 0 }, { id: "l", size: "large", column: 2, row: 0 }];
  const moved = moveTo(board, "s", { column: 2, row: 0 }, 5);
  expect(moved.find((w) => w.id === "s")).toMatchObject({ column: 2, row: 0 });
  noOverlap(settle(moved, 5), 5);
  expect(moved.find((w) => w.id === "l")).not.toMatchObject({ column: 2, row: 0 });
});

it("growing a widget pushes the one beside it to the nearest free place, and the grown one stays", () => {
  const board = [{ id: "a", size: "small", column: 0, row: 0 }, { id: "b", size: "small", column: 1, row: 0 }];
  const moved = moveTo(board, "a", { size: "medium" }, 5);
  expect(moved[0]).toEqual({ id: "a", size: "medium", column: 0, row: 0 });
  expect(moved[1]).toMatchObject({ column: 2, row: 0 });
});

it("a widget added at a cell goes there; with no cell, to the first free place", () => {
  const board = [{ id: "a", size: "small", column: 0, row: 0 }];
  expect(at(addAt(board, { id: "b", size: "small" }, { column: 2, row: 3 }, 5))).toEqual({ a: [0, 0], b: [2, 3] });
  expect(at(addAt(board, { id: "b", size: "small" }, undefined, 5))).toEqual({ a: [0, 0], b: [1, 0] });
});

it("any move, resize or add leaves every widget once, inside the columns, and overlapping none", () => {
  const size = fc.constantFrom("small", "medium", "large");
  const widget = fc.record({ size, column: fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }), row: fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }) });
  fc.assert(fc.property(fc.array(widget, { maxLength: 14 }), fc.nat(), fc.integer({ min: 0, max: 6 }), fc.integer({ min: 0, max: 6 }), size,
    (raw, pick, column, row, newSize) => {
      const widgets = raw.map((w, i) => ({ id: `w${i}`, ...w }));
      noOverlap(settle(widgets, 5), 5);
      if (widgets.length === 0) return;
      const id = widgets[pick % widgets.length]!.id;
      const moved = moveTo(widgets, id, { column, row, size: newSize }, 5);
      expect(moved.map((w) => w.id)).toEqual(widgets.map((w) => w.id));
      const placed = settle(moved, 5);
      noOverlap(placed, 5);
      // Settled again, nothing moves: what is saved is what is drawn.
      expect(placed.map((p) => [p.column, p.row])).toEqual(moved.map((w) => [w.column, w.row]));
      noOverlap(settle(addAt(widgets, { id: "new", size: newSize }, { column: Math.min(column, 4), row }, 5), 5), 5);
    }));
});
