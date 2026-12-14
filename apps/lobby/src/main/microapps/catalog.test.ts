import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMUNITY_REPO, createCommunity } from "./catalog";
import type { GitRunner } from "./git";

// A stand-in git: the "clone" writes the files given into the folder it is handed, and remembers the address.
function fakeGit(files: Record<string, string>, links: Record<string, string> = {}): GitRunner & { urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    async clone(url, dir) {
      urls.push(url);
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), text);
      }
      for (const [path, to] of Object.entries(links)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await symlink(to, join(dir, path));
      }
      return { commit: "a".repeat(40) };
    },
  };
}

const manifest = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id, name: id[0]!.toUpperCase() + id.slice(1), version: "1.0.0", description: `The ${id}.`, page: "page.html", ...extra });

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-catalog-"));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe("community apps", () => {
  it("clones Lobby's own repository and lists each catalog folder from its lobby.json, in order, then removes the clone", async () => {
    const git = fakeGit({
      "catalog.json": JSON.stringify({ microapps: [{ path: "rocket/dist" }, { path: "sketch/dist" }] }),
      "rocket/dist/lobby.json": manifest("rocket"),
      "rocket/dist/page.html": "",
      "sketch/dist/lobby.json": manifest("sketch", { permissions: ["sessions"] }),
      "sketch/dist/page.html": "",
    });
    const answer = await createCommunity({ git, tempDir: tmp }).read();
    expect(git.urls).toEqual([COMMUNITY_REPO]);
    expect(answer).toEqual({ ok: true, url: COMMUNITY_REPO, entries: [
      { path: "rocket/dist", id: "rocket", name: "Rocket", description: "The rocket.", version: "1.0.0", permissions: 0 },
      { path: "sketch/dist", id: "sketch", name: "Sketch", description: "The sketch.", version: "1.0.0", permissions: 1 },
    ] });
    expect(await readdir(tmp)).toEqual([]);
  });

  it("leaves off a folder that is not plain, is a link, has no lobby.json, fails the check or repeats an id", async () => {
    const git = fakeGit({
      "catalog.json": JSON.stringify({ microapps: [
        { path: "../outside" }, { path: "/abs" }, { path: "a\\b" }, { path: "linked" }, { path: "empty" }, { path: "bad" },
        { path: "rocket" }, { path: "again" }, { path: 7 }, "rocket",
      ] }),
      "empty/readme.txt": "",
      "bad/lobby.json": "{ not json",
      "rocket/lobby.json": manifest("rocket"),
      "again/lobby.json": manifest("rocket"),
    }, { linked: "rocket" });
    const answer = await createCommunity({ git, tempDir: tmp }).read();
    expect(answer.ok && answer.entries.map((e) => e.path)).toEqual(["rocket"]);
  });

  it("says in fixed words when the clone fails or the catalog is missing, and leaves nothing behind", async () => {
    const failing: GitRunner = { clone: () => Promise.reject(new Error("fatal: something with a path in it")) };
    const failed = await createCommunity({ git: failing, tempDir: tmp }).read();
    expect(failed).toEqual({ ok: false, reason: "Lobby couldn't reach the community apps. Check your connection and try again." });
    const missing = await createCommunity({ git: fakeGit({ "README.md": "" }), tempDir: tmp }).read();
    expect(missing).toEqual({ ok: false, reason: "The community apps list couldn't be read. Try again later." });
    expect(await readdir(tmp)).toEqual([]);
  });

  it("reads no catalog that is too big", async () => {
    const big = JSON.stringify({ microapps: [{ path: "rocket" }], pad: "x".repeat(70 * 1024) });
    const answer = await createCommunity({ git: fakeGit({ "catalog.json": big, "rocket/lobby.json": manifest("rocket") }), tempDir: tmp }).read();
    expect(answer.ok).toBe(false);
  });
});
