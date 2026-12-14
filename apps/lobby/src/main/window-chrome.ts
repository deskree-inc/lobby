// The window's title bar, built like the IDE's (ADR 0028). native/window-style gives the window the type Safari
// uses, so macOS draws that type's corners and places the traffic lights; the board sizes its bar from where they
// landed. Without the add-on (not built, or not macOS) the window keeps Electron's hidden title bar and these defaults.
import { createRequire } from "node:module";
import { join } from "node:path";

export interface Lights { lightsLeft: number; lightsTop: number; lightsCenterY: number; lightsRight: number }
export interface BarChrome { barHeight: number; inset: number }
export interface WindowStyle {
  useToolbarWindow(handle: Buffer): Lights | undefined;   // undefined when it cannot read the lights
  // "touch", "lift", "glide" or "glide-end", as the fingers of a two-finger scroll land and lift and macOS's glide
  // starts and ends, anywhere in Lobby (ADR 0059). An add-on built before it has none.
  watchScrollPhases?(cb: (phase: string) => void): void;
}

// Electron's hidden title bar, with the lights where the fallback puts them.
export const FALLBACK_LIGHTS = { x: 18, y: 19 } as const;
const FALLBACK: BarChrome = { barHeight: 52, inset: 86 };

// The bar is twice the lights' middle (the IDE's rule), and its content starts 16 px past them: ADR 0029; 0028 said 10, the
// product owner asked for more room before the Home tab on 2026-12-03.
export function barFrom(lights: Lights | null): BarChrome {
  if (!lights) return FALLBACK;
  return { barHeight: Math.round(lights.lightsCenterY * 2), inset: Math.round(lights.lightsRight + 16) };
}

export function loadWindowStyle(appDir: string, platform: string): WindowStyle | null {
  if (platform !== "darwin") return null;
  try {
    return createRequire(join(appDir, "package.json"))(join(appDir, "native/window-style/build/Release/window_style.node")) as WindowStyle;
  } catch {
    return null;
  }
}

// The add-on throws a TypeError when the window handle is not a usable buffer, and a native call can fail in other
// ways. None of that may stop the window from opening: a failed call is the same as no add-on, so the fallback
// bar and inset apply.
export function useToolbarWindowSafely(style: WindowStyle | null, handle: () => Buffer): Lights | null {
  if (!style) return null;
  try {
    return style.useToolbarWindow(handle()) ?? null;
  } catch {
    return null;
  }
}
