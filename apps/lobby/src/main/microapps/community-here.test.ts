import { expect, it, vi } from "vitest";
import { createHere, gitHere } from "./community-here";

it("says Lobby's version and which of the three are there", async () => {
  const here = createHere({ version: "0.1.13", agent: async () => true, git: async () => true, gh: async () => false, now: () => 0 });
  expect(await here()).toEqual({ lobby: "0.1.13", agent: true, git: true, gh: false });
});

it("a look that fails counts as not there, and never fails the rest", async () => {
  const here = createHere({ version: "0.1.13", agent: () => Promise.reject(new Error("x")), git: async () => true, gh: async () => true, now: () => 0 });
  expect(await here()).toEqual({ lobby: "0.1.13", agent: false, git: true, gh: true });
});

it("looks again after a few seconds, so a program just installed is found, and not on every ask", async () => {
  let at = 0;
  let there = false;
  const gh = vi.fn(async () => there);
  const here = createHere({ version: "1.0.0", agent: async () => true, git: async () => true, gh, now: () => at });
  await Promise.all([here(), here()]);
  at = 1_000;
  await here();
  expect(gh).toHaveBeenCalledTimes(1);
  there = true;
  at = 6_000;
  expect((await here()).gh).toBe(true);
});

it("on macOS, Apple's stand-in at /usr/bin/git counts only with its developer tools, so no installer opens", async () => {
  const there = (...paths: string[]) => async (p: string) => paths.includes(p);
  expect(await gitHere("darwin", async () => "/usr/bin/git", there())).toBe(false);
  expect(await gitHere("darwin", async () => "/usr/bin/git", there("/Library/Developer/CommandLineTools/usr/bin/git"))).toBe(true);
  expect(await gitHere("darwin", async () => "/usr/bin/git", there("/Applications/Xcode.app/Contents/Developer/usr/bin/git"))).toBe(true);
  expect(await gitHere("darwin", async () => "/opt/homebrew/bin/git", there())).toBe(true);
});

it("elsewhere, git is there when its program is found", async () => {
  expect(await gitHere("linux", async () => "/usr/bin/git", async () => false)).toBe(true);
  expect(await gitHere("linux", async () => null, async () => true)).toBe(false);
});
