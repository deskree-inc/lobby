import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { savedByClaude } from "./artifact-save";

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
const deps = (open: (link: string) => Promise<void>, waitMs = 5_000) => ({ dir: join(root, "from claude"), canOpen: () => true, open, pollMs: 40, waitMs });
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
