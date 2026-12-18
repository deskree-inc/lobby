import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCommunity } from "./catalog";
import { archiveUrl, communityArchive, isCommunityRepo, MAX_ARCHIVE_BYTES, NOT_DOWNLOADED, unpack } from "./community-archive";
import { fetchFromGit } from "./git";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const TOP = `deskree-inc-lobby-microapps-${SHA.slice(0, 7)}`;

// A tar entry as git archive writes them: a 512-byte header, then the data padded to 512.
function entry(name: string, type: string, data: Buffer | string = "", link = ""): Buffer {
  const body = Buffer.from(data);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148);
  header.write(type, 156);
  header.write(link, 157, 100, "utf8");
  header.write("ustar\0" + "00", 257);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
const pax = (records: Record<string, string>) => Object.entries(records).map(([k, v]) => {
  const rest = ` ${k}=${v}\n`;
  let n = rest.length + 1;
  while (`${n}${rest}`.length !== n) n = `${n}${rest}`.length;
  return `${n}${rest}`;
}).join("");
const tarOf = (...entries: Buffer[]) => Buffer.concat([entry("pax_global_header", "g", pax({ comment: SHA })), ...entries, Buffer.alloc(1024)]);

const manifest = (id: string) => JSON.stringify({ id, name: "Sketch", version: "1.0.0", description: "A sketch.", page: "page.html" });
const repoTar = () => tarOf(
  entry(`${TOP}/`, "5"),
  entry(`${TOP}/catalog.json`, "0", JSON.stringify({ microapps: [{ path: "sketch/dist", about: "Draw." }] })),
  entry(`${TOP}/sketch/`, "5"),
  entry(`${TOP}/sketch/dist/`, "5"),
  entry(`${TOP}/sketch/dist/lobby.json`, "0", manifest("sketch")),
  entry(`${TOP}/sketch/dist/page.html`, "0", "<p>hi</p>"),
);

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-archive-"));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

function serving(body: Buffer | (() => Response)) {
  const asked: { url: string; redirect: string }[] = [];
  const fetch = async (url: string, init: { redirect: "error"; signal: AbortSignal }) => {
    asked.push({ url, redirect: init.redirect });
    return typeof body === "function" ? body() : new Response(new Uint8Array(body));
  };
  return { asked, git: communityArchive({ fetch, timeoutMs: 5000 }) };
}

describe("Community without git", () => {
  it("downloads only GitHub's archive of Lobby's own repository, with redirects refused", async () => {
    expect(archiveUrl()).toBe("https://codeload.github.com/deskree-inc/lobby-microapps/tar.gz/HEAD");
    const { asked, git } = serving(gzipSync(repoTar()));
    expect(await git.clone("https://github.com/deskree-inc/lobby-microapps", join(tmp, "a"))).toEqual({ commit: SHA });
    expect(asked).toEqual([{ url: "https://codeload.github.com/deskree-inc/lobby-microapps/tar.gz/HEAD", redirect: "error" }]);
    await expect(git.clone("https://github.com/someone/else", join(tmp, "b"))).rejects.toThrow("Lobby couldn't find this repository.");
    expect(asked).toHaveLength(1);
    expect(isCommunityRepo("https://GitHub.com/deskree-inc/lobby-microapps.git/")).toBe(true);
  });

  it("lists the Community apps from the archive, and installs one from its folder with the archive's commit", async () => {
    const { git } = serving(gzipSync(repoTar()));
    const list = await createCommunity({ git, tempDir: tmp }).read();
    expect(list.ok && list.entries.map((e) => [e.id, e.about])).toEqual([["sketch", "Draw."]]);
    const got = await fetchFromGit(git, "https://github.com/deskree-inc/lobby-microapps", "sketch/dist", tmp);
    expect(got.source).toEqual({ kind: "git", url: "https://github.com/deskree-inc/lobby-microapps", commit: SHA, subfolder: "sketch/dist" });
    expect((await readdir(got.dir)).sort()).toEqual(["lobby.json", "page.html"]);
  });

  it("a failed download says to check the connection, in fixed words", async () => {
    const { git } = serving(() => new Response("no", { status: 503 }));
    await expect(git.clone("https://github.com/deskree-inc/lobby-microapps", join(tmp, "a"))).rejects.toThrow(NOT_DOWNLOADED);
    const failing = communityArchive({ fetch: async () => { throw new Error("offline /secret/path"); }, timeoutMs: 5000 });
    await expect(failing.clone("https://github.com/deskree-inc/lobby-microapps", join(tmp, "b"))).rejects.toThrow(NOT_DOWNLOADED);
  });

  it("refuses a download past the size cap", async () => {
    const { git } = serving(() => new Response(new Uint8Array(8), { headers: { "content-length": String(MAX_ARCHIVE_BYTES + 1) } }));
    await expect(git.clone("https://github.com/deskree-inc/lobby-microapps", join(tmp, "a"))).rejects.toThrow(NOT_DOWNLOADED);
  });

  it("never writes outside the folder: a .. or absolute path, a backslash or a colon refuses the archive", async () => {
    for (const name of [`${TOP}/../escape`, `${TOP}/a/../../escape`, `${TOP}/a\\b`, `${TOP}/c:x`, `${TOP}//x`]) {
      const dir = join(tmp, "x");
      await expect(unpack(tarOf(entry(name, "0", "x")), dir)).rejects.toThrow();
      await rm(dir, { recursive: true, force: true });
    }
    expect(await readdir(tmp)).toEqual([]);
  });

  it("writes a link as a plain file holding its target, and leaves out a hard link or a device", async () => {
    const dir = join(tmp, "x");
    await unpack(tarOf(entry(`${TOP}/link`, "2", "", "/etc/passwd"), entry(`${TOP}/hard`, "1", "", `${TOP}/link`), entry(`${TOP}/dev`, "3")), dir);
    expect(await readdir(dir)).toEqual(["link"]);
    expect(await readFile(join(dir, "link"), "utf8")).toBe("/etc/passwd");
  });

  it("reads a long path from a pax header, and refuses an archive that names no commit or a path twice", async () => {
    const long = `${TOP}/${"d".repeat(90)}/${"f".repeat(90)}.txt`;
    const dir = join(tmp, "x");
    await unpack(tarOf(entry("pax", "x", pax({ path: long })), entry("short", "0", "long one")), dir);
    expect(await readFile(join(dir, "d".repeat(90), `${"f".repeat(90)}.txt`), "utf8")).toBe("long one");
    await expect(unpack(Buffer.concat([entry(`${TOP}/a`, "0", "x"), Buffer.alloc(1024)]), join(tmp, "y"))).rejects.toThrow();
    await expect(unpack(tarOf(entry(`${TOP}/a`, "0", "x"), entry(`${TOP}/a`, "0", "y")), join(tmp, "z"))).rejects.toThrow();
  });
});
