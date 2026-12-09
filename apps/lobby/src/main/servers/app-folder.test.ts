import { expect, it } from "vitest";
import { appFolderOf } from "./index";

const home = "/Users/someone";

it("a process in an app's own data folder belongs to that app", () => {
  expect(appFolderOf(`${home}/.made-up-app/person`, home)).toBe(`${home}/.made-up-app`);
  expect(appFolderOf(`${home}/.made-up-app`, home)).toBe(`${home}/.made-up-app`);
  expect(appFolderOf(`${home}/.local/share/made-up-app/current`, home)).toBe(`${home}/.local/share/made-up-app`);
  expect(appFolderOf(`${home}/.config/made-up-app`, home)).toBe(`${home}/.config/made-up-app`);
  expect(appFolderOf(`${home}/Library/Application Support/Made Up/run`, home)).toBe(`${home}/Library/Application Support/Made Up`);
});

it("any other folder is no app's", () => {
  expect(appFolderOf(`${home}/code/orbit`, home)).toBeUndefined();
  expect(appFolderOf(`${home}/.local`, home)).toBeUndefined();
  expect(appFolderOf(`${home}/.config`, home)).toBeUndefined();
  expect(appFolderOf(`${home}/Library/Caches/x`, home)).toBeUndefined();
  expect(appFolderOf("/opt/elsewhere/.hidden", home)).toBeUndefined();
  expect(appFolderOf(home, home)).toBeUndefined();
});
