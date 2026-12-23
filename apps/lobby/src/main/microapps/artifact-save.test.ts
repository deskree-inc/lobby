import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claudeScript, savedByClaude } from "./artifact-save";

const URL_ = "https://claude.ai/artifact/made-up-release-day";
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "lobby save ")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

// What Claude Code's link carries: the folder it opens in and the request.
const parts = (link: string) => {
  const u = new URL(link);
  const q = u.searchParams.get("q")!;
  return { cwd: u.searchParams.get("cwd")!, q, file: join(u.searchParams.get("cwd")!, /artifact-[0-9a-f]{8}\.html/.exec(q)![0]) };
};
const deps = (open: (link: string) => Promise<void>, waitMs = 5_000) => ({ dir: join(root, "from claude"), platform: "linux" as NodeJS.Platform, program: async (): Promise<string | null> => null, canOpen: () => true, openLink: open,
  openFile: async () => "", pollMs: 40, waitMs });
const read = (path: string) => readFile(path, "utf8");
const on = new AbortController().signal;

it("opens Claude Code with the request written in, and takes the whole page once it is saved", async () => {
  let link = "";
  const open = vi.fn(async (l: string) => {
    link = l;
    const { file } = parts(l);
    // In pieces, the first of them empty.
    setTimeout(() => void writeFile(file, ""), 30);
    setTimeout(() => void appendFile(file, "<p>one"), 100);
    setTimeout(() => void appendFile(file, " two</p>"), 120);
  });
  expect(await savedByClaude(URL_, on, deps(open), read)).toBe("<p>one two</p>");
  expect(link.startsWith("claude-cli://open?")).toBe(true);
  expect(parts(link).q).toContain(URL_);
  expect(existsSync(parts(link).file)).toBe(false);
});

it("takes no other file and no link to one", async () => {
  await writeFile(join(root, "private"), "not this");
  const open = async (l: string) => {
    const { cwd, file } = parts(l);
    await writeFile(join(cwd, "page.html"), "not this");
    await symlink(join(root, "private"), file);
  };
  await expect(savedByClaude(URL_, on, deps(open, 300), read)).rejects.toThrow("didn't save the page");
  expect(await readdir(join(root, "from claude"))).toEqual(["page.html"]);
  expect(await read(join(root, "private"))).toBe("not this");
});

it("says so when Claude Code can't be opened, and stops waiting when told", async () => {
  const open = vi.fn(async () => {});
  await expect(savedByClaude(URL_, on, { ...deps(open), canOpen: () => false }, read)).rejects.toThrow("couldn't open Claude Code");
  expect(open).not.toHaveBeenCalled();
  await expect(savedByClaude(URL_, on, deps(async () => { throw new Error("no"); }), read)).rejects.toThrow("couldn't open Claude Code");
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 60);
  await expect(savedByClaude(URL_, stop.signal, deps(open), read)).rejects.toThrow("Stopped");
});

it.skipIf(process.platform === "win32")("on macOS runs claude in Terminal with the request as one argument, whatever the paths hold", async () => {
  const program = join(root, "it's claude");
  // Writes what it was given to where it was started, as proof of both.
  await writeFile(program, `#!/bin/sh\nprintf '%s' "$#:$1" > "$(printf '%s' "$1" | grep -oE 'artifact-[0-9a-f]{8}\\.html' | head -1)"\n`, { mode: 0o755 });
  const openLink = vi.fn(async () => {});
  const openFile = async (path: string) => { execFileSync("/bin/sh", [path], { cwd: tmpdir() }); return ""; };
  const got = await savedByClaude(URL_, on, { ...deps(openLink), platform: "darwin", program: async () => program, openFile }, read);
  expect(got).toMatch(/^1:Save the source of https:\/\/claude\.ai\/artifact\/made-up-release-day to artifact-/);
  expect(openLink).not.toHaveBeenCalled();
  expect(claudeScript("/a'b", "/c", URL_, "x.html")).toContain(`cd '/a'\\''b' && exec '/c' 'Save`);
});

it("stops as soon as Claude Code says it couldn't read the page", async () => {
  const open = async (l: string) => { await writeFile(`${parts(l).file}.failed`, "not found"); };
  await expect(savedByClaude(URL_, on, deps(open), read)).rejects.toThrow("couldn't read this artifact");
  expect(await readdir(join(root, "from claude"))).toEqual([]);
});
