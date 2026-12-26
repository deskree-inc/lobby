import { expect, it, vi } from "vitest";
import { agentsHere, createHere, gitHere } from "./community-here";

it("says Lobby's version and which of the three are there", async () => {
  const here = createHere({ version: "0.1.13", chosen: () => "x", agent: async () => ({ chosen: true, any: true }), git: async () => true, gh: async () => false, now: () => 0 });
  expect(await here()).toEqual({ lobby: "0.1.13", agent: true, anyAgent: true, git: true, gh: false });
});

it("a look that fails counts as not there, and never fails the rest", async () => {
  const here = createHere({ version: "0.1.13", chosen: () => "x", agent: () => Promise.reject(new Error("x")), git: async () => true, gh: async () => true, now: () => 0 });
  expect(await here()).toEqual({ lobby: "0.1.13", agent: false, anyAgent: false, git: true, gh: true });
});

it("looks again after a few seconds, so a program just installed is found, and not on every ask", async () => {
  let at = 0;
  let there = false;
  const gh = vi.fn(async () => there);
  const here = createHere({ version: "1.0.0", chosen: () => "x", agent: async () => ({ chosen: true, any: true }), git: async () => true, gh, now: () => at });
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

it("the chosen agent counts only when Lobby can start its program; any other one there is said too", async () => {
  const has = (...ids: string[]) => async (id: string) => ids.includes(id);
  const all = ["claude-code", "codex"];
  expect(await agentsHere("claude-code", all, { starts: has("claude-code"), installed: has() })).toEqual({ chosen: true, any: true });
  expect(await agentsHere("claude-code", all, { starts: has(), installed: has("codex") })).toEqual({ chosen: false, any: true });
  // Its desktop app alone: sessions can be followed, tasks can't be started.
  expect(await agentsHere("claude-code", all, { starts: has(), installed: has("claude-code") })).toEqual({ chosen: false, any: true });
  expect(await agentsHere("claude-code", all, { starts: has(), installed: has() })).toEqual({ chosen: false, any: false });
  // One look failing doesn't hide another agent.
  expect(await agentsHere("claude-code", all, { starts: has(), installed: async (id) => { if (id === "claude-code") throw new Error("x"); return true; } }))
    .toEqual({ chosen: false, any: true });
});

it("looks for no other agent while the chosen one is there", async () => {
  const installed = vi.fn(async () => true);
  await agentsHere("claude-code", ["claude-code", "codex"], { starts: async () => true, installed });
  expect(installed).not.toHaveBeenCalled();
});

it("looks again at once when another agent is chosen, and not again for what was found", async () => {
  let chosen = "claude-code";
  const git = vi.fn(async () => true);
  const gh = vi.fn(async () => false);
  let at = 0;
  const here = createHere({ version: "1.0.0", chosen: () => chosen, agent: async () => ({ chosen: chosen === "codex", any: true }), git, gh, now: () => at });
  expect((await here()).agent).toBe(false);
  chosen = "codex";
  expect((await here()).agent).toBe(true);
  at = 6_000;
  await here();
  expect(git).toHaveBeenCalledTimes(1);
  expect(gh).toHaveBeenCalledTimes(3);
});
