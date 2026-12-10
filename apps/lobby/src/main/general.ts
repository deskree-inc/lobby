// General settings (widget board plan Task 111): open at login, the menu bar, sound, the Dock badge and the theme, in
// general.json in Lobby's folder, mode 0600. Each reaches the system only through the seam index.ts gives, so nothing
// here imports Electron and the tests use a fake. The badge and the sound follow the number of sessions waiting on the
// person, the count the glance shows. Keep in the menu bar is handed to the menu bar icon (Task 112) through the seam.
// Use my GitHub login (issue #320) reaches nothing here: index.ts reads it at each git fetch.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writePrivateSync } from "./private-file";

export type Theme = "system" | "light" | "dark";
export interface GeneralSettings { openAtLogin: boolean; menuBar: boolean; sound: boolean; dockBadge: boolean; theme: Theme; githubLogin: boolean }
export interface SystemSeam {
  setLoginItem(on: boolean): void;   // app.setLoginItemSettings, only in a packaged app
  setBadge(text: string): void;      // app.dock.setBadge; "" clears it
  playSound(): void;                 // shell.beep
  setThemeSource(theme: Theme): void; // nativeTheme.themeSource
  setMenuBar(on: boolean): void;     // the menu bar icon (menu-bar.ts)
}

const FILE = "general.json";
const DEFAULTS: GeneralSettings = { openAtLogin: false, menuBar: false, sound: true, dockBadge: true, theme: "system", githubLogin: false };
const SWITCHES = ["openAtLogin", "menuBar", "sound", "dockBadge", "githubLogin"] as const;
const THEMES: readonly unknown[] = ["system", "light", "dark"] satisfies Theme[];
const KEYS: readonly string[] = [...SWITCHES, "theme"] satisfies (keyof GeneralSettings)[];
const NOT_A_PATCH = "A change to the general settings must be an object.";
const NOT_A_SETTING = "That is not a general setting.";
const NOT_A_SWITCH = "That setting is on or off.";
const NOT_A_THEME = "The theme is System, Light or Dark.";
const NOT_SAVED = "The general settings could not be saved.";

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// A missing, unreadable or broken file gives the defaults, and a field of the wrong type or value gives its own
// default, so Lobby always starts.
function read(dir: string): GeneralSettings {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(dir, FILE), "utf8"));
  } catch {
    return { ...DEFAULTS };
  }
  const settings = { ...DEFAULTS };
  if (!isPlainObject(value)) return settings;
  for (const key of SWITCHES) {
    if (typeof value[key] === "boolean") settings[key] = value[key];
  }
  if (THEMES.includes(value.theme)) settings.theme = value.theme as Theme;
  return settings;
}

function problemOf(patch: unknown): string | undefined {
  if (!isPlainObject(patch)) return NOT_A_PATCH;
  for (const key of Object.keys(patch)) {
    if (!KEYS.includes(key)) return NOT_A_SETTING;
    if (key === "theme" ? !THEMES.includes(patch[key]) : typeof patch[key] !== "boolean") {
      return key === "theme" ? NOT_A_THEME : NOT_A_SWITCH;
    }
  }
  return undefined;
}

export function createGeneral(deps: { dir: string; system: SystemSeam; waiting(): number; onWaiting(cb: (n: number) => void): () => void }): {
  get(): GeneralSettings;
  set(patch: Partial<GeneralSettings>): { ok: true; settings: GeneralSettings } | { ok: false; reason: string };
} {
  const { system } = deps;
  let settings = read(deps.dir);
  let count = deps.waiting();

  const showBadge = () => system.setBadge(settings.dockBadge && count > 0 ? String(count) : "");
  system.setThemeSource(settings.theme);
  system.setMenuBar(settings.menuBar);
  showBadge();
  // A rise plays the sound once; the count present at start is not a rise.
  deps.onWaiting((n) => {
    const rose = n > count;
    count = n;
    if (rose && settings.sound) system.playSound();
    showBadge();
  });

  return {
    get: () => ({ ...settings }),
    set(patch) {
      const problem = problemOf(patch);
      if (problem !== undefined) return { ok: false, reason: problem };
      const given = patch as Record<string, unknown>;
      if (Object.keys(given).length === 0) return { ok: true, settings: { ...settings } };
      const next = { ...settings };
      for (const key of SWITCHES) {
        if (Object.hasOwn(given, key)) next[key] = given[key] as boolean;
      }
      if (Object.hasOwn(given, "theme")) next.theme = given.theme as Theme;
      // Memory and the system change only once the file is written.
      try {
        writePrivateSync(deps.dir, FILE, JSON.stringify(next));
      } catch {
        return { ok: false, reason: NOT_SAVED };
      }
      const before = settings;
      settings = next;
      if (next.openAtLogin !== before.openAtLogin) system.setLoginItem(next.openAtLogin);
      if (next.menuBar !== before.menuBar) system.setMenuBar(next.menuBar);
      if (next.dockBadge !== before.dockBadge) showBadge();
      if (Object.hasOwn(given, "theme")) system.setThemeSource(next.theme);
      return { ok: true, settings: { ...settings } };
    },
  };
}
