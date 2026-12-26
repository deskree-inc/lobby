import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMUNITY_REPO, MAX_SCREENS, createCommunity } from "./catalog";
import type { GitRunner } from "./git";

// A stand-in git: the "clone" writes the files given into the folder it is handed, and remembers the address.
function fakeGit(files: Record<string, string | Buffer>, links: Record<string, string> = {}): GitRunner & { urls: string[] } {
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
    const plain = { about: "", featured: false, icon: false, banner: false, screens: 0, line: "", search: "", needs: [], uses: [] };
    expect(answer).toEqual({ ok: true, url: COMMUNITY_REPO, soon: [], picks: [], entries: [
      { path: "rocket/dist", id: "rocket", name: "Rocket", description: "The rocket.", version: "1.0.0", permissions: 0, asks: [],
        size: Buffer.byteLength(manifest("rocket")), ...plain },
      { path: "sketch/dist", id: "sketch", name: "Sketch", description: "The sketch.", version: "1.0.0", permissions: 1,
        asks: [expect.objectContaining({ key: "sessions", label: expect.any(String), text: expect.any(String) })],
        size: Buffer.byteLength(manifest("sketch", { permissions: ["sessions"] })), ...plain },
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

  it("carries the about text, one featured app, the apps on their way, and a checked icon and banner in memory", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const git = fakeGit({
      "catalog.json": JSON.stringify({
        microapps: [
          { path: "rocket/dist", about: "One.\n\nTwo.", banner: "rocket/banner.png", featured: true },
          { path: "sketch/dist", banner: "sketch/banner.jpg", featured: true },
        ],
        soon: [{ name: " Map ", description: "A map." }, { name: "" }, { description: "no name" }, "x"],
      }),
      "rocket/dist/lobby.json": manifest("rocket", { icon: "icon.svg" }),
      "rocket/dist/page.html": "",
      "rocket/dist/icon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
      "rocket/banner.png": png,
      "sketch/dist/lobby.json": manifest("sketch", { icon: "icon.png" }),
      "sketch/dist/page.html": "",
      "sketch/dist/icon.png": "not a png",
      "sketch/banner.jpg": png,
    });
    const community = createCommunity({ git, tempDir: tmp });
    const answer = await community.read();
    if (!answer.ok) throw new Error(answer.reason);
    const [rocket, sketch] = answer.entries;
    expect(rocket).toMatchObject({ about: "One.\n\nTwo.", featured: true, icon: true, banner: true });
    // Only the first marked is featured; an icon or banner whose bytes are not its type is dropped.
    expect(sketch).toMatchObject({ about: "", featured: false, icon: false, banner: false });
    expect(answer.soon).toEqual([{ name: "Map", description: "A map." }]);
    expect(community.image("rocket", "banner")).toEqual({ type: "image/png", bytes: png });
    expect(community.image("rocket", "icon")?.type).toBe("image/svg+xml");
    expect(community.image("sketch", "icon")).toBeUndefined();
    expect(community.appOf("rocket")).toEqual({ path: "rocket/dist", name: "Rocket", icon: true });
    expect(community.appOf("nope")).toBeUndefined();
  });

  it("takes no banner outside the repository, through a link, or too big", async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1024 * 1024)]);
    const git = fakeGit({
      "catalog.json": JSON.stringify({ microapps: [
        { path: "a", banner: "../x.png" }, { path: "b", banner: "linked/banner.png" }, { path: "c", banner: "big.jpg" },
      ] }),
      "a/lobby.json": manifest("aaa"), "a/page.html": "",
      "b/lobby.json": manifest("bbb"), "b/page.html": "",
      "c/lobby.json": manifest("ccc"), "c/page.html": "",
      "real/banner.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      "big.jpg": jpeg,
    }, { linked: "real" });
    const answer = await createCommunity({ git, tempDir: tmp }).read();
    expect(answer.ok && answer.entries.map((e) => e.banner)).toEqual([false, false, false]);
  });

  it("keeps an app's screens in order, at most 5, each checked as a banner is, and closes up round one it can't take", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 2]);
    const screens = ["s/1.png", "../out.png", "s/2.jpg", "s/fake.png", "linked/3.png", "s/4.png", 7, "s/5.png", "s/6.png", "s/7.png"];
    const git = fakeGit({
      "catalog.json": JSON.stringify({ microapps: [{ path: "rocket/dist", screens }, { path: "sketch/dist", screens: "s/1.png" }] }),
      "rocket/dist/lobby.json": manifest("rocket"), "rocket/dist/page.html": "",
      "sketch/dist/lobby.json": manifest("sketch"), "sketch/dist/page.html": "",
      "s/1.png": png, "s/2.jpg": jpeg, "s/fake.png": "not a png", "s/4.png": png, "s/5.png": png, "s/6.png": png, "s/7.png": png,
      "real/3.png": png,
    }, { linked: "real" });
    const community = createCommunity({ git, tempDir: tmp });
    const answer = await community.read();
    if (!answer.ok) throw new Error(answer.reason);
    // The first 5 plain paths are taken; of those, the one through a link and the one that isn't a PNG are dropped.
    expect(answer.entries.map((e) => e.screens)).toEqual([3, 0]);
    expect(MAX_SCREENS).toBe(5);
    expect(community.image("rocket", "screen-0")).toEqual({ type: "image/png", bytes: png });
    expect(community.image("rocket", "screen-1")).toEqual({ type: "image/jpeg", bytes: jpeg });
    expect(community.image("rocket", "screen-2")).toEqual({ type: "image/png", bytes: png });
    expect(community.image("rocket", "screen-3")).toBeUndefined();
  });

  it("leaves an app's screens off once the list's screens pass 32 MiB, and takes a later app's that still fit", async () => {
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1024 * 1024 - 3)]);
    const files: Record<string, string | Buffer> = {};
    const microapps = [];
    // 7 apps of 5 screens of 1 MiB: the 7th would make 35 MiB.
    for (let a = 0; a < 7; a++) {
      const id = `app${a}`;
      files[`${id}/lobby.json`] = manifest(id);
      files[`${id}/page.html`] = "";
      for (let n = 0; n < 5; n++) files[`${id}/s${n}.jpg`] = big;
      microapps.push({ path: id, screens: [0, 1, 2, 3, 4].map((n) => `${id}/s${n}.jpg`) });
    }
    files["small/lobby.json"] = manifest("small");
    files["small/page.html"] = "";
    files["small/s.png"] = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    microapps.push({ path: "small", screens: ["small/s.png"] });
    const community = createCommunity({ git: fakeGit({ "catalog.json": JSON.stringify({ microapps }), ...files }), tempDir: tmp });
    const answer = await community.read();
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.entries.map((e) => e.screens)).toEqual([5, 5, 5, 5, 5, 5, 0, 1]);
    expect(community.image("app6", "screen-0")).toBeUndefined();
    expect(community.image("small", "screen-0")?.type).toBe("image/png");
  });

  const listOf = async (microapps: object[], top: object = {}, manifests: Record<string, Record<string, unknown>> = {}) => {
    const files: Record<string, string> = { "catalog.json": JSON.stringify({ microapps, ...top }) };
    for (const m of microapps as { path: string }[]) {
      files[`${m.path}/lobby.json`] = manifest(m.path, manifests[m.path]);
      files[`${m.path}/page.html`] = "";
    }
    const answer = await createCommunity({ git: fakeGit(files), tempDir: tmp }).read();
    if (!answer.ok) throw new Error(answer.reason);
    return answer;
  };

  it("carries an app's group, short line, search words, needs and oldest Lobby (ADR 0098)", async () => {
    const { entries } = await listOf([{ path: "radar", group: "code", line: " See what waits for you. ", search: ["pull", "review"],
      needs: ["gh", { text: " Obysphere open on this Mac " }], lobby: "0.1.13" }]);
    expect(entries[0]).toMatchObject({ group: "code", line: "See what waits for you.", search: "pull review",
      needs: ["gh", { text: "Obysphere open on this Mac" }], minLobby: "0.1.13" });
  });

  it("drops a group, need or version it doesn't know, and cuts words that are too long, keeping the app", async () => {
    const { entries } = await listOf([{ path: "odd", group: "toys", line: "x".repeat(500), search: ["y".repeat(5000), 7],
      needs: ["gh", "gh", "ollama", { text: "" }, { text: 3 }, null, { text: "z".repeat(500) }], lobby: "soon" },
      { path: "odder", group: 3, line: 4, search: "words", needs: "gh", lobby: 1 }]);
    const [odd, odder] = entries;
    expect(odd!.group).toBeUndefined();
    expect(odd!.minLobby).toBeUndefined();
    expect(odd!.line).toHaveLength(80);
    expect(odd!.search).toHaveLength(300);
    expect(odd!.needs).toEqual(["gh", { text: "z".repeat(80) }]);
    expect(odder).toMatchObject({ line: "", search: "", needs: [] });
    expect(odder!.group).toBeUndefined();
  });

  it("names the other apps an app uses by their names on the list, whichever comes first, and by id when not on it", async () => {
    const { entries } = await listOf([{ path: "siege" }, { path: "radar" }], {}, {
      siege: { uses: [{ microapp: "radar", tools: ["list_prs"] }, { microapp: "elsewhere", tools: ["x_y"] }] },
      radar: { name: "PR radar" },
    });
    expect(entries[0]!.uses).toEqual([{ id: "radar", name: "PR radar", listed: true }, { id: "elsewhere", name: "elsewhere", listed: false }]);
    expect(entries[0]!.asks.map((a) => a.label)).toEqual(['Use the tools of "PR radar"', 'Use the tools of "elsewhere"']);
    expect(entries[1]!.uses).toEqual([]);
  });

  it("gives at most three hand-picked apps, each on the list and once, and the featured one when none are picked", async () => {
    const apps = ["aa", "bb", "cc", "dd"].map((path) => ({ path, featured: path === "bb" }));
    expect((await listOf(apps, { picks: ["dd", "nope", "dd", 5, "aa", "cc", "bb"] })).picks).toEqual(["dd", "aa", "cc"]);
    expect((await listOf(apps)).picks).toEqual(["bb"]);
    expect((await listOf(apps, { picks: "dd" })).picks).toEqual(["bb"]);
  });
});
