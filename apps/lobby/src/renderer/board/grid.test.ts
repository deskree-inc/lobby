import { expect, it } from "vitest";
import { cellAt, fitting } from "./grid";

it("the window of 1220 by 748 holds 4 rows of 152 px cells under its bar and top padding", () => {
  expect(fitting(748 - 52 - 24 - 16, 152, 12)).toBe(4);
});

it("a point in the gap between two cells belongs to the nearer one, and the column stays inside the grid", () => {
  expect(cellAt(0, 0, 152, 12, 5)).toEqual({ column: 0, row: 0 });
  expect(cellAt(157, 10, 152, 12, 5)).toEqual({ column: 0, row: 0 });
  expect(cellAt(158, 10, 152, 12, 5)).toEqual({ column: 1, row: 0 });
  expect(cellAt(5000, 170, 152, 12, 5)).toEqual({ column: 4, row: 1 });
  expect(cellAt(-40, -40, 152, 12, 5)).toEqual({ column: 0, row: 0 });
});
