import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderRegistry, type MicroappRegistry } from "../microapps/registry";
import { loadHeld, loadLayout, saveLayout } from "./layout";
import { expectMode } from "../../../test/mode";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");

let dir: string;
let registry: MicroappRegistry;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-layout-"));
  registry = await folderRegistry(fixtures);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const file = () => join(dir, "board.json");
const FIRST_START = ["both", "widget-only"];
const FIRST_BOARD = { widgets: [{ id: "both", size: "medium", column: 0, row: 0 }, { id: "widget-only", size: "small", column: 2, row: 0 }] };

describe("layout", () => {
  it("a missing file gives the first-start board and writes no file", async () => {
    expect(await loadLayout(dir, registry, FIRST_START)).toEqual(FIRST_BOARD);
    expect(await readdir(dir)).toEqual([]);
  });

  it("a first-start id that is not installed is left out", async () => {
    const layout = await loadLayout(dir, registry, ["nope", "widget-only", "both", "widget-only", "escapes"]);
    expect(layout).toEqual({ widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }, { id: "both", size: "medium", column: 1, row: 0 }] });
  });

  it("a first-start entry with a size starts at that size, and at the first size when the microapp has no such size", async () => {
    expect(await loadLayout(dir, registry, [{ id: "both", size: "large" }, { id: "widget-only", size: "large" }])).toEqual({ widgets: [
      { id: "both", size: "large", column: 0, row: 0 }, { id: "widget-only", size: "small", column: 2, row: 0 },
    ] });
  });

  it("a file with no widgets gives an empty board, not the first-start one", async () => {
    await writeFile(file(), JSON.stringify({ widgets: [] }));
    expect(await loadLayout(dir, registry, FIRST_START)).toEqual({ widgets: [] });
  });

  it("a saved entry whose microapp has no widget is its tile, one cell whatever size was saved", async () => {
    await writeFile(file(), JSON.stringify({ widgets: [{ id: "page-only", size: "large", column: 3, row: 1 }] }));
    expect(await loadLayout(dir, registry, FIRST_START)).toEqual({ widgets: [{ id: "page-only", size: "small", column: 3, row: 1 }] });
  });

  it("a saved widget whose microapp is gone is dropped", async () => {
    await writeFile(file(), JSON.stringify({ widgets: [
      { id: "gone", size: "small" }, { id: "widget-only", size: "small" },
      { id: "both", size: "large" }, { id: "widget-only", size: "small" }, "both", null, { id: 3, size: "small" }, { size: "small" },
    ] }));
    expect(await loadLayout(dir, registry, FIRST_START)).toEqual({ widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }, { id: "both", size: "large", column: 1, row: 0 }] });
  });

  it("a saved size its manifest no longer lists becomes the first listed size", async () => {
    await writeFile(file(), JSON.stringify({ widgets: [
      { id: "both", size: "small" }, { id: "widget-only", size: 7 },
    ] }));
    expect(await loadLayout(dir, registry, [])).toEqual({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }, { id: "widget-only", size: "small", column: 2, row: 0 }] });
    await writeFile(file(), JSON.stringify({ widgets: [{ id: "both" }] }));
    expect(await loadLayout(dir, registry, [])).toEqual({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] });
  });

  it("a file that is not valid JSON counts as missing", async () => {
    await writeFile(file(), "{ not json");
    expect(await loadLayout(dir, registry, FIRST_START)).toEqual(FIRST_BOARD);
    expect(await readFile(file(), "utf8")).toBe("{ not json");
  });

  it("save then load gives the same order, sizes and places", async () => {
    const layout = { widgets: [{ id: "widget-only", size: "small" as const, column: 4, row: 3 }, { id: "both", size: "large" as const, column: 0, row: 1 }] };
    await saveLayout(dir, layout);
    expectMode((await stat(file())), 0o600);
    expect(await readdir(dir)).toEqual(["board.json"]);
    expect(await loadLayout(dir, registry, FIRST_START)).toEqual(layout);
    expect(await readFile(file(), "utf8")).toBe(`${JSON.stringify(layout, null, 2)}\n`);
  });

  it("valid JSON that is not an object with a widgets array counts as missing", async () => {
    for (const text of ["[]", "null", "\"x\"", "{ \"widgets\": 3 }", "{}", "{ \"widgets\": {} }"]) {
      await writeFile(file(), text);
      expect(await loadLayout(dir, registry, FIRST_START), text).toEqual(FIRST_BOARD);
      expect(await readFile(file(), "utf8"), text).toBe(text);
    }
  });

  it("a file that cannot be read counts as missing", async () => {
    await rm(dir, { recursive: true, force: true });
    await writeFile(dir, "");
    expect(await loadLayout(dir, registry, FIRST_START)).toEqual(FIRST_BOARD);
  });

  it("saveLayout keeps only id, size and place of each entry", async () => {
    await saveLayout(dir, { widgets: [{ id: "both", size: "large", column: 1, row: 2, extra: "x" } as never] });
    expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({ widgets: [{ id: "both", size: "large", column: 1, row: 2 }] });
  });

  it("a saved place is kept; one that is not a place, or overlaps an earlier widget, is settled to a free one", async () => {
    await writeFile(file(), JSON.stringify({ widgets: [
      { id: "both", size: "medium", column: 3, row: 2 }, { id: "widget-only", size: "small", column: 4, row: 2 },
    ] }));
    expect(await loadLayout(dir, registry, [])).toEqual({ widgets: [
      { id: "both", size: "medium", column: 3, row: 2 }, { id: "widget-only", size: "small", column: 4, row: 1 },
    ] });
    await writeFile(file(), JSON.stringify({ widgets: [{ id: "both", size: "medium", column: -1, row: 1.5 }] }));
    expect(await loadLayout(dir, registry, [])).toEqual({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] });
  });

  it("loadHeld keeps the saved entry of a blocked microapp in file order, and nothing for a listed, gone or unblocked id, or for a missing file", async () => {
    // A blocked id is one the fixture registry does not list and the predicate names.
    const blocked = (id: string) => id.startsWith("held-") || id === "widget-only";
    expect(await loadHeld(dir, registry, blocked)).toEqual([]);
    await writeFile(file(), "{ not json");
    expect(await loadHeld(dir, registry, blocked)).toEqual([]);
    const saved = { widgets: [
      { id: "held-a", size: "large", column: 3, row: 1 },
      { id: "widget-only", size: "small", column: 0, row: 0 },
      { id: "gone", size: "small", column: 1, row: 1 },
      { id: "page-only", size: "small" },
      { id: "held-b", size: 7, column: -1, row: 2, extra: "x" },
      { id: "widget-only", size: "small" }, { id: "held-a", size: "small" }, "held-c", null, { size: "small" },
      { id: "both", size: "medium", column: 1, row: 0 },
      { id: "held-c", column: 1 },
    ] };
    await writeFile(file(), JSON.stringify(saved));
    const held = await loadHeld(dir, registry, blocked);
    expect(held).toEqual([
      { id: "held-a", size: "large", column: 3, row: 1, at: 0 },
      { id: "held-b", at: 3 },
      { id: "held-c", at: 5 },
    ]);
    expect(await readFile(file(), "utf8")).toBe(JSON.stringify(saved));
    expect(await readdir(dir)).toEqual(["board.json"]);
    // Each held entry at its `at` gives back the file's order of the entries kept and held.
    await saveLayout(dir, await loadLayout(dir, registry, []), held);
    expect((JSON.parse(await readFile(file(), "utf8")) as { widgets: { id: string }[] }).widgets.map((w) => w.id))
      .toEqual(["held-a", "widget-only", "page-only", "held-b", "both", "held-c"]);
  });

  it("saveLayout writes held entries in their place in the order, and nothing held writes board.json as before", async () => {
    const layout = { widgets: [{ id: "widget-only", size: "small" as const, column: 0, row: 0 }, { id: "both", size: "medium" as const, column: 1, row: 0 }] };
    await saveLayout(dir, layout, []);
    expect(await readFile(file(), "utf8")).toBe(`${JSON.stringify(layout, null, 2)}\n`);
    await saveLayout(dir, layout, [{ id: "last", at: 3 }, { id: "first", size: "large", column: 3, row: 1, at: 0 }]);
    expect(await readFile(file(), "utf8")).toBe(`${JSON.stringify({ widgets: [
      { id: "first", size: "large", column: 3, row: 1 }, ...layout.widgets, { id: "last" },
    ] }, null, 2)}\n`);
    expectMode((await stat(file())), 0o600);
  });
});
