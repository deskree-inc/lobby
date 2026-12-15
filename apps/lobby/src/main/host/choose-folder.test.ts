import { describe, expect, it } from "vitest";
import { chooseFolder, shownPath } from "./choose-folder";

const HOME = "/h/person";

describe("shownPath", () => {
  it("hides the home folder's path behind ~", () => {
    expect(shownPath(HOME, HOME)).toBe("~");
    expect(shownPath(`${HOME}/Projects/app`, HOME)).toBe("~/Projects/app");
  });

  it("gives a folder outside home as it is, a look-alike neighbour included", () => {
    expect(shownPath("/opt/data", HOME)).toBe("/opt/data");
    expect(shownPath("/h/person-two/app", HOME)).toBe("/h/person-two/app");
    expect(shownPath("/h", HOME)).toBe("/h");
  });
});

describe("chooseFolder", () => {
  it("gives the picked folder, or null when the person cancels", async () => {
    expect(await chooseFolder(async () => ({ canceled: false, filePaths: [`${HOME}/a`] }), HOME)).toBe("~/a");
    expect(await chooseFolder(async () => ({ canceled: true, filePaths: [] }), HOME)).toBeNull();
    expect(await chooseFolder(async () => ({ canceled: false, filePaths: [] }), HOME)).toBeNull();
  });
});
