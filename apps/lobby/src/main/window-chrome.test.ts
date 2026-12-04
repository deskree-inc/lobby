import { expect, it } from "vitest";
import { barFrom, loadWindowStyle, useToolbarWindowSafely } from "./window-chrome";

it("the bar is twice the lights' middle and its content starts 16 px past them", () => {
  expect(barFrom({ lightsLeft: 20, lightsTop: 19, lightsCenterY: 26, lightsRight: 76.4 })).toEqual({ barHeight: 52, inset: 92 });
});

it("without the add-on the bar is 52 px with content 86 px in", () => {
  expect(barFrom(null)).toEqual({ barHeight: 52, inset: 86 });
});

it("no add-on is loaded off macOS, and a missing one is no error", () => {
  expect(loadWindowStyle("/nowhere", "linux")).toBeNull();
  expect(loadWindowStyle("/nowhere", "darwin")).toBeNull();
});

it("a native call that throws is the same as no add-on, and the window still opens", () => {
  const throws = { useToolbarWindow: () => { throw new TypeError("useToolbarWindow: pass win.getNativeWindowHandle()"); } };
  expect(useToolbarWindowSafely(throws, () => Buffer.alloc(8))).toBeNull();
  // Reading the handle can fail too.
  const works = { useToolbarWindow: () => ({ lightsLeft: 20, lightsTop: 19, lightsCenterY: 26, lightsRight: 76 }) };
  expect(useToolbarWindowSafely(works, () => { throw new Error("destroyed"); })).toBeNull();
  expect(barFrom(useToolbarWindowSafely(throws, () => Buffer.alloc(8)))).toEqual({ barHeight: 52, inset: 86 });
});

it("a working add-on gives the lights, and none or an unreadable one gives null", () => {
  const lights = { lightsLeft: 20, lightsTop: 19, lightsCenterY: 26, lightsRight: 76 };
  expect(useToolbarWindowSafely({ useToolbarWindow: () => lights }, () => Buffer.alloc(8))).toEqual(lights);
  expect(useToolbarWindowSafely({ useToolbarWindow: () => undefined }, () => Buffer.alloc(8))).toBeNull();
  expect(useToolbarWindowSafely(null, () => Buffer.alloc(8))).toBeNull();
});
