// Where the computers of a desk sit (ADR 0095): each on a square of a grid, the one with the mouse and keyboard at
// 0, 0, x growing to the right and y growing down. Two computers whose squares share a side meet at that side.
export type Side = "left" | "right" | "up" | "down";
export interface Place { x: number; y: number }

export const SIDES: readonly Side[] = ["left", "right", "up", "down"];
export const REACH = 8;                                        // the furthest a computer may sit from the middle, in squares
const STEP: Record<Side, Place> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, up: { x: 0, y: -1 }, down: { x: 0, y: 1 } };
const ACROSS: Record<Side, Side> = { left: "right", right: "left", up: "down", down: "up" };

export const across = (side: Side): Side => ACROSS[side];
export const isSide = (value: unknown): value is Side => typeof value === "string" && (SIDES as readonly string[]).includes(value);
const same = (a: Place, b: Place) => a.x === b.x && a.y === b.y;

export function isPlace(value: unknown): value is Place {
  if (typeof value !== "object" || value === null) return false;
  const { x, y } = value as Record<string, unknown>;
  return Number.isInteger(x) && Number.isInteger(y) && Math.abs(x as number) <= REACH && Math.abs(y as number) <= REACH;
}

// Who sits on the other side of `from`'s side, among those given.
export function neighbour<T extends { at: Place }>(from: Place, side: Side, all: readonly T[]): T | undefined {
  const to = { x: from.x + STEP[side].x, y: from.y + STEP[side].y };
  return all.find((c) => same(c.at, to));
}

// The first free square for a new computer: to the right first, then left, up, down, and further out the same way.
export function freePlace(taken: readonly Place[]): Place | undefined {
  for (let d = 1; d <= REACH; d += 1) {
    for (const side of ["right", "left", "up", "down"] as const) {
      const at = { x: STEP[side].x * d, y: STEP[side].y * d };
      if (!taken.some((t) => same(t, at))) return at;
    }
  }
  return undefined;
}
