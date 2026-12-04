import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderDigest } from "./digest";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-digest-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const FILES: [string, string][] = [
  ["lobby.json", '{"id":"probe"}'],
  ["page.html", "<p>hello</p>"],
  ["lib/a.js", "export const a = 1;"],
  ["lib/deep/b.js", "export const b = 2;"],
  ["z", ""],
];

async function folder(name: string, files: [string, string][]): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir);
  for (const [path, content] of files) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

describe("folderDigest", () => {
  it("the same files give the same digest whatever order they were written in", async () => {
    const one = await folderDigest(await folder("one", FILES));
    const two = await folderDigest(await folder("two", [...FILES].reverse()));
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect(two).toBe(one);
  });

  it("one changed byte or one renamed file changes it", async () => {
    const dir = await folder("app", FILES);
    const before = await folderDigest(dir);
    await writeFile(join(dir, "page.html"), "<p>hellp</p>");
    const changed = await folderDigest(dir);
    expect(changed).toMatch(/^[0-9a-f]{64}$/);
    expect(changed).not.toBe(before);
    await writeFile(join(dir, "page.html"), "<p>hello</p>");
    expect(await folderDigest(dir)).toBe(before);
    await rename(join(dir, "lib/a.js"), join(dir, "lib/c.js"));
    expect(await folderDigest(dir)).not.toBe(before);
    // Moving bytes from a file's content into its name is not the same folder either.
    expect(await folderDigest(await folder("x", [["ab", "c"]]))).not.toBe(await folderDigest(await folder("y", [["a", "bc"]])));
  });

  it("a symbolic link is refused rather than followed", async () => {
    const dir = await folder("linked", FILES);
    await symlink(join(root, "one-outside"), join(dir, "outside"));
    await expect(folderDigest(dir)).rejects.toThrow("A microapp folder can hold only files and folders.");
  });
});
