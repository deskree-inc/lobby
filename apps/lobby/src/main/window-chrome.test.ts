import { expect, it } from "vitest";
import { barFrom, loadWindowStyle } from "./window-chrome";

it("the bar is twice the lights' middle and its content starts 10 px past them", () => {
  expect(barFrom({ lightsLeft: 20, lightsTop: 19, lightsCenterY: 26, lightsRight: 76.4 })).toEqual({ barHeight: 52, inset: 86 });
});

it("without the add-on the bar is 52 px with content 80 px in", () => {
  expect(barFrom(null)).toEqual({ barHeight: 52, inset: 80 });
});

it("no add-on is loaded off macOS, and a missing one is no error", () => {
  expect(loadWindowStyle("/nowhere", "linux")).toBeNull();
  expect(loadWindowStyle("/nowhere", "darwin")).toBeNull();
});
