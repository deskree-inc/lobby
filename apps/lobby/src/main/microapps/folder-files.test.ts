import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderFiles, MAX_FILE_BYTES, segmentsOf } from "./folder-files";
import type { GrantedFolder } from "./folders";
import { parseManifest, type Microapp } from "./manifest";

// Links need what Windows does not give an ordinary user (ADR 0070).
const POSIX_ONLY = process.platform === "win32";

let root: string;     // the temp folder: the granted folder and the places beside it
let notes: string;    // the folder the person picked, as its real path
let granted: GrantedFolder[];
let trashed: string[];

const manifest = (folders: { purpose: string; write: boolean }[]): Microapp =>
  parseManifest({ id: "app", name: "App", version: "1.0.0", description: "", page: "page.html", folders }, "apps/app");

let app: Microapp;
const files = () => folderFiles({
  folders: { forTask: (id) => (id === "app" ? granted : []) },
  manifestOf: (id) => (id === "app" ? app : undefined),
  trashItem: async (path) => { trashed.push(path); await rm(path); },
});

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "lobby-folder-files-")));
  notes = join(root, "Notes");
  await mkdir(notes);
  app = manifest([{ purpose: "your notes", write: true }, { purpose: "photos to read", write: false }]);
  granted = [{ index: 0, path: notes, write: true }];
  trashed = [];
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const NOT_READY = "That folder is not picked, or it is switched off.";
const NOT_WRITABLE = "This microapp may only read that folder.";
const BAD_PATH = "The path is not valid: give a path inside the folder, with no hidden names and no '..'.";
const OUTSIDE = "That path leads outside the folder.";

describe("segmentsOf", () => {
  it("takes plain relative paths and refuses everything that could leave the folder or hide", () => {
    expect(segmentsOf("a/b.md", false)).toEqual(["a", "b.md"]);
    expect(segmentsOf("", true)).toEqual([]);
    expect(segmentsOf(undefined, true)).toEqual([]);
    for (const bad of ["", "/etc/passwd", "../x", "a/../b", "a//b", "./a", ".git/config", "a/.env", "a\\b", "a\u0000b", "a/", 5, null]) {
      expect(segmentsOf(bad, false)).toBeUndefined();
    }
    expect(segmentsOf("x".repeat(1001), false)).toBeUndefined();
  });
});

describe("folder files", () => {
  it("lists the declared folders with whether each is ready, and the picked folder's own name only", () => {
    expect(files().list("app")).toEqual({ ok: true, value: [
      { index: 0, purpose: "your notes", write: true, ready: true, name: "Notes" },
      { index: 1, purpose: "photos to read", write: false, ready: false, name: null },
    ] });
  });

  it("writes, reads back, lists and trashes a file, making folders on the way", async () => {
    const f = files();
    expect(await f.write("app", 0, "Work/Plan.md", "# Plan\n", undefined)).toEqual({ ok: true, value: null });
    expect(await readFile(join(notes, "Work", "Plan.md"), "utf8")).toBe("# Plan\n");
    expect(await f.read("app", 0, "Work/Plan.md", undefined)).toEqual({ ok: true, value: "# Plan\n" });
    const top = await f.entries("app", 0, "");
    expect(top.ok && top.value.map((e) => [e.name, e.kind])).toEqual([["Work", "folder"]]);
    const work = await f.entries("app", 0, "Work");
    expect(work.ok && work.value[0]).toMatchObject({ name: "Plan.md", kind: "file", size: 7 });
    expect(await f.trash("app", 0, "Work/Plan.md")).toEqual({ ok: true, value: null });
    expect(trashed).toEqual([join(notes, "Work", "Plan.md")]);
    // No temp file is left behind.
    expect(await readdir(join(notes, "Work"))).toEqual([]);
  });

  it("replaces a file whole and keeps base64 bytes exact", async () => {
    const f = files();
    await f.write("app", 0, "a.md", "first", undefined);
    await f.write("app", 0, "a.md", "second", undefined);
    expect(await readFile(join(notes, "a.md"), "utf8")).toBe("second");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]).toString("base64");
    expect(await f.write("app", 0, "img/x.png", png, { encoding: "base64" })).toEqual({ ok: true, value: null });
    expect(await f.read("app", 0, "img/x.png", { encoding: "base64" })).toEqual({ ok: true, value: png });
    expect(await f.write("app", 0, "y.png", "not base64!", { encoding: "base64" })).toEqual({ ok: false, reason: "The data is not a string in the encoding given." });
    expect(await f.write("app", 0, "z.md", "x", { encoding: "latin1" })).toEqual({ ok: false, reason: "The options are not valid." });
  });

  it("refuses a folder not picked or switched off, and writing to one granted read-only", async () => {
    const f = files();
    expect(await f.read("app", 1, "a.md", undefined)).toEqual({ ok: false, reason: NOT_READY });
    expect(await f.read("other", 0, "a.md", undefined)).toEqual({ ok: false, reason: NOT_READY });
    expect(await f.read("app", "0", "a.md", undefined)).toEqual({ ok: false, reason: NOT_READY });
    granted = [{ index: 0, path: notes, write: false }];
    expect(await f.write("app", 0, "a.md", "x", undefined)).toEqual({ ok: false, reason: NOT_WRITABLE });
    expect(await f.trash("app", 0, "a.md")).toEqual({ ok: false, reason: NOT_WRITABLE });
    granted = [];
    expect(await f.entries("app", 0, "")).toEqual({ ok: false, reason: NOT_READY });
  });

  it("refuses bad paths and leaves hidden files out of entries", async () => {
    const f = files();
    await writeFile(join(notes, ".secret"), "x");
    expect(await f.read("app", 0, "../outside.md", undefined)).toEqual({ ok: false, reason: BAD_PATH });
    expect(await f.write("app", 0, ".git/config", "x", undefined)).toEqual({ ok: false, reason: BAD_PATH });
    expect(await f.read("app", 0, ".secret", undefined)).toEqual({ ok: false, reason: BAD_PATH });
    expect(await f.entries("app", 0, "")).toEqual({ ok: true, value: [] });
    expect(await f.read("app", 0, "missing.md", undefined)).toEqual({ ok: false, reason: "There is no file at that path." });
  });

  it("moves a file, never over another one, and only with write: true", async () => {
    const f = files();
    await f.write("app", 0, "Untitled.md", "a", undefined);
    await f.write("app", 0, "Other.md", "b", undefined);
    expect(await f.move("app", 0, "Untitled.md", "Plan.md")).toEqual({ ok: true, value: null });
    expect(await readFile(join(notes, "Plan.md"), "utf8")).toBe("a");
    expect(await f.move("app", 0, "Plan.md", "Other.md")).toEqual({ ok: false, reason: "A file is already at that path." });
    expect(await f.move("app", 0, "Plan.md", "Old/Plan.md")).toEqual({ ok: true, value: null });
    expect(await f.move("app", 0, "Old/Plan.md", "../Plan.md")).toEqual({ ok: false, reason: BAD_PATH });
    expect(await f.move("app", 0, "Old", "New")).toEqual({ ok: false, reason: "There is no file at that path." });
    granted = [{ index: 0, path: notes, write: false }];
    expect(await f.move("app", 0, "Other.md", "x.md")).toEqual({ ok: false, reason: NOT_WRITABLE });
  });

  it("refuses a file over 10 MB", async () => {
    expect(await files().write("app", 0, "big.txt", "x".repeat(MAX_FILE_BYTES + 1), undefined)).toEqual({ ok: false, reason: "The file is larger than 10 MB." });
  });

  it.skipIf(POSIX_ONLY)("never follows a link out of the folder, to read, write, list, move or trash", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "private.txt"), "keep out");
    await symlink(outside, join(notes, "door"));
    await symlink(join(outside, "private.txt"), join(notes, "file-link.txt"));
    const f = files();
    expect(await f.read("app", 0, "door/private.txt", undefined)).toEqual({ ok: false, reason: OUTSIDE });
    expect(await f.read("app", 0, "file-link.txt", undefined)).toEqual({ ok: false, reason: OUTSIDE });
    expect(await f.write("app", 0, "door/new.txt", "x", undefined)).toEqual({ ok: false, reason: OUTSIDE });
    expect(await f.write("app", 0, "file-link.txt", "x", undefined)).toEqual({ ok: false, reason: OUTSIDE });
    expect(await f.entries("app", 0, "door")).toEqual({ ok: false, reason: OUTSIDE });
    expect(await f.move("app", 0, "file-link.txt", "moved.txt")).toEqual({ ok: false, reason: "There is no file at that path." });
    await f.write("app", 0, "mine.txt", "x", undefined);
    expect(await f.move("app", 0, "mine.txt", "door/mine.txt")).toEqual({ ok: false, reason: OUTSIDE });
    expect(await readFile(join(outside, "private.txt"), "utf8")).toBe("keep out");
    expect(await stat(join(outside, "new.txt")).catch(() => undefined)).toBeUndefined();
    // Links are listed as neither file nor folder.
    const listed = await f.entries("app", 0, "");
    expect(listed.ok && listed.value.map((e) => e.name)).toEqual(["mine.txt"]);
    // Trashing a link is refused rather than trashing what it leads to.
    expect(await f.trash("app", 0, "file-link.txt")).toEqual({ ok: false, reason: "There is no file at that path." });
    expect(trashed).toEqual([]);
  });

  it("refuses the write when the switch goes off while the file is being written", async () => {
    let calls = 0;
    const f = folderFiles({
      folders: { forTask: () => (++calls === 1 ? granted : []) },
      manifestOf: () => app,
      trashItem: async () => undefined,
    });
    expect(await f.write("app", 0, "a.md", "x", undefined)).toEqual({ ok: false, reason: NOT_READY });
    expect(await readdir(notes)).toEqual([]);
  });
});
