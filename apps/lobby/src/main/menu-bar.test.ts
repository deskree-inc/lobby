import { describe, expect, it, vi } from "vitest";
import { createMenuBar, type TraySeam } from "./menu-bar";

// A fake tray and a waiting count the test moves by hand.
function make(start = 0) {
  const tray = { show: vi.fn<TraySeam["show"]>(), hide: vi.fn<TraySeam["hide"]>() };
  const openLobby = vi.fn();
  const quit = vi.fn();
  const listeners = new Set<(n: number) => void>();
  let count = start;
  const menuBar = createMenuBar({
    tray, openLobby, quit,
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
  return { menuBar, tray, openLobby, quit, wait };
}

describe("the menu bar icon", () => {
  it("on shows the icon and off hides it", () => {
    const { menuBar, tray } = make();
    // Nothing shows until it is switched on.
    expect(tray.show).not.toHaveBeenCalled();
    expect(tray.hide).not.toHaveBeenCalled();

    menuBar.set(true);
    expect(tray.show).toHaveBeenCalledTimes(1);
    expect(tray.show.mock.lastCall?.[0]).toBe("trayTemplate.png");
    // The same value again changes nothing.
    menuBar.set(true);
    expect(tray.show).toHaveBeenCalledTimes(1);

    menuBar.set(false);
    expect(tray.hide).toHaveBeenCalledTimes(1);
    menuBar.set(false);
    expect(tray.hide).toHaveBeenCalledTimes(1);
    expect(tray.show).toHaveBeenCalledTimes(1);

    menuBar.set(true);
    expect(tray.show).toHaveBeenCalledTimes(2);
  });

  it("the title is the waiting count above zero and empty at zero", () => {
    const { menuBar, tray, wait } = make(2);
    menuBar.set(true);
    expect(tray.show.mock.lastCall?.[1]).toBe("2");
    wait(3);
    expect(tray.show).toHaveBeenCalledTimes(2);
    expect(tray.show.mock.lastCall?.[1]).toBe("3");
    wait(0);
    expect(tray.show.mock.lastCall?.[1]).toBe("");
    wait(12);
    expect(tray.show.mock.lastCall?.[1]).toBe("12");

    // While off, a change of the count shows nothing; switched on again, the icon has the count of now.
    menuBar.set(false);
    const shown = tray.show.mock.calls.length;
    wait(5);
    wait(0);
    expect(tray.show).toHaveBeenCalledTimes(shown);
    wait(1);
    menuBar.set(true);
    expect(tray.show.mock.lastCall?.[1]).toBe("1");

    // At zero from the start it is empty.
    const fromZero = make(0);
    fromZero.menuBar.set(true);
    expect(fromZero.tray.show.mock.lastCall?.[1]).toBe("");
  });

  it("Open Lobby and Quit call their callbacks", () => {
    const { menuBar, tray, openLobby, quit } = make();
    menuBar.set(true);
    const menu = tray.show.mock.lastCall?.[2] ?? [];
    expect(menu.map((item) => item.label)).toEqual(["Open Lobby", "Quit"]);

    menu[0]?.click();
    expect(openLobby).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();
    menu[1]?.click();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(openLobby).toHaveBeenCalledTimes(1);
  });
});
