import { expect, it } from "vitest";
import { barFrom, loadWindowStyle, OVERLAY_BAR, overlayColors, titleBarFor, useToolbarWindowSafely } from "./window-chrome";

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

it("macOS keeps its lights; Windows and Linux get Electron's buttons over the bar, coloured for the theme", () => {
  expect(titleBarFor("darwin", true)).toEqual({ titleBarStyle: "hidden", trafficLightPosition: { x: 18, y: 19 } });
  for (const platform of ["win32", "linux"]) {
    expect(titleBarFor(platform, true)).toEqual({ titleBarStyle: "hidden", titleBarOverlay: { color: "#0b0b0b", symbolColor: "#ececec", height: 51 } });
    expect(titleBarFor(platform, false)).toEqual({ titleBarStyle: "hidden", titleBarOverlay: { color: "#ffffff", symbolColor: "#0c0c0c", height: 51 } });
  }
});

it("off macOS the bar's content starts 16 px in and stops short of the window's buttons", () => {
  expect(OVERLAY_BAR).toEqual({ barHeight: 52, inset: 16, end: 144 });
  expect(overlayColors(true).color).toBe("#0b0b0b");
});
