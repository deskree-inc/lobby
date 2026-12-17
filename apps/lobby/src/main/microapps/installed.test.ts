import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkFolder } from "./check";
import { loadGrants } from "./grants";
import { loadInstalled, reloadBoardOnChange, type InstalledMicroapps } from "./installed";
import { expectMode } from "../../../test/mode";

// These need what Windows does not have (ADR 0070): a save made to fail by chmod, a FIFO, a file name Windows refuses,
// a relative path to another drive, or an executable script.
const POSIX_ONLY = process.platform === "win32";

// Every file read through node:fs/promises, by path, while `counting` is on.
const reads = vi.hoisted(() => ({ counting: false, paths: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const seen = (path: unknown) => {
    if (reads.counting) reads.paths.push(String(path));
  };
  return {
    ...real,
    readFile: ((path: Parameters<typeof real.readFile>[0], ...rest: unknown[]) => {
      seen(path);
      return (real.readFile as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.readFile,
    open: ((path: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
      seen(path);
      return (real.open as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.open,
  };
});

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");
const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const PAGE = "<!doctype html><title>Fixture</title>";

let tmp: string;
let shippedDir: string;
let importedDir: string;
let recordsFile: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-installed-"));
  shippedDir = join(tmp, "shipped");
  importedDir = join(tmp, "data", "microapps");
  recordsFile = join(tmp, "data", "installed.json");
  await mkdir(shippedDir);
  await mkdir(importedDir, { recursive: true });
  reads.counting = false;
  reads.paths = [];
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const load = () => loadInstalled({ shippedDir, importedDir, recordsFile });
const folder = { kind: "folder", path: "a folder" } as const;
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const mkfifo = (path: string) => execFileSync("mkfifo", [path]);
const ids = (installed: InstalledMicroapps) => installed.list().map((m) => m.id);
const entries = async (dir: string) => (await readdir(dir)).sort();
const readRecords = async (): Promise<Record<string, unknown>[]> => JSON.parse(await readFile(recordsFile, "utf8"));

// A microapp folder with a valid lobby.json and page.html at `at`.
async function app(at: string, fields: Record<string, unknown> = {}): Promise<string> {
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "lobby.json"), JSON.stringify({ id: "imported", name: "Imported", version: "1.0.0", description: "", page: "page.html", permissions: [], ...fields }));
  await writeFile(join(at, "page.html"), PAGE);
  return at;
}

// Every entry under dir by lstat: the plain files and their bytes, the folders, and any link.
async function walk(dir: string): Promise<{ files: number; bytes: number; links: number; folders: string[]; fileModes: number[] }> {
  const out = { files: 0, bytes: 0, links: 0, folders: [dir], fileModes: [] as number[] };
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    const entry = await lstat(path);
    if (entry.isSymbolicLink()) out.links++;
    else if (entry.isDirectory()) {
      const inner = await walk(path);
      out.files += inner.files;
      out.bytes += inner.bytes;
      out.links += inner.links;
      out.folders.push(...inner.folders);
      out.fileModes.push(...inner.fileModes);
    } else if (entry.isFile()) {
      out.files++;
      out.bytes += entry.size;
      out.fileModes.push(entry.mode & 0o777);
    }
  }
  return out;
}

// A refused install leaves importedDir and installed.json as they were, and no listener heard anything.
async function refusedLeavesNothing(from: string): Promise<string> {
  const installed = await load();
  const before = await entries(importedDir);
  const heard = vi.fn();
  installed.onChange(heard);
  let message = "";
  await installed.install(from, folder).then(
    () => { throw new Error("the install was not refused"); },
    (e: Error) => { message = e.message; },
  );
  expect(await entries(importedDir)).toEqual(before);
  await expect(stat(recordsFile)).rejects.toThrow();
  expect(heard).not.toHaveBeenCalled();
  expect(ids(installed)).toEqual([]);
  expect(message).not.toContain(tmp);
  expect(message).not.toContain(sep + "private" + sep);
  return message;
}

describe("installed", () => {
  it("a shipped microapp and an imported one are both listed, shipped first", async () => {
    await app(join(shippedDir, "zz-shipped"), { id: "zz-shipped", name: "Zz shipped" });
    const from = await app(join(tmp, "from"), { id: "aa-imported", name: "Aa imported" });
    const installed = await load();
    await installed.install(from, folder);
    expect(ids(installed)).toEqual(["zz-shipped", "aa-imported"]);
    expect(installed.get("aa-imported")?.dir).toBe(join(importedDir, "aa-imported"));
    expect(installed.sourceOf("zz-shipped")).toEqual({ kind: "shipped" });
    expect(installed.sourceOf("aa-imported")).toEqual(folder);
    const again = await load();
    expect(ids(again)).toEqual(["zz-shipped", "aa-imported"]);
    expect(again.changedOnDisk()).toEqual([]);
  });

  it("imported microapps are listed by name, ties broken by id", async () => {
    const installed = await load();
    for (const [id, name] of [["b-app", "Same"], ["c-app", "Alpha"], ["a-app", "Same"]] as const) {
      await installed.install(await app(join(tmp, `from-${id}`), { id, name }), folder);
    }
    expect(ids(installed)).toEqual(["c-app", "a-app", "b-app"]);
    expect(ids(await load())).toEqual(["c-app", "a-app", "b-app"]);
  });

  it("a folder copied into the imported location by hand, with no record, is not listed and holds nothing", async () => {
    await app(join(shippedDir, "shipped"), { id: "shipped", permissions: ["sessions"] });
    await cp(join(fixtures, "both"), join(importedDir, "both"), { recursive: true });
    const installed = await load();
    expect(ids(installed)).toEqual(["shipped"]);
    expect(installed.get("both")).toBeUndefined();
    expect(installed.changedOnDisk()).toEqual([]);
    expect(installed.sourceOf("both")).toBeUndefined();
    const grants = await loadGrants(join(tmp, "data"), installed, { firstSightGrant: (id) => installed.sourceOf(id)?.kind === "shipped" });
    expect(grants.has("both", "sessions")).toBe(false);
    expect(grants.keys("both")).toEqual([]);
    expect(grants.has("shipped", "sessions")).toBe(true);
    expect(Object.keys(JSON.parse(await readFile(join(tmp, "data", "grants.json"), "utf8")))).toEqual(["shipped"]);
  });

  it("a manifest edited on disk after approval is not listed and is in changedOnDisk", async () => {
    const from = await app(join(tmp, "from"), { name: "Edited later" });
    await (await load()).install(from, folder);
    const manifest = join(importedDir, "imported", "lobby.json");
    const text = await readFile(manifest, "utf8");
    await writeFile(manifest, text.replace("1.0.0", "1.0.1"));
    const installed = await load();
    expect(ids(installed)).toEqual([]);
    expect(installed.get("imported")).toBeUndefined();
    expect(installed.changedOnDisk()).toEqual([{ id: "imported", name: "Edited later" }]);
    expect(installed.sourceOf("imported")).toEqual(folder);
  });

  it("a recorded microapp whose lobby.json is missing or no longer parses is in changedOnDisk under its id", async () => {
    const installed = await load();
    await installed.install(await app(join(tmp, "from-a"), { id: "gone" }), folder);
    await installed.install(await app(join(tmp, "from-b"), { id: "broken" }), folder);
    await rm(join(importedDir, "gone", "lobby.json"));
    await writeFile(join(importedDir, "broken", "lobby.json"), "{");
    const again = await load();
    expect(ids(again)).toEqual([]);
    expect(again.changedOnDisk()).toEqual([{ id: "gone", name: "gone" }, { id: "broken", name: "broken" }]);
  });

  it("collides-glance, imported with the id glance, is not listed while the shipped glance is", async () => {
    await app(join(shippedDir, "glance"), { id: "glance", name: "Glance" });
    const installed = await load();
    await installed.install(join(fixtures, "collides-glance"), folder);
    for (const view of [installed, await load()]) {
      expect(ids(view)).toEqual(["glance"]);
      expect(view.get("glance")?.dir.startsWith(shippedDir + sep)).toBe(true);
      expect(view.get("glance")?.name).toBe("Glance");
      expect(view.sourceOf("glance")).toEqual({ kind: "shipped" });
      expect(view.changedOnDisk()).toEqual([]);
    }
  });

  it("install copies inside-links with each link replaced by what it points at", async () => {
    const from = await app(join(tmp, "from"));
    await mkdir(join(from, "assets"));
    await writeFile(join(from, "assets", "a.txt"), "some text");
    await symlink("page.html", join(from, "page-link.html"));
    await symlink("assets", join(from, "assets-link"));
    await (await load()).install(from, folder);
    const copy = join(importedDir, "imported");
    const found = await walk(copy);
    expect(found.links).toBe(0);
    expect(await readFile(join(copy, "page-link.html"))).toEqual(await readFile(join(from, "page.html")));
    expect((await lstat(join(copy, "assets-link", "a.txt"))).isFile()).toBe(true);
    const report = await checkFolder(from, LIMITS);
    expect(report.ok).toBe(true);
    expect({ files: found.files, bytes: found.bytes }).toEqual({ files: report.files, bytes: report.bytes });
  });

  it("install leaves out the root .git folder and copies a nested .git as ordinary files", async () => {
    const from = await app(join(tmp, "from"));
    await mkdir(join(from, ".git"));
    await writeFile(join(from, ".git", "HEAD"), "ref: refs/heads/main\n");
    await mkdir(join(from, "sub", ".git"), { recursive: true });
    await writeFile(join(from, "sub", ".git", "config"), "[core]\n");
    await (await load()).install(from, folder);
    const copy = join(importedDir, "imported");
    await expect(lstat(join(copy, ".git"))).rejects.toThrow();
    expect(await readFile(join(copy, "sub", ".git", "config"), "utf8")).toBe("[core]\n");
    const found = await walk(copy);
    const report = await checkFolder(from, LIMITS);
    expect({ files: found.files, bytes: found.bytes }).toEqual({ files: report.files, bytes: report.bytes });
  });

  it("install refuses a folder holding a link that leads outside and leaves nothing behind", async () => {
    await writeFile(join(tmp, "secret.txt"), "secret");
    const from = await app(join(tmp, "from"));
    await symlink("../secret.txt", join(from, "out"));
    expect(await refusedLeavesNothing(from)).toBe("A link in this folder points outside it.");
  });

  it("install refuses a folder holding a link loop and leaves nothing behind", async () => {
    const from = await app(join(tmp, "from"));
    await mkdir(join(from, "sub"));
    await symlink("..", join(from, "sub", "up"));
    expect(await refusedLeavesNothing(from)).toBe("A link in this folder leads in a loop or nowhere.");
    const pair = await app(join(tmp, "pair"));
    await symlink("b", join(pair, "a"));
    await symlink("a", join(pair, "b"));
    expect(await refusedLeavesNothing(pair)).toBe("A link in this folder leads in a loop or nowhere.");
  });

  it("install refuses a dangling link and leaves nothing behind", async () => {
    const from = await app(join(tmp, "from"));
    await symlink("nowhere.txt", join(from, "gone"));
    expect(await refusedLeavesNothing(from)).toBe("A link in this folder leads in a loop or nowhere.");
  });

  it.skipIf(POSIX_ONLY)("install refuses a FIFO and leaves nothing behind", async () => {
    const from = await app(join(tmp, "from"));
    mkfifo(join(from, "pipe"));
    expect(await refusedLeavesNothing(from)).toBe("This folder holds something that isn't a file or folder.");
  });

  it("install refuses a refused manifest, a missing one and a folder that cannot be read, and leaves nothing behind", async () => {
    expect(await refusedLeavesNothing(await app(join(tmp, "bad-id"), { id: "Not An Id" }))).toBe("The \"id\" in lobby.json isn't valid.");
    const missing = join(tmp, "missing");
    await mkdir(missing);
    await writeFile(join(missing, "page.html"), PAGE);
    expect(await refusedLeavesNothing(missing)).toBe("There's no lobby.json in this folder.");
    expect(await refusedLeavesNothing(join(tmp, "nowhere"))).toBe("Lobby couldn't read this folder.");
  });

  it("install with a shipped source is refused and leaves nothing behind", async () => {
    const from = await app(join(tmp, "from"));
    const installed = await load();
    const heard = vi.fn();
    installed.onChange(heard);
    await expect(installed.install(from, { kind: "shipped" })).rejects.toThrow("Only an imported microapp can be installed.");
    expect(await entries(importedDir)).toEqual([]);
    await expect(stat(recordsFile)).rejects.toThrow();
    expect(heard).not.toHaveBeenCalled();
    expect(ids(installed)).toEqual([]);
  });

  it("a record whose source is shipped or whose id is not a microapp id is ignored", async () => {
    const from = await app(join(tmp, "from"));
    await (await load()).install(from, folder);
    const [good] = await readRecords();
    const shippedRecord = { ...good, source: { kind: "shipped" } };
    const badId = { ...good, id: "../shipped" };
    await writeFile(recordsFile, JSON.stringify([shippedRecord, badId, "x", null]));
    const installed = await load();
    expect(ids(installed)).toEqual([]);
    expect(installed.get("imported")).toBeUndefined();
    expect(installed.changedOnDisk()).toEqual([]);
    expect(installed.sourceOf("imported")).toBeUndefined();
    expect(installed.sourceOf("../shipped")).toBeUndefined();
    await expect(installed.uninstall("imported")).rejects.toThrow("That microapp is not an imported one.");
    await expect(installed.uninstall("../shipped")).rejects.toThrow("That microapp is not an imported one.");
    expect(await readRecords()).toEqual([shippedRecord, badId, "x", null]);
    expect(await entries(importedDir)).toEqual(["imported"]);
    // An install of that id keeps the ignored records as they were.
    await installed.install(from, folder);
    expect(ids(installed)).toEqual(["imported"]);
    expect(installed.sourceOf("imported")).toEqual(folder);
    expect((await readRecords()).slice(0, 4)).toEqual([shippedRecord, badId, "x", null]);
  });

  it("uninstall removes the folder and the record, and onChange fires", async () => {
    const installed = await load();
    await installed.install(await app(join(tmp, "from-a"), { id: "keep" }), folder);
    await installed.install(await app(join(tmp, "from-b"), { id: "drop" }), folder);
    const heard = vi.fn();
    installed.onChange(heard);
    await installed.uninstall("drop");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(ids(installed)).toEqual(["keep"]);
    expect(installed.sourceOf("drop")).toBeUndefined();
    expect(await entries(importedDir)).toEqual(["keep"]);
    expect((await readRecords()).map((r) => r.id)).toEqual(["keep"]);
    expect(ids(await load())).toEqual(["keep"]);
    await expect(installed.uninstall("drop")).rejects.toThrow("That microapp is not an imported one.");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("a session source is recorded, listed, loaded back at start and uninstalled like any import", async () => {
    const installed = await load();
    const session = { kind: "session", digest: "d".repeat(64) } as const;
    await installed.install(await app(join(tmp, "arrived"), { id: "arrived" }), session);
    expect(ids(installed)).toEqual(["arrived"]);
    expect(installed.sourceOf("arrived")).toEqual(session);
    expect((await readRecords()).map((r) => r.source)).toEqual([session]);
    const again = await load();
    expect(ids(again)).toEqual(["arrived"]);
    expect(again.sourceOf("arrived")).toEqual(session);
    await again.uninstall("arrived");
    expect(ids(again)).toEqual([]);
    expect(await entries(importedDir)).toEqual([]);
  });

  it("uninstall of a shipped id is refused and removes nothing", async () => {
    await app(join(shippedDir, "glance"), { id: "glance" });
    const installed = await load();
    await installed.install(join(fixtures, "collides-glance"), folder);
    const records = await readFile(recordsFile, "utf8");
    const heard = vi.fn();
    installed.onChange(heard);
    await expect(installed.uninstall("glance")).rejects.toThrow("That microapp is not an imported one.");
    await expect(installed.uninstall("unknown")).rejects.toThrow("That microapp is not an imported one.");
    expect(await entries(shippedDir)).toEqual(["glance"]);
    expect(await entries(join(shippedDir, "glance"))).toEqual(["lobby.json", "page.html"]);
    expect(await entries(importedDir)).toEqual(["glance"]);
    expect(await readFile(recordsFile, "utf8")).toBe(records);
    expect(heard).not.toHaveBeenCalled();
    expect(ids(installed)).toEqual(["glance"]);
  });

  it.skipIf(POSIX_ONLY)("uninstall that cannot save its record is refused with words that hold no path", async () => {
    const installed = await load();
    await installed.install(await app(join(tmp, "from")), folder);
    const records = await readFile(recordsFile, "utf8");
    const heard = vi.fn();
    installed.onChange(heard);
    await chmod(dirname(recordsFile), 0o500);
    let message = "";
    try {
      await installed.uninstall("imported").then(
        () => { throw new Error("the uninstall was not refused"); },
        (e: Error) => { message = e.message; },
      );
    } finally {
      await chmod(dirname(recordsFile), 0o700);
    }
    expect(message).toBe("The list of installed microapps could not be saved, so nothing is removed.");
    expect(message).not.toContain(tmp);
    expect(message).not.toContain(sep);
    expect(await readFile(recordsFile, "utf8")).toBe(records);
    expect(await entries(importedDir)).toEqual(["imported"]);
    expect(ids(installed)).toEqual(["imported"]);
    expect(heard).not.toHaveBeenCalled();
  });

  it("installing an id already imported replaces its files and its record, and onChange fires once", async () => {
    const installed = await load();
    const first = await app(join(tmp, "first"), { name: "First" });
    await writeFile(join(first, "old.txt"), "old");
    await installed.install(first, folder);
    const heard = vi.fn();
    installed.onChange(heard);
    const second = await app(join(tmp, "second"), { name: "Second", version: "2.0.0" });
    const source = { kind: "folder", path: "another folder" } as const;
    await installed.install(second, source);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(await entries(importedDir)).toEqual(["imported"]);
    expect(await entries(join(importedDir, "imported"))).toEqual(["lobby.json", "page.html"]);
    const records = await readRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ id: "imported", version: "2.0.0", source, manifestDigest: sha256(await readFile(join(second, "lobby.json"))) });
    expect(installed.get("imported")?.name).toBe("Second");
    expect(installed.sourceOf("imported")).toEqual(source);
    expect((await load()).get("imported")?.version).toBe("2.0.0");
  });

  it("recordOf gives a listed imported microapp's record, read again at start, and nothing for a shipped one", async () => {
    await app(join(shippedDir, "zz-shipped"), { id: "zz-shipped", name: "Zz shipped" });
    const installed = await load();
    const from = await app(join(tmp, "from"));
    await installed.install(from, folder);
    const record = installed.recordOf("imported");
    expect(record).toMatchObject({ id: "imported", manifestDigest: sha256(await readFile(join(from, "lobby.json"))) });
    expect((await load()).recordOf("imported")).toEqual(record);
    expect(installed.recordOf("zz-shipped")).toBeUndefined();
    expect(installed.recordOf("not-installed")).toBeUndefined();
    // Installed again under the same id, it is another record.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await installed.install(await app(join(tmp, "again"), { name: "Again" }), folder);
    expect(installed.recordOf("imported")).not.toEqual(record);
  });

  it("changedRecordOf gives the record and folder of a microapp changed on disk, and nothing for a listed, unknown or shipped one", async () => {
    await app(join(shippedDir, "zz-shipped"), { id: "zz-shipped", name: "Zz shipped" });
    const first = await load();
    await first.install(await app(join(tmp, "from-changed"), { id: "changed" }), folder);
    await first.install(await app(join(tmp, "from-listed"), { id: "listed" }), folder);
    // An import under the shipped id, changed on disk too: the shipped one still answers to the id.
    await first.install(await app(join(tmp, "from-shipped"), { id: "zz-shipped" }), folder);
    const record = first.recordOf("changed");
    for (const id of ["changed", "zz-shipped"]) await writeFile(join(importedDir, id, "lobby.json"), JSON.stringify({ id, edited: true }));

    const installed = await load();
    expect(installed.changedOnDisk().map((c) => c.id)).toEqual(["changed", "zz-shipped"]);
    expect(installed.changedRecordOf("changed")).toEqual({ record, dir: join(importedDir, "changed") });
    for (const id of ["listed", "not-installed", "zz-shipped"]) expect(installed.changedRecordOf(id), id).toBeUndefined();
    // Everything else answers as before.
    expect(installed.get("changed")).toBeUndefined();
    expect(installed.recordOf("changed")).toBeUndefined();
    expect(ids(installed)).toEqual(["zz-shipped", "listed"]);
  });

  it.skipIf(POSIX_ONLY)("an install whose record cannot be saved puts back the folder it replaced and leaves nothing new", async () => {
    const installed = await load();
    const first = await app(join(tmp, "first"), { name: "First" });
    await writeFile(join(first, "old.txt"), "old");
    await installed.install(first, folder);
    const records = await readFile(recordsFile, "utf8");
    const heard = vi.fn();
    installed.onChange(heard);
    await chmod(dirname(recordsFile), 0o500);
    try {
      await expect(installed.install(await app(join(tmp, "second"), { name: "Second" }), folder)).rejects.toThrow("The microapp could not be copied in.");
    } finally {
      await chmod(dirname(recordsFile), 0o700);
    }
    expect(await entries(importedDir)).toEqual(["imported"]);
    expect(await entries(join(importedDir, "imported"))).toEqual(["lobby.json", "old.txt", "page.html"]);
    expect(await readFile(recordsFile, "utf8")).toBe(records);
    expect(heard).not.toHaveBeenCalled();
    expect(installed.get("imported")?.name).toBe("First");
    expect((await load()).get("imported")?.name).toBe("First");
  });

  it("an installed.json that cannot be read lists no imported microapp and install writes nothing", async () => {
    const from = await app(join(tmp, "from"));
    await (await load()).install(from, folder);
    for (const text of ["{", "{}", "\"x\""]) {
      await writeFile(recordsFile, text);
      const installed = await load();
      expect(ids(installed)).toEqual([]);
      expect(installed.sourceOf("imported")).toBeUndefined();
      await expect(installed.install(await app(join(tmp, "other"), { id: "other" }), folder)).rejects.toThrow("cannot be read");
      await expect(installed.uninstall("imported")).rejects.toThrow("cannot be read");
      expect(await readFile(recordsFile, "utf8")).toBe(text);
      expect(await entries(importedDir)).toEqual(["imported"]);
    }
  });

  it("an installed copy is owner only: installed.json 0600, its folders 0700 and its files 0600", async () => {
    const from = await app(join(tmp, "from"));
    await mkdir(join(from, "assets"), { mode: 0o755 });
    await writeFile(join(from, "assets", "a.txt"), "some text", { mode: 0o644 });
    await (await load()).install(from, folder);
    expectMode((await stat(recordsFile)), 0o600);
    const found = await walk(join(importedDir, "imported"));
    for (const dir of found.folders) expectMode(await stat(dir), 0o700);
    if (process.platform !== "win32") expect(found.fileModes).toEqual([0o600, 0o600, 0o600]);
    const [record] = await readRecords();
    expect(record).toEqual({
      id: "imported", version: "1.0.0", source: folder, approvedAt: expect.any(Number),
      manifestDigest: sha256(await readFile(join(importedDir, "imported", "lobby.json"))),
    });
  });

  it("an imported microapp gets firstSightGrant false: it holds nothing at first sight while a shipped one holds what it declares", async () => {
    await app(join(shippedDir, "shipped"), { id: "shipped", permissions: ["sessions"] });
    await (await load()).install(join(fixtures, "both"), folder);
    const installed = await load();
    expect(ids(installed)).toEqual(["shipped", "both"]);
    const grants = await loadGrants(join(tmp, "data"), installed, { firstSightGrant: (id) => installed.sourceOf(id)?.kind === "shipped" });
    expect(grants.has("both", "sessions")).toBe(false);
    expect(grants.has("shipped", "sessions")).toBe(true);
    expect(JSON.parse(await readFile(join(tmp, "data", "grants.json"), "utf8"))).toEqual({ shipped: { sessions: true }, both: { sessions: false } });
  });

  it.skipIf(POSIX_ONLY)("start reads no file of a microapp but its lobby.json", async () => {
    for (const at of [join(shippedDir, "shipped"), join(tmp, "from")]) {
      await app(at, { id: at.endsWith("from") ? "imported" : "shipped", widget: { file: "widget.html", sizes: ["small"] } });
      await writeFile(join(at, "widget.html"), PAGE);
      await mkdir(join(at, "assets"));
      await writeFile(join(at, "assets", "pic.svg"), "<svg/>");
    }
    await (await load()).install(join(tmp, "from"), folder);
    reads.counting = true;
    const installed = await load();
    reads.counting = false;
    expect(ids(installed)).toEqual(["shipped", "imported"]);
    const inside = reads.paths.filter((p) => p.startsWith(shippedDir + sep) || p.startsWith(importedDir + sep));
    expect(inside.every((p) => p.endsWith("/lobby.json"))).toBe(true);
    expect([...inside].sort()).toEqual([join(importedDir, "imported", "lobby.json"), join(shippedDir, "shipped", "lobby.json")]);
    expect(reads.paths.filter((p) => !inside.includes(p))).toEqual([recordsFile]);
  });

  it("an install or an uninstall reloads the board once", async () => {
    const installed = await load();
    let reloads = 0;
    const stop = reloadBoardOnChange(installed, { reload: () => { reloads++; } });
    await installed.install(await app(join(tmp, "from")), folder);
    expect(reloads).toBe(1);
    await installed.uninstall("imported");
    expect(reloads).toBe(2);
    stop();
    await installed.install(await app(join(tmp, "from")), folder);
    expect(reloads).toBe(2);
  });

  it("install and uninstall run in the order they were called, and a listener that throws stops neither the others nor the change", async () => {
    const installed = await load();
    const heard: string[] = [];
    installed.onChange(() => { throw new Error("listener"); });
    installed.onChange(() => heard.push(ids(installed).join(",")));
    const from = await app(join(tmp, "from"));
    await Promise.all([installed.install(from, folder), installed.uninstall("imported"), installed.install(from, folder)]);
    expect(heard).toEqual(["imported", "", "imported"]);
    expect(ids(installed)).toEqual(["imported"]);
  });
});
