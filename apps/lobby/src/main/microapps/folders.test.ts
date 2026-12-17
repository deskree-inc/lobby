import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadFolderGrants } from "./folders";
import { loadGrants } from "./grants";
import { parseManifest, type Microapp } from "./manifest";
import type { MicroappRegistry } from "./registry";
import { expectMode } from "../../../test/mode";

// These need what Windows does not have (ADR 0070): a save made to fail by chmod, a FIFO, a file name Windows refuses,
// a relative path to another drive, or an executable script.
const POSIX_ONLY = process.platform === "win32";

// Lobby's data folder is dir; the folders the person picks sit beside it, inside the same temp folder.
let root: string;
let dir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-folders-"));
  dir = join(root, "data");
  await mkdir(dir);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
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
  const path = join(root, name);
  await mkdir(path);
  return path;
}

const NOT_A_FOLDER = "That is not a folder that exists.";
const NOT_DECLARED = "That microapp is not installed or does not declare that folder.";
const LOBBYS_OWN = "Lobby's own folder cannot be given to a microapp";
const DATA_VOLUME = "/System/Volumes/Data";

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
    expect(await readJson()).toEqual({ app: { 0: { path: await realpath(notes), write: true }, 1: { path: await realpath(photos), write: false } } });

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

  it.skipIf(POSIX_ONLY)("a path that is a file, or does not exist, is refused", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const note = join(root, "note.txt");
    await writeFile(note, "not a folder");
    // A relative path is refused even when it names a folder that exists.
    const near = relative(process.cwd(), await picked("near"));

    for (const path of [note, join(root, "missing"), near]) {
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
    const link = join(root, "link");
    await symlink(target, link);
    const real = await realpath(target);
    expect(real).not.toBe(link);

    expect(await folders.choose("app", 0, link)).toEqual({ ok: true });
    expect(folders.chosen("app")).toEqual([{ index: 0, path: real }]);
    expect(folders.forTask("app")[0]?.path).toBe(real);
    expect(await readJson()).toEqual({ app: { 0: { path: real, write: true } } });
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
    expect(await readJson()).toEqual({ app: { 0: { path: await realpath(other), write: true } } });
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
    expect(await readJson()).toEqual({ other: { 0: { path: await realpath(photos), write: false } } });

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
    expectMode((await stat(file())), 0o600);
  });

  it("an update that makes a folder writable does not give write access to the folder already chosen", async () => {
    const v1 = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: false }, { purpose: "drafts", write: true }] }]);
    const grants = await loadGrants(dir, v1);
    const folders = await loadFolderGrants(dir, { registry: v1, grants });
    const notes = await picked("notes");
    const drafts = await picked("drafts");
    await folders.choose("app", 0, notes);
    await folders.choose("app", 1, drafts);
    expect(await readJson()).toEqual({ app: { 0: { path: await realpath(notes), write: false }, 1: { path: await realpath(drafts), write: true } } });

    // The update asks to write the folder granted read-only, and only to read the one granted for writing.
    const v2 = memoryRegistry([{ id: "app", version: "2.0.0", folders: [{ purpose: "notes", write: true }, { purpose: "drafts", write: false }] }]);
    const updatedGrants = await loadGrants(dir, v2);
    const updated = await loadFolderGrants(dir, { registry: v2, grants: updatedGrants });
    expect(updatedGrants.has("app", "folder:0")).toBe(true);
    expect(updated.chosen("app")).toEqual([{ index: 0, path: await realpath(notes) }, { index: 1, path: await realpath(drafts) }]);
    expect(updated.forTask("app")).toEqual([{ index: 1, path: await realpath(drafts), write: false }]);

    // Chosen again under the new manifest, the folder is given for writing.
    expect(await updated.choose("app", 0, notes)).toEqual({ ok: true });
    expect(updated.forTask("app")).toEqual([
      { index: 0, path: await realpath(notes), write: true },
      { index: 1, path: await realpath(drafts), write: false },
    ]);
  });

  it("a folder the manifest no longer declares is not given to a task", async () => {
    const v1 = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }, { purpose: "photos", write: false }] }]);
    const grants = await loadGrants(dir, v1);
    const folders = await loadFolderGrants(dir, { registry: v1, grants });
    const notes = await picked("notes");
    await folders.choose("app", 0, notes);
    await folders.choose("app", 1, await picked("photos"));
    const bytes = await readFile(file(), "utf8");

    const v2 = memoryRegistry([{ id: "app", version: "2.0.0", folders: [{ purpose: "notes", write: true }] }]);
    const updated = await loadFolderGrants(dir, { registry: v2, grants: await loadGrants(dir, v2) });
    expect(updated.chosen("app")).toEqual([{ index: 0, path: await realpath(notes) }]);
    expect(updated.forTask("app")).toEqual([{ index: 0, path: await realpath(notes), write: true }]);

    const none = memoryRegistry([{ id: "app", version: "3.0.0" }]);
    const bare = await loadFolderGrants(dir, { registry: none, grants: await loadGrants(dir, none) });
    expect(bare.chosen("app")).toEqual([]);
    expect(bare.forTask("app")).toEqual([]);
    expect(await readFile(file(), "utf8")).toBe(bytes);
  });

  it("Lobby's own data folder and a folder inside it are refused", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const inside = join(dir, "microapp-data", "app");
    await mkdir(inside, { recursive: true });

    for (const path of [dir, `${dir}/`, join(dir, "microapp-data"), inside]) {
      const answer = await folders.choose("app", 0, path);
      expect(answer, path).toEqual({ ok: false, reason: LOBBYS_OWN });
      if (!answer.ok) expect(answer.reason, path).not.toContain(path);
    }
    expect(folders.chosen("app")).toEqual([]);
    expect(grants.has("app", "folder:0")).toBe(false);
    expect(await exists(file())).toBe(false);

    // A folder beside it whose name merely starts the same is not inside it.
    const beside = await picked("data-other");
    expect(await folders.choose("app", 0, beside)).toEqual({ ok: true });
  });

  it("a folder that contains Lobby's data folder is refused", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });

    for (const path of [root, `${dir}/..`]) {
      const answer = await folders.choose("app", 0, path);
      expect(answer, path).toEqual({ ok: false, reason: LOBBYS_OWN });
      if (!answer.ok) expect(answer.reason, path).not.toContain(path);
    }
    expect(folders.chosen("app")).toEqual([]);
    expect(grants.has("app", "folder:0")).toBe(false);
    expect(await exists(file())).toBe(false);
  });

  it("a link that resolves to Lobby's data folder is refused", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const inside = join(dir, "microapp-data");
    await mkdir(inside);
    const toData = join(root, "to-data");
    const toInside = join(root, "to-inside");
    const toRoot = join(root, "nested", "to-root");
    await symlink(dir, toData);
    await symlink(inside, toInside);
    await mkdir(join(root, "nested"));
    await symlink(root, toRoot);

    for (const path of [toData, toInside, toRoot]) {
      const answer = await folders.choose("app", 0, path);
      expect(answer, path).toEqual({ ok: false, reason: LOBBYS_OWN });
      if (!answer.ok) expect(answer.reason, path).not.toContain(path);
    }
    expect(folders.chosen("app")).toEqual([]);
    expect(grants.has("app", "folder:0")).toBe(false);
    expect(await exists(file())).toBe(false);
  });

  it("the data folder reached through /System/Volumes/Data is refused", async (ctx) => {
    const own = await realpath(dir);
    ctx.skip(!(await exists(join(DATA_VOLUME, own))), "this machine has no /System/Volumes/Data path to the temp folder");
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    await mkdir(join(dir, "microapp-data"));
    const toSecond = join(root, "to-second");
    await symlink(join(DATA_VOLUME, own), toSecond);

    // The data folder, a folder inside it and one around it, each by its second path, and the Data volume itself.
    const second = [join(DATA_VOLUME, own), join(DATA_VOLUME, own, "microapp-data"), join(DATA_VOLUME, await realpath(root)), toSecond, DATA_VOLUME];
    for (const path of second) {
      expect(await folders.choose("app", 0, path), path).toEqual({ ok: false, reason: LOBBYS_OWN });
    }
    // Lobby handed its data folder by the second path still knows the usual one.
    const bySecond = await loadFolderGrants(join(DATA_VOLUME, own), { registry, grants });
    expect(await bySecond.choose("app", 0, own)).toEqual({ ok: false, reason: LOBBYS_OWN });

    expect(folders.chosen("app")).toEqual([]);
    expect(folders.forTask("app")).toEqual([]);
    expect(grants.has("app", "folder:0")).toBe(false);
    expect(await exists(file())).toBe(false);
  });

  it("a second path to the data folder is refused", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "notes", write: true }] }]);
    const grants = await loadGrants(dir, registry);
    // Lobby is handed its data folder through a link, as LOBBY_USER_DATA may be, and the person picks the folder
    // itself, a folder inside it, or a link to a link to the folder around it.
    const dataLink = join(root, "data-link");
    await symlink(dir, dataLink);
    const folders = await loadFolderGrants(dataLink, { registry, grants });
    const inside = join(dir, "microapp-data");
    await mkdir(inside);
    const hop = join(root, "hop");
    const twoHops = join(root, "two-hops");
    await symlink(root, hop);
    await symlink(hop, twoHops);

    for (const path of [dir, await realpath(dir), inside, join(dataLink, "microapp-data"), twoHops]) {
      const answer = await folders.choose("app", 0, path);
      expect(answer, path).toEqual({ ok: false, reason: LOBBYS_OWN });
      if (!answer.ok) expect(answer.reason, path).not.toContain(path);
    }
    expect(folders.chosen("app")).toEqual([]);
    expect(grants.has("app", "folder:0")).toBe(false);
    expect(await exists(file())).toBe(false);
  });

  it("a chosen folder replaced by a link to the data folder is not given to a task", async () => {
    const registry = memoryRegistry([{ id: "app", folders: [{ purpose: "project", write: true }, { purpose: "notes", write: false }] }]);
    const grants = await loadGrants(dir, registry);
    const folders = await loadFolderGrants(dir, { registry, grants });
    const project = await picked("project");
    const notes = join(project, "notes");
    await mkdir(notes);
    await folders.choose("app", 0, project);
    await folders.choose("app", 1, notes);
    const both = [
      { index: 0, path: await realpath(project), write: true },
      { index: 1, path: await realpath(notes), write: false },
    ];
    expect(folders.forTask("app")).toEqual(both);

    // Anything that can write the project folder can swap the notes folder for a link.
    await rm(notes, { recursive: true });
    await symlink(dir, notes);
    expect(folders.forTask("app")).toEqual([both[0]]);
    expect(folders.chosen("app")).toEqual(both.map(({ index, path }) => ({ index, path })));

    // A link to an ordinary folder is not the folder the person chose either, and a folder since removed is not given.
    await rm(notes);
    await symlink(await picked("elsewhere"), notes);
    expect(folders.forTask("app")).toEqual([both[0]]);
    await rm(project, { recursive: true });
    expect(folders.forTask("app")).toEqual([]);
  });
});
