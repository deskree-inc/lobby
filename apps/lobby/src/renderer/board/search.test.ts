import { expect, it } from "vitest";
import { matches } from "./microapps-view";

const clock = { name: "Clock", description: "The time, in one cell." };

it("a query matches the name or the description in any letter case", () => {
  expect(matches(clock, "clo")).toBe(true);
  expect(matches(clock, "ONE CELL")).toBe(true);
  expect(matches(clock, "calendar")).toBe(false);
});

it("leading and trailing spaces are ignored", () => {
  expect(matches(clock, "  clock  ")).toBe(true);
});

it("a query of regular-expression characters such as .* or ( is searched as plain text and does not throw", () => {
  expect(matches(clock, ".*")).toBe(false);
  expect(matches(clock, "(")).toBe(false);
  expect(matches({ name: "a(b", description: "" }, "(")).toBe(true);
});

it("an empty query matches every microapp", () => {
  expect(matches(clock, "")).toBe(true);
  expect(matches(clock, "   ")).toBe(true);
});
