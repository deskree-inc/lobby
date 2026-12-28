import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { claudeProgram, resolveOnWindows, resolveProgram } from "./resolve-program";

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

it("on Windows Claude Code is also found where its installer and npm put it, when the PATH has only a shim or nothing", async () => {
  const env = { PATH: join(dir, "npm"), APPDATA: dir, USERPROFILE: join(dir, "home") };
  await mkdir(join(dir, "npm"));
  await writeFile(join(dir, "npm", "claude.cmd"), "");
  expect(await claudeProgram(env, "win32")).toBeNull();
  const npm = join(dir, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin");
  await mkdir(npm, { recursive: true });
  await writeFile(join(npm, "claude.exe"), "", { mode: 0o755 });
  expect(await claudeProgram(env, "win32")).toBe(join(npm, "claude.exe"));
  const own = join(dir, "home", ".local", "bin");
  await mkdir(own, { recursive: true });
  await writeFile(join(own, "claude.exe"), "", { mode: 0o755 });
  expect(await claudeProgram(env, "win32")).toBe(join(own, "claude.exe"));
  // The one on the PATH comes first, and elsewhere only the PATH counts.
  await writeFile(join(dir, "npm", "claude.exe"), "", { mode: 0o755 });
  expect(await claudeProgram(env, "win32")).toBe(join(dir, "npm", "claude.exe"));
  expect(await claudeProgram({ ...env, SHELL: "" }, "linux")).toBeNull();
});
