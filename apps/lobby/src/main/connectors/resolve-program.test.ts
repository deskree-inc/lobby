import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { resolveOnWindows, resolveProgram } from "./resolve-program";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "lobby-resolve-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it("on Windows the PATH is split on ; and claude.exe is found, quoted folder and all", async () => {
  await mkdir(join(dir, "a b"));
  await writeFile(join(dir, "a b", "claude.exe"), "");
  expect(await resolveOnWindows("claude", { PATH: `;relative;"${join(dir, "a b")}"` })).toBe(join(dir, "a b", "claude.exe"));
  expect(await resolveProgram("claude", { Path: join(dir, "a b") }, "win32")).toBe(join(dir, "a b", "claude.exe"));
});

it("on Windows an npm .cmd or .bat shim is never returned, as it can only start through cmd.exe", async () => {
  await writeFile(join(dir, "claude.cmd"), "");
  await writeFile(join(dir, "claude.bat"), "");
  await writeFile(join(dir, "claude"), "");
  expect(await resolveOnWindows("claude", { PATH: dir })).toBeNull();
});

it("on Windows a folder named claude.exe is not a program, and a name that is not plain is refused", async () => {
  await mkdir(join(dir, "claude.exe"));
  expect(await resolveOnWindows("claude", { PATH: dir })).toBeNull();
  expect(await resolveProgram("..\\claude", { PATH: dir }, "win32")).toBeNull();
});
