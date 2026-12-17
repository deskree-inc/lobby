import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGeneral, type GeneralSettings } from "./general";
import { expectMode } from "../../test/mode";

// These need what Windows does not have (ADR 0070): a save made to fail by chmod, a FIFO, a file name Windows refuses,
// a relative path to another drive, or an executable script.
const POSIX_ONLY = process.platform === "win32";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lobby-general-"));
});

afterEach(() => {
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

const file = () => join(dir, "general.json");
const DEFAULTS: GeneralSettings = { openAtLogin: false, menuBar: false, sound: true, dockBadge: true, theme: "system", githubLogin: false };

// A fake system and a waiting count the test moves by hand.
function make(start = 0) {
  const system = { setLoginItem: vi.fn(), setBadge: vi.fn(), playSound: vi.fn(), setThemeSource: vi.fn(), setMenuBar: vi.fn() };
  const listeners = new Set<(n: number) => void>();
  let count = start;
  const general = createGeneral({
    dir, system,
    waiting: () => count,
    onWaiting: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  });
  const wait = (n: number) => {
    count = n;
    for (const cb of listeners) cb(n);
  };
  return { general, system, wait };
}

describe("general settings", () => {
  it("the defaults are open at login off, the menu bar off, sound on, the badge on and theme system", () => {
    const { general, system } = make();
    expect(general.get()).toEqual(DEFAULTS);
    expect(system.setThemeSource).toHaveBeenCalledExactlyOnceWith("system");
    expect(system.setLoginItem).not.toHaveBeenCalled();
    expect(system.playSound).not.toHaveBeenCalled();
    // Creating it writes nothing.
    expect(existsSync(file())).toBe(false);

    // A broken file, or a field of the wrong type or value, gives the defaults for what it got wrong; Lobby starts.
    for (const content of ["not json", "[]", "null", "\"dark\""]) {
      writeFileSync(file(), content);
      expect(make().general.get(), content).toEqual(DEFAULTS);
    }
    writeFileSync(file(), JSON.stringify({ openAtLogin: "yes", menuBar: true, sound: 0, dockBadge: false, theme: "Dark", githubLogin: "yes", extra: 1 }));
    expect(make().general.get()).toEqual({ ...DEFAULTS, menuBar: true, dockBadge: false });
    writeFileSync(file(), JSON.stringify({ githubLogin: 1 }));
    expect(make().general.get()).toEqual(DEFAULTS);
  });

  it("a change is saved and read back after a restart", () => {
    const { general, system } = make();
    const chosen: GeneralSettings = { openAtLogin: true, menuBar: true, sound: false, dockBadge: false, theme: "light", githubLogin: true };
    expect(general.set(chosen)).toEqual({ ok: true, settings: chosen });
    expect(general.get()).toEqual(chosen);
    expect(system.setThemeSource).toHaveBeenLastCalledWith("light");
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual(chosen);
    expectMode(statSync(file()), 0o600);
    // No temp file is left beside it.
    expect(readdirSync(dir)).toEqual(["general.json"]);

    const again = make();
    expect(again.general.get()).toEqual(chosen);
    expect(again.system.setThemeSource).toHaveBeenCalledExactlyOnceWith("light");

    // A part changes only what it names; an empty change is the settings as they are, and writes nothing.
    expect(again.general.set({ theme: "dark" })).toEqual({ ok: true, settings: { ...chosen, theme: "dark" } });
    const saved = readFileSync(file(), "utf8");
    expect(again.general.set({})).toEqual({ ok: true, settings: { ...chosen, theme: "dark" } });
    expect(readFileSync(file(), "utf8")).toBe(saved);
    expect(make().general.get()).toEqual({ ...chosen, theme: "dark" });
  });

  it("Use my GitHub login is saved on its own, read back after a restart, and reaches nothing in the system", () => {
    const { general, system } = make();
    vi.clearAllMocks();
    expect(general.set({ githubLogin: true })).toEqual({ ok: true, settings: { ...DEFAULTS, githubLogin: true } });
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ ...DEFAULTS, githubLogin: true });
    for (const fn of Object.values(system)) expect(fn).not.toHaveBeenCalled();
    expect(make().general.get().githubLogin).toBe(true);
    expect(general.set({ githubLogin: false }).ok).toBe(true);
    expect(make().general.get()).toEqual(DEFAULTS);
  });

  it("switching open at login on and off calls setLoginItem, and nothing else is registered with the system", () => {
    const { general, system } = make();
    expect(system.setLoginItem).not.toHaveBeenCalled();
    general.set({ sound: false, menuBar: true, dockBadge: false, theme: "dark" });
    expect(system.setLoginItem).not.toHaveBeenCalled();
    general.set({ openAtLogin: true });
    expect(system.setLoginItem).toHaveBeenCalledExactlyOnceWith(true);
    // The same value again changes nothing.
    general.set({ openAtLogin: true });
    expect(system.setLoginItem).toHaveBeenCalledTimes(1);
    general.set({ openAtLogin: false });
    expect(system.setLoginItem).toHaveBeenCalledTimes(2);
    expect(system.setLoginItem).toHaveBeenLastCalledWith(false);

    // A restart with it saved on registers nothing: only the person's switch does.
    general.set({ openAtLogin: true });
    expect(make().system.setLoginItem).not.toHaveBeenCalled();
    expect(system.playSound).not.toHaveBeenCalled();
  });

  it.skipIf(POSIX_ONLY)("switching the menu bar on and off calls setMenuBar, and the saved value is applied at start", () => {
    const { general, system } = make();
    expect(system.setMenuBar).toHaveBeenCalledExactlyOnceWith(false);
    general.set({ menuBar: true });
    expect(system.setMenuBar).toHaveBeenCalledTimes(2);
    expect(system.setMenuBar).toHaveBeenLastCalledWith(true);
    // The same value again, or a change to another setting, calls nothing.
    general.set({ menuBar: true });
    general.set({ sound: false, theme: "dark" });
    expect(system.setMenuBar).toHaveBeenCalledTimes(2);

    // A restart applies the saved value once.
    expect(make().system.setMenuBar).toHaveBeenCalledExactlyOnceWith(true);

    general.set({ menuBar: false });
    expect(system.setMenuBar).toHaveBeenCalledTimes(3);
    expect(system.setMenuBar).toHaveBeenLastCalledWith(false);

    // A change that is not saved calls nothing.
    chmodSync(dir, 0o500);
    expect(general.set({ menuBar: true }).ok).toBe(false);
    expect(system.setMenuBar).toHaveBeenCalledTimes(3);
  });

  it("the badge shows the waiting count, and is empty at zero or with the badge off", () => {
    const { general, system, wait } = make(2);
    expect(system.setBadge).toHaveBeenLastCalledWith("2");
    wait(3);
    expect(system.setBadge).toHaveBeenLastCalledWith("3");
    wait(0);
    expect(system.setBadge).toHaveBeenLastCalledWith("");
    wait(1);
    expect(system.setBadge).toHaveBeenLastCalledWith("1");

    general.set({ dockBadge: false });
    expect(system.setBadge).toHaveBeenLastCalledWith("");
    wait(4);
    expect(system.setBadge).toHaveBeenLastCalledWith("");
    general.set({ dockBadge: true });
    expect(system.setBadge).toHaveBeenLastCalledWith("4");

    // At zero from the start it is empty.
    expect(make(0).system.setBadge).toHaveBeenCalledExactlyOnceWith("");
  });

  it("a sound plays once when the count goes up, never when it goes down, and never with sound off", () => {
    // Waiting sessions present at start are not a rise.
    const { general, system, wait } = make(3);
    expect(system.playSound).not.toHaveBeenCalled();
    wait(4);
    expect(system.playSound).toHaveBeenCalledTimes(1);
    wait(4);
    wait(2);
    expect(system.playSound).toHaveBeenCalledTimes(1);
    wait(3);
    expect(system.playSound).toHaveBeenCalledTimes(2);

    general.set({ sound: false });
    wait(5);
    expect(system.playSound).toHaveBeenCalledTimes(2);
    // The count it rose to while off is where the next rise is measured from.
    general.set({ sound: true });
    wait(5);
    expect(system.playSound).toHaveBeenCalledTimes(2);
    wait(6);
    expect(system.playSound).toHaveBeenCalledTimes(3);
  });

  it.skipIf(POSIX_ONLY)("an unknown field or a value of the wrong type is refused and nothing is saved", () => {
    const { general, system } = make();
    general.set({ menuBar: true });
    const saved = readFileSync(file(), "utf8");
    const before = general.get();
    vi.clearAllMocks();

    const refused: unknown[] = [
      null, undefined, "light", 1, true, ["theme"],
      { volume: 3 }, { menuBar: true, extra: 1 }, { __proto__: { sound: false }, colour: "red" },
      { openAtLogin: "true" }, { menuBar: 1 }, { sound: null }, { dockBadge: undefined },
      { githubLogin: "true" }, { githubLogin: 1 }, { githubLogin: null }, { menuBar: false, githubLogin: "on" },
      { theme: "Dark" }, { theme: "blue" }, { theme: 1 }, { sound: false, theme: "sepia" },
    ];
    for (const patch of refused) {
      const answer = general.set(patch as Partial<GeneralSettings>);
      expect(answer.ok, JSON.stringify(patch)).toBe(false);
      expect(answer).toEqual({ ok: false, reason: expect.any(String) });
    }
    expect(general.get()).toEqual(before);
    expect(readFileSync(file(), "utf8")).toBe(saved);
    for (const fn of Object.values(system)) expect(fn).not.toHaveBeenCalled();

    // A write that fails is refused too, and changes nothing.
    chmodSync(dir, 0o500);
    const answer = general.set({ theme: "light", openAtLogin: true });
    expect(answer).toEqual({ ok: false, reason: "The general settings could not be saved." });
    expect(general.get()).toEqual(before);
    expect(readFileSync(file(), "utf8")).toBe(saved);
    for (const fn of Object.values(system)) expect(fn).not.toHaveBeenCalled();
  });
});
