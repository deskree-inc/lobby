import { describe, expect, it } from "vitest";
import { loginItemArgs, shortcutArgs, squirrelStep, updateExeOf } from "./squirrel";

const EXE = "C:\\Users\\someone\\AppData\\Local\\Lobby\\app-0.1.4\\Lobby.exe";
const UPDATE = "C:\\Users\\someone\\AppData\\Local\\Lobby\\Update.exe";

describe("Squirrel's steps", () => {
  it("install and update make the shortcuts, uninstall takes everything away, an old copy quits", () => {
    expect(squirrelStep([EXE, "--squirrel-install", "0.1.4"])).toEqual({ kind: "shortcuts" });
    expect(squirrelStep([EXE, "--squirrel-updated", "0.1.5"])).toEqual({ kind: "shortcuts" });
    expect(squirrelStep([EXE, "--squirrel-uninstall", "0.1.4"])).toEqual({ kind: "uninstall" });
    expect(squirrelStep([EXE, "--squirrel-obsolete", "0.1.4"])).toEqual({ kind: "quit" });
  });

  it("an ordinary start, the first one after installing and a lobby: link are not a step", () => {
    expect(squirrelStep([EXE])).toBeUndefined();
    expect(squirrelStep([EXE, "--squirrel-firstrun"])).toBeUndefined();
    expect(squirrelStep([EXE, "lobby://join?x=1"])).toBeUndefined();
    // The program's own path is never read as a switch.
    expect(squirrelStep(["--squirrel-install"])).toBeUndefined();
  });

  it("gives Update.exe the shortcut and login item arguments Squirrel documents", () => {
    expect(shortcutArgs("shortcuts")).toEqual(["--createShortcut=Lobby.exe"]);
    expect(shortcutArgs("uninstall")).toEqual(["--removeShortcut=Lobby.exe"]);
    expect(loginItemArgs()).toEqual(["--processStart", '"Lobby.exe"']);
  });
});

describe("finding Update.exe", () => {
  const only = (path: string) => (p: string) => p === path;

  it("is one folder above the app-<version> folder of an installed Lobby", () => {
    expect(updateExeOf(EXE, only(UPDATE))).toBe(UPDATE);
    expect(updateExeOf(EXE.replace("app-0.1.4", "app-0.2.0-beta.1"), only(UPDATE))).toBe(UPDATE);
  });

  it("is not there for an unzipped copy, a missing Update.exe, another program or a run from source", () => {
    expect(updateExeOf("C:\\Users\\someone\\Downloads\\Lobby-win32-x64\\Lobby.exe", () => true)).toBeUndefined();
    expect(updateExeOf(EXE, () => false)).toBeUndefined();
    expect(updateExeOf(EXE.replace("Lobby.exe", "electron.exe"), () => true)).toBeUndefined();
    expect(updateExeOf("/work/lobby/node_modules/electron/dist/electron", () => true)).toBeUndefined();
  });
});
