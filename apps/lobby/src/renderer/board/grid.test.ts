import fc from "fast-check";
import { expect, it } from "vitest";
import { arranged, cellAt, cellsFor, emptyCells, fitting, movedToCell, movesBetween, orderIndexAt, place, rowsUsed, spread, swapped, targetAt } from "./grid";

it("small is one cell, medium two side by side, large two by two", () => {
  expect(cellsFor("small", 7)).toEqual({ columns: 1, rows: 1 });
  expect(cellsFor("medium", 7)).toEqual({ columns: 2, rows: 1 });
  expect(cellsFor("large", 7)).toEqual({ columns: 2, rows: 2 });
});

it("a wide widget in a one-column window is one column wide", () => {
  expect(cellsFor("medium", 1)).toEqual({ columns: 1, rows: 1 });
  expect(cellsFor("large", 1)).toEqual({ columns: 1, rows: 2 });
});

it("the window of 1220 by 748 holds 4 rows of 152 px cells under its bar and top padding", () => {
  expect(fitting(748 - 52 - 24 - 16, 152, 12)).toBe(4);
});

it("widgets keep their order and each takes the first free place that fits", () => {
  const placed = place([{ id: "a", size: "large" }, { id: "b", size: "small" }, { id: "c", size: "medium" }, { id: "d", size: "small" }], 4);
  expect(placed).toEqual([
    { id: "a", column: 0, row: 0, columns: 2, rows: 2 },
    { id: "b", column: 2, row: 0, columns: 1, rows: 1 },
    { id: "c", column: 2, row: 1, columns: 2, rows: 1 },
    { id: "d", column: 3, row: 0, columns: 1, rows: 1 },
  ]);
  expect(rowsUsed(placed)).toBe(2);
  expect(emptyCells(placed, 4, 3)).toEqual([0, 1, 2, 3].map((column) => ({ column, row: 2 })));
});

it("place never overlaps two widgets, keeps every one inside the columns and leaves none out", () => {
  const widget = fc.record({ id: fc.uuid(), size: fc.constantFrom("small", "medium", "large") });
  fc.assert(fc.property(fc.array(widget, { maxLength: 20 }), fc.integer({ min: 1, max: 9 }), (widgets, columns) => {
    const placed = place(widgets, columns);
    expect(placed.map((p) => p.id)).toEqual(widgets.map((w) => w.id));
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
  }));
});

it("dropping on another widget swaps the two and leaves the rest in place", () => {
  const order = ["a", "b", "c", "d"].map((id) => ({ id, size: "small" }));
  expect(swapped(order, "a", "c").map((w) => w.id)).toEqual(["c", "b", "a", "d"]);
  expect(swapped(order, "d", "b").map((w) => w.id)).toEqual(["a", "d", "c", "b"]);
});

it("dropping on an empty cell puts the widget after every widget that starts before that cell", () => {
  const order = ["a", "b", "c"].map((id) => ({ id, size: "small" }));
  expect(movedToCell(order, "a", 4, 0, 5).map((w) => w.id)).toEqual(["b", "c", "a"]);
  expect(movedToCell(order, "c", 0, 0, 5).map((w) => w.id)).toEqual(["c", "a", "b"]);
});

it("movesBetween gives the move_widget calls that turn one order into the other", () => {
  const apply = (from: string[], moves: { id: string; index: number }[]) => {
    const now = [...from];
    for (const { id, index } of moves) {
      now.splice(now.indexOf(id), 1);
      now.splice(index, 0, id);
    }
    return now;
  };
  fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 30 }), { maxLength: 12 }), fc.nat(), (ids, seed) => {
    const from = ids.map(String);
    const to = [...from].sort((x, y) => ((Number(x) * 7919 + seed) % 31) - ((Number(y) * 7919 + seed) % 31));
    expect(apply(from, movesBetween(from, to))).toEqual(to);
  }));
  expect(movesBetween(["a", "b", "c"], ["c", "b", "a"])).toHaveLength(2);
});

// The case reported: a single cell dragged leftwards across a 2-cell widget and a 4-cell widget in row one.
it("dragging a small widget left across a wide and a large widget gives one answer per widget, never alternating", () => {
  const base = [{ id: "date", size: "medium" }, { id: "month", size: "large" }, { id: "clock", size: "small" }];
  const at = place(base, 5);
  const path = [4, 3, 2, 1, 0].map((column) => arranged(base, "clock", targetAt(at, "clock", column, 0), 5).map((w) => w.id).join(","));
  expect(path).toEqual([
    "date,month,clock",       // its own cell
    "date,clock,month",       // over the large widget: they swap
    "date,clock,month",       // still over it: the same answer
    "clock,month,date",       // over the wide widget: they swap, and the large one goes back
    "clock,month,date",
  ]);
});

it("the answer for a cell is the same however the pointer got there", () => {
  const widget = fc.record({ id: fc.uuid(), size: fc.constantFrom("small", "medium", "large") });
  fc.assert(fc.property(fc.uniqueArray(widget, { minLength: 1, maxLength: 10, selector: (w) => w.id }), fc.nat(), fc.array(fc.tuple(fc.nat(4), fc.nat(5)), { minLength: 1, maxLength: 12 }),
    (base, pick, path) => {
      const id = base[pick % base.length]!.id;
      const at = place(base, 5);
      const answers = new Map<string, string>();
      for (const [column, row] of path) {
        const answer = arranged(base, id, targetAt(at, id, column, row), 5).map((w) => w.id).join(",");
        const key = `${column},${row}`;
        if (answers.has(key)) expect(answer).toBe(answers.get(key));
        answers.set(key, answer);
      }
    }));
});

it("every answer keeps every widget once, fits the columns and overlaps nothing", () => {
  const widget = fc.record({ id: fc.uuid(), size: fc.constantFrom("small", "medium", "large") });
  fc.assert(fc.property(fc.uniqueArray(widget, { minLength: 1, maxLength: 10, selector: (w) => w.id }), fc.nat(), fc.nat(4), fc.nat(6),
    (base, pick, column, row) => {
      const id = base[pick % base.length]!.id;
      const next = arranged(base, id, targetAt(place(base, 5), id, column, row), 5);
      expect([...next].map((w) => w.id).sort()).toEqual(base.map((w) => w.id).sort());
      const seen = new Set<string>();
      for (const p of place(next, 5)) {
        expect(p.column + p.columns).toBeLessThanOrEqual(5);
        for (let r = p.row; r < p.row + p.rows; r++) for (let c = p.column; c < p.column + p.columns; c++) {
          expect(seen.has(`${c},${r}`)).toBe(false);
          seen.add(`${c},${r}`);
        }
      }
    }));
});

it("over its own place, or over any cell of a wide widget it covers, a widget answers with the order at pick-up", () => {
  const base = [{ id: "a", size: "large" }, { id: "b", size: "small" }];
  const at = place(base, 5);
  for (const [column, row] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    expect(arranged(base, "a", targetAt(at, "a", column, row), 5)).toBe(base);
  }
});

it("a large widget dropped on the last column, where it cannot fit, still lands whole inside the grid", () => {
  const base = [{ id: "a", size: "small" }, { id: "big", size: "large" }];
  const next = arranged(base, "big", { kind: "cell", column: 4, row: 0 }, 5);
  const big = place(next, 5).find((p) => p.id === "big")!;
  expect(big.column + big.columns).toBeLessThanOrEqual(5);
});

it("a cell's place in the order comes after every widget that starts before it", () => {
  const at = place([{ id: "a", size: "large" }, { id: "b", size: "small" }, { id: "c", size: "small" }], 5);
  expect(orderIndexAt(at, 0, 0)).toBe(0);
  expect(orderIndexAt(at, 4, 0)).toBe(3);
  expect(orderIndexAt(at, 0, 2)).toBe(3);
});

it("a point in the gap between two cells belongs to the nearer one, and the column stays inside the grid", () => {
  expect(cellAt(0, 0, 152, 12, 5)).toEqual({ column: 0, row: 0 });
  expect(cellAt(157, 10, 152, 12, 5)).toEqual({ column: 0, row: 0 });
  expect(cellAt(158, 10, 152, 12, 5)).toEqual({ column: 1, row: 0 });
  expect(cellAt(5000, 170, 152, 12, 5)).toEqual({ column: 4, row: 1 });
  expect(cellAt(-40, -40, 152, 12, 5)).toEqual({ column: 0, row: 0 });
});

it("spread keeps entries Home does not draw where they are and fills the rest in the arranged order", () => {
  expect(spread(["ghost", "a", "b", "c"], ["a", "c", "b"])).toEqual(["ghost", "a", "c", "b"]);
  expect(spread(["a", "ghost", "b"], ["b", "a"])).toEqual(["b", "ghost", "a"]);
  const moves = movesBetween(["ghost", "a", "b", "c"], spread(["ghost", "a", "b", "c"], ["a", "c", "b"]));
  expect(moves).toEqual([{ id: "c", index: 2 }]);
});
