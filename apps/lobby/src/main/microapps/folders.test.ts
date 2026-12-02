import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadFolderGrants } from "./folders";
import { loadGrants } from "./grants";
import { parseManifest, type Microapp } from "./manifest";
import type { MicroappRegistry } from "./registry";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-folders-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const file = () => join(dir, "folder-grants.json");
const readJson = async (): Promise<unknown> => JSON.parse(await readFile(file(), "utf8"));
const exists = (path: string) => stat(path).then(() => true, () => false);

function memoryRegistry(manifests: Record<string, unknown>[]): MicroappRegistry {
  const apps: Microapp[] = manifests.map((m) =>
    parseManifest({ name: String(m.id), version: "1.0.0", description: "", page: "page.html", ...m }, `apps/${String(m.id)}`));
  return { list: () => [...apps], get: (id) => apps.find((m) => m.id === id) };
}

// A new folder inside the test's temp folder, as the folder dialog would hand it over.
async function picked(name: string): Promise<string> {
  const path = join(dir, name);
  await mkdir(path);
  return path;
}

const NOT_A_FOLDER = "That is not a folder that exists.";
const NOT_DECLARED = "That microapp is not installed or does not declare that folder.";

describe("folders", () => {
  it("a chosen folder is given to the next task with the manifest's write", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }, { purpose: "photos", write: false }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const notes = await picked("notes");
    const photos = await picked("photos");

    expect(await folders.choose("app", 0, notes)).toEqual({ ok: true });
    expect(await folders.choose("app", 1, photos)).toEqual({ ok: true });
    expect(grants.has("app", "folder:0")).toBe(true);
    expect(grants.has("app", "folder:1")).toBe(true);

    const given = [
      { index: 0, path: await realpath(notes), write: true },
      { index: 1, path: await realpath(photos), write: false },
    ];
    expect(folders.forTask("app")).toEqual(given);
    expect(folders.chosen("app")).toEqual(given.map(({ index, path }) => ({ index, path })));
    expect(await readJson()).toEqual({ app: { 0: await realpath(notes), 1: await realpath(photos) } });

    const again = await loadFolderGrants(dir, { registry, grants: await loadGrants(dir, registry) });
    expect(again.forTask("app")).toEqual(given);
  });

  it("a folder switched off is not given to the next task", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: false }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const notes = await picked("notes");
    expect(await folders.choose("app", 0, notes)).toEqual({ ok: true });
    const given = [{ index: 0, path: await realpath(notes), write: false }];
    expect(folders.forTask("app")).toEqual(given);

    await grants.set("app", "folder:0", false);
    expect(folders.forTask("app")).toEqual([]);
    expect(folders.chosen("app")).toEqual([{ index: 0, path: await realpath(notes) }]);

    await grants.set("app", "folder:0", true);
    expect(folders.forTask("app")).toEqual(given);
  });

  it("a path that is a file, or does not exist, is refused", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const note = join(dir, "note.txt");
    await writeFile(note, "not a folder");
    // A relative path is refused even when it names a folder that exists.
    const near = relative(process.cwd(), await picked("near"));

    for (const path of [note, join(dir, "missing"), near]) {
      const answer = await folders.choose("app", 0, path);
      expect(answer, path).toEqual({ ok: false, reason: NOT_A_FOLDER });
      if (!answer.ok) expect(answer.reason, path).not.toContain(path);
      expect(folders.chosen("app"), path).toEqual([]);
      expect(folders.forTask("app"), path).toEqual([]);
      expect(grants.has("app", "folder:0"), path).toBe(false);
    }
    expect(await exists(file())).toBe(false);
  });

  it("a chosen path is stored as its real path", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const target = await picked("target");
    const link = join(dir, "link");
    await symlink(target, link);
    const real = await realpath(target);
    expect(real).not.toBe(link);

    expect(await folders.choose("app", 0, link)).toEqual({ ok: true });
    expect(folders.chosen("app")).toEqual([{ index: 0, path: real }]);
    expect(folders.forTask("app")[0]?.path).toBe(real);
    expect(await readJson()).toEqual({ app: { 0: real } });
    expect(await readFile(file(), "utf8")).not.toContain(link);
  });

  it("an index the manifest does not declare is refused", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const notes = await picked("notes");

    for (const [id, index] of [["app", 1], ["app", -1], ["app", 0.5], ["nope", 0]] as const) {
      const answer = await folders.choose(id, index, notes);
      expect(answer, `${id} ${index}`).toEqual({ ok: false, reason: NOT_DECLARED });
      if (!answer.ok) expect(answer.reason).not.toContain(notes);
      expect(grants.has(id, `folder:${index}`), `${id} ${index}`).toBe(false);
      expect(folders.chosen(id)).toEqual([]);
    }
    expect(grants.has("app", "folder:0")).toBe(false);
    expect(await exists(file())).toBe(false);
  });

  it("an unreadable file grants no folder", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const notes = await picked("notes");
    await (await loadFolderGrants(dir, { registry, grants })).choose("app", 0, notes);
    await writeFile(file(), "{ not json");
    await grants.set("app", "folder:0", true);
    expect(grants.has("app", "folder:0")).toBe(true);

    const folders = await loadFolderGrants(dir, { registry, grants });
    expect(folders.forTask("app")).toEqual([]);
    expect(folders.chosen("app")).toEqual([]);
    expect(await readFile(file(), "utf8")).toBe("{ not json");

    // The next choice rewrites the file from nothing, so it holds only that choice.
    const other = await picked("other");
    expect(await folders.choose("app", 0, other)).toEqual({ ok: true });
    expect(await readJson()).toEqual({ app: { 0: await realpath(other) } });
  });

  it("forget removes the microapp's folders", async () => {
    const registry = memoryRegistry([
      { id: "app", folders: [{ purpose: "notes", write: true }] },
      { id: "other", folders: [{ purpose: "photos", write: false }] },
    ]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const notes = await picked("notes");
    const photos = await picked("photos");
    await folders.choose("app", 0, notes);
    await folders.choose("other", 0, photos);

    await folders.forget("app");
    expect(grants.has("app", "folder:0")).toBe(true);
    expect(folders.forTask("app")).toEqual([]);
    expect(folders.chosen("app")).toEqual([]);
    expect(folders.forTask("other")).toEqual([{ index: 0, path: await realpath(photos), write: false }]);
    expect(await readJson()).toEqual({ other: { 0: await realpath(photos) } });

    const bytes = await readFile(file(), "utf8");
    await folders.forget("app");
    expect(await readFile(file(), "utf8")).toBe(bytes);

    const fresh = await loadFolderGrants(dir, { registry, grants });
    expect(fresh.forTask("app")).toEqual([]);
    expect(fresh.chosen("app")).toEqual([]);
  });

  it("the file has mode 0600", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    expect(await folders.choose("app", 0, await picked("notes"))).toEqual({ ok: true });
    expect((await stat(file())).mode & 0o777).toBe(0o600);
  });
});
