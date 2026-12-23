import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { BOARD_COLUMNS, cellsFor } from "../shared/board-places";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadHeld, loadLayout, type BoardLayout } from "./board/layout";
import { COMMAND_NAMES, createCommands, type Result, type Surfaces, type Where } from "./commands";
import { folderRegistry, type MicroappRegistry } from "./microapps/registry";

// These need what Windows does not have (ADR 0070): a save made to fail by chmod, a FIFO, a file name Windows refuses,
// a relative path to another drive, or an executable script.
const POSIX_ONLY = process.platform === "win32";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../test/fixtures/microapps");

let dir: string;
let registry: MicroappRegistry;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-commands-"));
  registry = await folderRegistry(fixtures);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// A surface that remembers what is open and records each call.
function fakeSurfaces(): Surfaces & { calls: unknown[][]; opened: Map<string, Where> } {
  const opened = new Map<string, Where>();
  const calls: unknown[][] = [];
  return {
    calls, opened,
    where: (id) => opened.get(id) ?? "no",
    open: async (id, where) => { calls.push(["open", id, where]); opened.set(id, where); },
    close: async (id) => { calls.push(["close", id]); opened.delete(id); },
    bringForward: () => { calls.push(["bringForward"]); },
  };
}

const EMPTY: BoardLayout = { widgets: [] };

function setup(layout: BoardLayout = EMPTY, surfaces: Surfaces = fakeSurfaces(), configDir = dir) {
  const commands = createCommands({ registry, dir: configDir, layout, surfaces });
  const changes: BoardLayout[] = [];
  commands.onBoardChange((l) => changes.push(l));
  return { commands, changes, surfaces };
}

const boardFile = () => join(dir, "board.json");
const savedBoard = async (): Promise<unknown> => JSON.parse(await readFile(boardFile(), "utf8"));

function refused(result: Result<unknown>): string {
  expect(result.ok).toBe(false);
  const reason = (result as { reason: string }).reason;
  expect(typeof reason).toBe("string");
  expect(reason.length).toBeGreaterThan(0);
  expect(reason).not.toContain("/");
  expect(reason).not.toContain(basename(dir));
  return reason;
}

function value<T>(result: Result<unknown>): T {
  expect(result).toMatchObject({ ok: true });
  return (result as { value: T }).value;
}

const TAKES_INPUT = ["add_widget", "remove_widget", "move_widget", "open_microapp", "close_microapp"];

// The fixtures, with each id in `hidden` unlisted and blocked, as a microapp changed on disk is, until the test lists
// it (an approval) or unblocks it (a removal).
function gated(hidden: string[]) {
  const unlisted = new Set(hidden);
  const blockedIds = new Set(hidden);
  const gatedRegistry: MicroappRegistry = {
    list: () => registry.list().filter((m) => !unlisted.has(m.id)),
    get: (id) => (unlisted.has(id) ? undefined : registry.get(id)),
  };
  return {
    registry: gatedRegistry,
    blocked: (id: string) => blockedIds.has(id),
    list: (id: string) => { unlisted.delete(id); blockedIds.delete(id); },
    unblock: (id: string) => { blockedIds.delete(id); },
  };
}

// board.json as given, loaded as index.ts loads it at start, and the commands over it.
async function heldSetup(saved: unknown[], hidden: string[], opts: { removing?(id: string): boolean } = {}) {
  await writeFile(boardFile(), JSON.stringify({ widgets: saved }));
  const gate = gated(hidden);
  const layout = await loadLayout(dir, gate.registry, []);
  const held = await loadHeld(dir, gate.registry, gate.blocked);
  const commands = createCommands({ registry: gate.registry, dir, layout, surfaces: fakeSurfaces(), held, blocked: gate.blocked,
    ...(opts.removing ? { removing: opts.removing } : {}) });
  const changes: BoardLayout[] = [];
  commands.onBoardChange((l) => changes.push(l));
  return { commands, changes, gate };
}

type Entry = { id: string; size?: string; column?: number; row?: number };
const savedEntries = async (): Promise<Entry[]> => ((await savedBoard()) as { widgets: Entry[] }).widgets;
const board = async (commands: { run: (name: string, input: unknown) => Promise<Result<unknown>> }) =>
  value<BoardLayout>(await commands.run("read_board", undefined));

describe("commands", () => {
  it("list_microapps reports onBoard and open for each", async () => {
    const surfaces = fakeSurfaces();
    surfaces.opened.set("page-only", "outside");
    const { commands } = setup({ widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }] }, surfaces);
    expect(value(await commands.run("list_microapps", undefined))).toEqual([
      { id: "agent-probe", name: "Agent probe", description: "A fixture that starts a read-only agent task and shows what comes back.", hasWidget: true, hasPage: false, sizes: ["small"], onBoard: false, open: "no" },
      { id: "both", name: "Both", description: "A fixture with a page and a widget.", hasWidget: true, hasPage: true, sizes: ["medium", "large"], onBoard: false, open: "no" },
      { id: "builds-at-import", name: "Builds at import", description: "A fixture whose package.json has an install script that would write a marker file.", hasWidget: false, hasPage: true, sizes: ["small"], onBoard: false, open: "no" },
      { id: "glance", name: "Collides with glance", description: "A fixture whose id is glance, the id the session glance shipped with.", hasWidget: false, hasPage: true, sizes: ["small"], onBoard: false, open: "no" },
      { id: "command-probe", name: "Command probe", description: "A fixture that runs one command and shows what comes back.", hasWidget: true, hasPage: false, sizes: ["small"], onBoard: false, open: "no" },
      { id: "full-manifest", name: "Full manifest", description: "A fixture that uses every field of the manifest.", hasWidget: false, hasPage: true, sizes: ["small"], onBoard: false, open: "no", ownSessionControls: true },
      { id: "intruder", name: "Intruder", description: "A fixture that asks for nothing and tries what a microapp may not do.", hasWidget: true, hasPage: false, sizes: ["small"], onBoard: false, open: "no" },
      { id: "keeps-state", name: "Keeps state", description: "A fixture whose page keeps typed text and a counter.", hasWidget: false, hasPage: true, sizes: ["small"], onBoard: false, open: "no" },
      { id: "media-probe", name: "Media probe", description: "A fixture whose page and widget ask for the camera and the microphone when the test calls ask.", hasWidget: true, hasPage: true, sizes: ["small"], onBoard: false, open: "no" },
      { id: "net-probe", name: "Net probe", description: "A fixture that declares two outside domains; the test makes its fetches.", hasWidget: true, hasPage: false, sizes: ["small"], onBoard: false, open: "no" },
      { id: "page-only", name: "Page only", description: "A fixture with a page and no widget.", hasWidget: false, hasPage: true, sizes: ["small"], onBoard: false, open: "outside" },
      { id: "peer-probe", name: "Peer probe", description: "A fixture whose pages try a peer connection and WebTransport when the test calls them.", hasWidget: true, hasPage: true, sizes: ["small"], onBoard: false, open: "no" },
      { id: "session-probe", name: "Session probe", description: "A fixture that declares shared sessions and holds a host.js.", hasWidget: false, hasPage: true, sizes: ["small"], onBoard: false, open: "no" },
      { id: "sessions-probe", name: "Sessions probe", description: "A fixture that prints the sessions feed as text.", hasWidget: true, hasPage: false, sizes: ["medium"], onBoard: false, open: "no" },
      { id: "state-probe", name: "State probe", description: "A fixture that shows the note it keeps in its state.", hasWidget: true, hasPage: false, sizes: ["small"], onBoard: false, open: "no" },
      { id: "tool-probe", name: "Tool probe", description: "A fixture that serves one tool, echo, and tries to serve one it does not list.", hasWidget: true, hasPage: false, sizes: ["small"], onBoard: false, open: "no" },
      { id: "tool-user", name: "Tool user", description: "A fixture that declares the use of the tool-probe's echo; the test makes its calls.", hasWidget: true, hasPage: false, sizes: ["small"], onBoard: false, open: "no" },
      { id: "widget-only", name: "Widget only", description: "A fixture with a widget and no page.", hasWidget: true, hasPage: false, sizes: ["small"], onBoard: true, open: "no" },
    ]);
  });

  it("add_widget without a size uses the first listed size, and without a place takes the first free one", async () => {
    const { commands } = setup({ widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }] });
    const both = { widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }, { id: "both", size: "medium", column: 1, row: 0 }] };
    expect(value(await commands.run("add_widget", { id: "both" }))).toEqual(both);
    expect(await savedBoard()).toEqual(both);
    const { commands: other } = setup();
    expect(value(await other.run("add_widget", { id: "both", size: "large", extra: 1, unused: undefined }))).toEqual({ widgets: [{ id: "both", size: "large", column: 0, row: 0 }] });
  });

  it("add_widget at a place puts it there, and a widget it lands on moves to the free place nearest it", async () => {
    const { commands } = setup({ widgets: [{ id: "widget-only", size: "small", column: 3, row: 2 }] });
    expect(value(await commands.run("add_widget", { id: "both", column: 3, row: 2 }))).toEqual({ widgets: [
      { id: "widget-only", size: "small", column: 3, row: 1 }, { id: "both", size: "medium", column: 3, row: 2 },
    ] });
  });

  it("add_widget refuses a place that is not a whole column under 5 and a whole row, or only half of one", async () => {
    const { commands, changes } = setup();
    for (const place of [{ column: -1, row: 0 }, { column: 5, row: 0 }, { column: 0.5, row: 0 }, { column: 0, row: "1" }, { column: 0 }, { row: 2 }]) {
      refused(await commands.run("add_widget", { id: "both", ...place }));
    }
    expect(changes).toEqual([]);
  });

  it("add_widget at a size the manifest does not list is refused", async () => {
    const { commands, changes } = setup();
    for (const size of ["small", "huge", 3, null]) refused(await commands.run("add_widget", { id: "both", size }));
    expect(value(await commands.run("read_board", undefined))).toEqual(EMPTY);
    expect(changes).toEqual([]);
    expect(existsSync(boardFile())).toBe(false);
  });

  it("adding a widget that is already on the board is refused", async () => {
    const { commands } = setup({ widgets: [{ id: "both", size: "large", column: 0, row: 0 }] });
    refused(await commands.run("add_widget", { id: "both" }));
    expect(value(await commands.run("read_board", undefined))).toEqual({ widgets: [{ id: "both", size: "large", column: 0, row: 0 }] });
  });

  it("add_widget for a microapp with no widget of its own puts its tile on the board, one cell and no other size", async () => {
    const { commands } = setup();
    refused(await commands.run("add_widget", { id: "page-only", size: "large" }));
    const tile = { widgets: [{ id: "page-only", size: "small", column: 2, row: 1 }] };
    expect(value(await commands.run("add_widget", { id: "page-only", column: 2, row: 1 }))).toEqual(tile);
    expect(await savedBoard()).toEqual(tile);
    refused(await commands.run("add_widget", { id: "page-only" }));
    refused(await commands.run("move_widget", { id: "page-only", size: "medium" }));
    expect(value(await commands.run("move_widget", { id: "page-only", column: 0, row: 0 }))).toEqual({ widgets: [{ id: "page-only", size: "small", column: 0, row: 0 }] });
    expect(value(await commands.run("remove_widget", { id: "page-only" }))).toEqual(EMPTY);
  });

  it("add_widget for a microapp that is not installed is refused", async () => {
    const { commands } = setup();
    refused(await commands.run("add_widget", { id: "escapes" }));
    refused(await commands.run("add_widget", { id: "nope" }));
    expect(existsSync(boardFile())).toBe(false);
  });

  it("remove_widget of one not on the board is refused", async () => {
    const { commands, changes } = setup({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] });
    refused(await commands.run("remove_widget", { id: "widget-only" }));
    refused(await commands.run("remove_widget", { id: "nope" }));
    expect(changes).toEqual([]);
    expect(value(await commands.run("remove_widget", { id: "both" }))).toEqual(EMPTY);
    expect(await savedBoard()).toEqual(EMPTY);
  });

  it("move_widget puts a widget on any cell, held inside the columns, and resizes it in place", async () => {
    const { commands } = setup({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }, { id: "widget-only", size: "small", column: 2, row: 0 }] });
    expect(value(await commands.run("move_widget", { id: "widget-only", column: 4, row: 3 }))).toEqual({ widgets: [
      { id: "both", size: "medium", column: 0, row: 0 }, { id: "widget-only", size: "small", column: 4, row: 3 },
    ] });
    expect(value(await commands.run("move_widget", { id: "both", column: 4, row: 1 }))).toEqual({ widgets: [
      { id: "both", size: "medium", column: 3, row: 1 }, { id: "widget-only", size: "small", column: 4, row: 3 },
    ] });
    expect(value(await commands.run("move_widget", { id: "both", size: "large" }))).toEqual({ widgets: [
      { id: "both", size: "large", column: 3, row: 1 }, { id: "widget-only", size: "small", column: 4, row: 3 },
    ] });
    // Grown over the small one, which moves to the free place nearest it.
    const grown = value<BoardLayout>(await commands.run("move_widget", { id: "both", column: 3, row: 2 }));
    expect(grown.widgets[0]).toEqual({ id: "both", size: "large", column: 3, row: 2 });
    expect(grown.widgets[1]).not.toMatchObject({ column: 4, row: 3 });
    expect(await savedBoard()).toEqual(grown);
  });

  it("move_widget onto a widget of its size swaps the two", async () => {
    const { commands: two } = setup({ widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }, { id: "command-probe", size: "small", column: 4, row: 2 }] });
    expect(value(await two.run("move_widget", { id: "widget-only", column: 4, row: 2 }))).toEqual({ widgets: [
      { id: "widget-only", size: "small", column: 4, row: 2 }, { id: "command-probe", size: "small", column: 0, row: 0 },
    ] });
  });

  it("move_widget with neither place nor size is refused", async () => {
    const { commands, changes } = setup({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] });
    refused(await commands.run("move_widget", { id: "both" }));
    refused(await commands.run("move_widget", { id: "both", column: undefined, row: undefined, size: undefined }));
    expect(changes).toEqual([]);
  });

  it("open_microapp for a microapp with no page is refused", async () => {
    const surfaces = fakeSurfaces();
    const { commands } = setup(EMPTY, surfaces);
    refused(await commands.run("open_microapp", { id: "widget-only" }));
    refused(await commands.run("open_microapp", { id: "nope" }));
    expect(surfaces.calls).toEqual([]);
  });

  it("open_microapp defaults to inside", async () => {
    const surfaces = fakeSurfaces();
    const { commands } = setup(EMPTY, surfaces);
    expect(value(await commands.run("open_microapp", { id: "both" }))).toEqual({ id: "both", where: "inside" });
    expect(value(await commands.run("open_microapp", { id: "page-only", where: "outside" }))).toEqual({ id: "page-only", where: "outside" });
    expect(surfaces.calls).toEqual([["open", "both", "inside"], ["open", "page-only", "outside"]]);
  });

  it("a microapp being removed is neither opened nor added, while closing it and taking its widget off still work", async () => {
    const surfaces = fakeSurfaces();
    const removing = new Set<string>();
    const commands = createCommands({ registry, dir, layout: { widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] }, surfaces,
      removing: (id) => removing.has(id) });
    await surfaces.open("both", "inside");
    removing.add("both");
    expect(await commands.run("open_microapp", { id: "both" })).toEqual({ ok: false, reason: "That microapp is being removed." });
    expect(value(await commands.run("close_microapp", { id: "both" }))).toEqual({ id: "both" });
    expect(value(await commands.run("remove_widget", { id: "both" }))).toEqual({ widgets: [] });
    expect(await commands.run("add_widget", { id: "both" })).toEqual({ ok: false, reason: "That microapp is being removed." });
    expect(surfaces.calls).toEqual([["open", "both", "inside"], ["close", "both"]]);
    // Another microapp is not held up, and once the removal is over neither is this one.
    expect(value(await commands.run("open_microapp", { id: "page-only" }))).toEqual({ id: "page-only", where: "inside" });
    removing.delete("both");
    expect((await commands.run("add_widget", { id: "both" })).ok).toBe(true);
  });

  it("a where that is neither inside nor outside is refused", async () => {
    const surfaces = fakeSurfaces();
    const { commands } = setup(EMPTY, surfaces);
    for (const where of ["elsewhere", "Inside", null, 1]) refused(await commands.run("open_microapp", { id: "both", where }));
    expect(surfaces.calls).toEqual([]);
  });

  it("an unknown command name is refused", async () => {
    const { commands } = setup();
    for (const name of ["nope", "constructor", "toString", "__proto__", "hasOwnProperty", "", "LIST_MICROAPPS", 3, null, undefined]) {
      refused(await commands.run(name as string, { id: "both" }));
    }
  });

  it("an input that is a string, an array or null is refused for every command that takes one", async () => {
    const { commands, changes } = setup({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] });
    for (const name of TAKES_INPUT) {
      for (const input of ["both", ["both"], null, undefined, 3, true, { id: 3 }, {}]) {
        refused(await commands.run(name, input));
      }
    }
    expect(changes).toEqual([]);
    for (const name of ["list_microapps", "read_board", "bring_forward"]) {
      for (const input of ["x", [1], null, undefined, { id: 3 }]) expect((await commands.run(name, input)).ok, name).toBe(true);
    }
  });

  it("each change is in board.json before run resolves, and onBoardChange fired once", async () => {
    const { commands, changes } = setup();
    const steps: [string, unknown, BoardLayout][] = [
      ["add_widget", { id: "both" }, { widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] }],
      ["add_widget", { id: "widget-only" }, { widgets: [{ id: "both", size: "medium", column: 0, row: 0 }, { id: "widget-only", size: "small", column: 2, row: 0 }] }],
      ["move_widget", { id: "widget-only", column: 1, row: 2 }, { widgets: [{ id: "both", size: "medium", column: 0, row: 0 }, { id: "widget-only", size: "small", column: 1, row: 2 }] }],
      ["remove_widget", { id: "both" }, { widgets: [{ id: "widget-only", size: "small", column: 1, row: 2 }] }],
    ];
    for (const [i, [name, input, expected]] of steps.entries()) {
      const result = await commands.run(name, input);
      expect(value(result)).toEqual(expected);
      expect(await savedBoard()).toEqual(expected);
      expect(changes).toHaveLength(i + 1);
      expect(changes[i]).toEqual(expected);
    }
  });

  it("a listener that throws does not make a saved change report failure, and the other listeners still run", async () => {
    const { commands, changes } = setup();
    commands.onBoardChange(() => { throw new Error("listener failed"); });
    const after: BoardLayout[] = [];
    commands.onBoardChange((l) => after.push(l));
    const expected = { widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] };
    expect(value(await commands.run("add_widget", { id: "both" }))).toEqual(expected);
    expect(await savedBoard()).toEqual(expected);
    expect(changes).toEqual([expected]);
    expect(after).toEqual([expected]);
  });

  it("two runs started together apply in the order they were started", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const surfaces: Surfaces = { ...fakeSurfaces(), open: () => held };
    const { commands, changes } = setup(EMPTY, surfaces);
    const order: string[] = [];
    const opening = commands.run("open_microapp", { id: "both" }).then((r) => { order.push("open"); return r; });
    const adding = commands.run("add_widget", { id: "both" }).then((r) => { order.push("add"); return r; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toEqual([]);
    expect(changes).toEqual([]);
    expect(existsSync(boardFile())).toBe(false);
    release();
    const [opened, added] = await Promise.all([opening, adding]);
    expect(order).toEqual(["open", "add"]);
    expect(value(opened)).toEqual({ id: "both", where: "inside" });
    expect(value(added)).toEqual({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] });
    expect(changes).toHaveLength(1);
  });

  it("an unknown name and a command after a failed one wait their turn and still run", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const surfaces: Surfaces = { ...fakeSurfaces(), open: () => held };
    const { commands } = setup(EMPTY, surfaces);
    const order: string[] = [];
    const opening = commands.run("open_microapp", { id: "both" }).then(() => order.push("open"));
    const unknown = commands.run("nope", {}).then(() => order.push("nope"));
    const failing = commands.run("add_widget", { id: "page-only" }).then(() => order.push("refused"));
    const adding = commands.run("add_widget", { id: "both" }).then(() => order.push("add"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toEqual([]);
    release();
    await Promise.all([opening, unknown, failing, adding]);
    expect(order).toEqual(["open", "nope", "refused", "add"]);
  });

  it("a surface that throws comes back as a refusal", async () => {
    const secret = "/tmp/secret/path";
    const throwing: Surfaces = {
      where: () => { throw new Error(secret); },
      open: async () => { throw new Error(secret); },
      close: () => Promise.reject(new Error(secret)),
      bringForward: () => { throw new Error(secret); },
    };
    const { commands } = setup(EMPTY, throwing);
    for (const [name, input] of [["open_microapp", { id: "both" }], ["close_microapp", { id: "both" }], ["bring_forward", undefined], ["list_microapps", undefined]] as const) {
      expect(refused(await commands.run(name, input)), name).not.toContain("secret");
    }
    const openThenClose: Surfaces = { ...fakeSurfaces(), where: () => "inside", close: async () => { throw new Error(secret); } };
    refused(await setup(EMPTY, openThenClose).commands.run("close_microapp", { id: "both" }));
    // A command that failed does not stop the next one.
    expect(value(await commands.run("add_widget", { id: "both" }))).toEqual({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] });
  });

  it("open, close, bring forward, list and read neither write board.json nor fire onBoardChange", async () => {
    const surfaces = fakeSurfaces();
    const { commands, changes } = setup({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] }, surfaces);
    expect(value(await commands.run("open_microapp", { id: "both", where: "outside" }))).toEqual({ id: "both", where: "outside" });
    expect(value(await commands.run("close_microapp", { id: "both" }))).toEqual({ id: "both" });
    refused(await commands.run("close_microapp", { id: "both" }));
    refused(await commands.run("close_microapp", { id: "nope" }));
    expect(value(await commands.run("bring_forward", undefined))).toBeNull();
    value(await commands.run("list_microapps", {}));
    value(await commands.run("read_board", {}));
    expect(surfaces.calls).toEqual([["open", "both", "outside"], ["close", "both"], ["bringForward"]]);
    expect(existsSync(boardFile())).toBe(false);
    expect(changes).toEqual([]);
  });

  it("a failed save is refused with no path, and the board stays as it was", async () => {
    const notAFolder = join(dir, "config-file");
    await writeFile(notAFolder, "");
    const start = { widgets: [{ id: "both", size: "medium" as const, column: 0, row: 0 }] };
    const { commands, changes } = setup(start, fakeSurfaces(), notAFolder);
    for (const [name, input] of [["add_widget", { id: "widget-only" }], ["remove_widget", { id: "both" }], ["move_widget", { id: "both", size: "large" }]] as const) {
      const reason = refused(await commands.run(name, input));
      expect(reason).not.toContain("config-file");
    }
    expect(value(await commands.run("read_board", undefined))).toEqual(start);
    expect(changes).toEqual([]);
  });

  it("the board returned, read or sent to listeners is a copy", async () => {
    const start = { widgets: [{ id: "both", size: "medium" as const, column: 0, row: 0 }] };
    const { commands, changes } = setup(start);
    start.widgets.push({ id: "widget-only", size: "small" } as never);
    const read = value<BoardLayout>(await commands.run("read_board", undefined));
    expect(read).toEqual({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] });
    read.widgets.length = 0;
    const moved = value<BoardLayout>(await commands.run("move_widget", { id: "both", size: "large" }));
    moved.widgets[0]!.size = "small";
    changes[0]!.widgets.pop();
    expect(value(await commands.run("read_board", undefined))).toEqual({ widgets: [{ id: "both", size: "large", column: 0, row: 0 }] });
  });

  it("move_widget refuses a place that is negative, fractional, wrong-typed, past column 4 or half given, and an unlisted size, and onBoardChange can unsubscribe", async () => {
    const { commands } = setup({ widgets: [{ id: "both", size: "medium", column: 0, row: 0 }, { id: "widget-only", size: "small", column: 2, row: 0 }] });
    const seen: BoardLayout[] = [];
    const off = commands.onBoardChange((l) => seen.push(l));
    for (const input of [{ column: -1, row: 0 }, { column: 0.5, row: 0 }, { column: "0", row: 0 }, { column: Number.NaN, row: 0 }, { column: 0, row: Number.POSITIVE_INFINITY },
      { column: 5, row: 0 }, { column: 1 }, { row: 1 }, { size: "small" }, { size: 2 }, { column: 0, row: 0, size: "huge" }]) {
      refused(await commands.run("move_widget", { id: "both", ...input }));
    }
    refused(await commands.run("move_widget", { id: "page-only", column: 0, row: 0 }));
    expect(seen).toEqual([]);
    expect(value(await commands.run("move_widget", { id: "both", column: 0, row: 4 }))).toEqual({ widgets: [
      { id: "both", size: "medium", column: 0, row: 4 }, { id: "widget-only", size: "small", column: 2, row: 0 },
    ] });
    expect(seen).toHaveLength(1);
    off();
    value(await commands.run("move_widget", { id: "both", column: 0, row: 0 }));
    expect(seen).toHaveLength(1);
  });

  it("after any sequence of commands with any inputs, the board holds no id twice, every id is installed, and every size is one it can take, and no two overlap", async () => {
    const ids = fc.constantFrom("both", "widget-only", "page-only", "neither", "escapes", "nope", "constructor", "__proto__");
    const sizes = fc.oneof(fc.constantFrom("small", "medium", "large", "huge", ""), fc.anything());
    const index = fc.oneof(fc.integer({ min: -5, max: 5 }), fc.double(), fc.constant(Number.MAX_SAFE_INTEGER), fc.constant(1e300), fc.anything());
    // Weighted toward well-formed calls, so the board actually changes often enough to test.
    const input = fc.oneof(
      { arbitrary: fc.record({ id: fc.constantFrom("both", "widget-only") }), weight: 4 },
      { arbitrary: fc.record({ id: fc.constantFrom("both", "widget-only"), size: fc.constantFrom("small", "medium", "large"), column: fc.nat({ max: 4 }), row: fc.nat({ max: 4 }) }, { requiredKeys: ["id"] }), weight: 4 },
      { arbitrary: fc.record({ id: ids, size: sizes, column: index, row: index, where: fc.oneof(fc.constantFrom("inside", "outside", "elsewhere"), fc.anything()) }, { requiredKeys: ["id"] }), weight: 2 },
      { arbitrary: fc.record({ id: fc.anything() }), weight: 1 },
      { arbitrary: fc.anything(), weight: 1 },
      { arbitrary: fc.constant(null), weight: 1 },
      { arbitrary: fc.string(), weight: 1 },
      { arbitrary: fc.array(ids), weight: 1 },
    );
    const name = fc.oneof(
      { arbitrary: fc.constantFrom(...COMMAND_NAMES), weight: 8 },
      { arbitrary: fc.constantFrom("constructor", "toString", "__proto__", "hasOwnProperty", "nope"), weight: 1 },
      { arbitrary: fc.string(), weight: 1 },
    );
    const runs = fc.array(fc.tuple(name, input), { minLength: 5, maxLength: 40 });

    const check = (board: unknown) => {
      const widgets = (board as BoardLayout).widgets;
      const seen = new Set<string>();
      const cells = new Set<string>();
      for (const w of widgets) {
        expect(seen.has(w.id)).toBe(false);
        seen.add(w.id);
        const m = registry.get(w.id);
        expect(m).toBeDefined();
        expect(m!.widget?.sizes ?? ["small"]).toContain(w.size);
        // Every widget has a place inside the 5 columns, and no two share a cell.
        const span = cellsFor(w.size, BOARD_COLUMNS);
        expect(w.column + span.columns).toBeLessThanOrEqual(BOARD_COLUMNS);
        for (let r = w.row; r < w.row + span.rows; r++) {
          for (let c = w.column; c < w.column + span.columns; c++) {
            expect(cells.has(`${c},${r}`)).toBe(false);
            cells.add(`${c},${r}`);
          }
        }
      }
    };

    await fc.assert(fc.asyncProperty(runs, async (sequence) => {
      const config = await mkdtemp(join(tmpdir(), "lobby-commands-prop-"));
      try {
        const commands = createCommands({ registry, dir: config, layout: EMPTY, surfaces: fakeSurfaces() });
        for (const [n, i] of sequence) {
          const result = await commands.run(n, i);
          if (!result.ok) expect(result.reason).not.toContain("/");
          check(value(await commands.run("read_board", undefined)));
          if (existsSync(join(config, "board.json"))) check(JSON.parse(await readFile(join(config, "board.json"), "utf8")));
        }
      } finally {
        await rm(config, { recursive: true, force: true });
      }
    }), { numRuns: 150 });
  }, 60_000);

  it("a blocked microapp's saved place survives adding, moving, resizing and removing other widgets, in board.json and after loadHeld and loadLayout", async () => {
    const kept = { id: "tool-probe", size: "small", column: 4, row: 2 };
    const { commands, gate } = await heldSetup([
      { id: "widget-only", size: "small", column: 0, row: 0 }, kept, { id: "both", size: "medium", column: 1, row: 0 },
    ], ["tool-probe"]);
    const steps: [string, unknown, string[]][] = [
      ["add_widget", { id: "agent-probe" }, ["widget-only", "tool-probe", "both", "agent-probe"]],
      ["move_widget", { id: "both", column: 0, row: 3 }, ["widget-only", "tool-probe", "both", "agent-probe"]],
      ["move_widget", { id: "both", size: "large" }, ["widget-only", "tool-probe", "both", "agent-probe"]],
      ["remove_widget", { id: "widget-only" }, ["tool-probe", "both", "agent-probe"]],
      ["remove_widget", { id: "agent-probe" }, ["tool-probe", "both"]],
    ];
    for (const [name, input, order] of steps) {
      value(await commands.run(name, input));
      const entries = await savedEntries();
      expect(entries.map((e) => e.id), name).toEqual(order);
      expect(entries.find((e) => e.id === "tool-probe"), name).toEqual(kept);
      expect((await board(commands)).widgets.map((w) => w.id), name).toEqual(order.filter((id) => id !== "tool-probe"));
    }
    // As the next start reads it.
    expect(await loadHeld(dir, gate.registry, gate.blocked)).toEqual([{ ...kept, at: 0 }]);
    expect(await loadLayout(dir, gate.registry, [])).toEqual(await board(commands));
    expect(await board(commands)).toEqual({ widgets: [{ id: "both", size: "large", column: 0, row: 3 }] });
  });

  it("a held widget is in no read_board, list_microapps, command result or listener, and recheckHeld while still blocked changes nothing", async () => {
    const { commands, changes } = await heldSetup([
      { id: "widget-only", size: "small", column: 0, row: 0 }, { id: "tool-probe", size: "small", column: 4, row: 2 },
    ], ["tool-probe"]);
    expect(await board(commands)).toEqual({ widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }] });
    const infos = value<{ id: string; onBoard: boolean }[]>(await commands.run("list_microapps", undefined));
    expect(infos.map((m) => m.id)).not.toContain("tool-probe");
    expect(infos.filter((m) => m.onBoard).map((m) => m.id)).toEqual(["widget-only"]);
    const added = value<BoardLayout>(await commands.run("add_widget", { id: "both" }));
    expect(added.widgets.map((w) => w.id)).toEqual(["widget-only", "both"]);
    expect(changes.map((c) => c.widgets.map((w) => w.id))).toEqual([["widget-only", "both"]]);
    expect(refused(await commands.run("remove_widget", { id: "tool-probe" }))).toBe("There is no installed microapp with that id.");
    expect(refused(await commands.run("add_widget", { id: "tool-probe" }))).toBe("There is no installed microapp with that id.");

    // The state Cancel leaves: still blocked, so no save and no listener. Nor for an id with nothing held.
    const before = await stat(boardFile());
    const text = await readFile(boardFile(), "utf8");
    for (const id of ["tool-probe", "widget-only", "nope"]) expect(await commands.recheckHeld(id)).toBeUndefined();
    expect((await stat(boardFile())).ino).toBe(before.ino);
    expect(await readFile(boardFile(), "utf8")).toBe(text);
    expect(changes).toHaveLength(1);
    expect(await board(commands)).toEqual(added);
  });

  it("recheckHeld puts a listed microapp's held widget back at its saved cell and size, saves it, and tells each listener once", async () => {
    const { commands, changes, gate } = await heldSetup([
      { id: "widget-only", size: "small", column: 0, row: 0 }, { id: "both", size: "large", column: 3, row: 1 },
      { id: "agent-probe", size: "small", column: 1, row: 0 },
    ], ["both"]);
    const other: BoardLayout[] = [];
    commands.onBoardChange((l) => other.push(l));
    gate.list("both");
    await commands.recheckHeld("both");
    const back = { widgets: [
      { id: "widget-only", size: "small", column: 0, row: 0 }, { id: "both", size: "large", column: 3, row: 1 },
      { id: "agent-probe", size: "small", column: 1, row: 0 },
    ] };
    expect(await board(commands)).toEqual(back);
    expect(await savedBoard()).toEqual(back);
    expect(changes).toEqual([back]);
    expect(other).toEqual([back]);
    expect(await loadHeld(dir, gate.registry, gate.blocked)).toEqual([]);
    expect(await loadLayout(dir, gate.registry, [])).toEqual(back);
    // Put back once: a second recheck has nothing held.
    await commands.recheckHeld("both");
    expect(changes).toHaveLength(1);
  });

  it("a held widget whose cell was taken meanwhile is settled in board order, as loadLayout settles board.json", async () => {
    const { commands, gate } = await heldSetup([
      { id: "widget-only", size: "small", column: 0, row: 0 }, { id: "both", size: "medium", column: 3, row: 1 },
      { id: "agent-probe", size: "small", column: 2, row: 0 }, { id: "tool-probe", size: "small", column: 0, row: 0 },
    ], ["both", "tool-probe"]);
    // Taken while blocked: both's cell by a widget after it in the order, tool-probe's by one before it.
    value(await commands.run("move_widget", { id: "agent-probe", column: 4, row: 1 }));
    value(await commands.run("add_widget", { id: "command-probe", column: 3, row: 1 }));
    for (const id of ["both", "tool-probe"]) {
      gate.list(id);
      await commands.recheckHeld(id);
      expect(await board(commands), id).toEqual(await loadLayout(dir, gate.registry, []));
    }
    const placed = (await board(commands)).widgets;
    expect(placed.map((w) => w.id)).toEqual(["widget-only", "both", "agent-probe", "tool-probe", "command-probe"]);
    // The earlier entry wins its cell; a later one on it goes to the free cell nearest it.
    expect(placed.find((w) => w.id === "widget-only")).toMatchObject({ column: 0, row: 0 });
    expect(placed.find((w) => w.id === "both")).toMatchObject({ column: 3, row: 1 });
    expect(placed.find((w) => w.id === "tool-probe")).not.toMatchObject({ column: 0, row: 0 });
    for (const id of ["agent-probe", "command-probe"]) {
      const w = placed.find((p) => p.id === id)!;
      expect(w.row === 1 && w.column >= 3, id).toBe(false);
    }
  });

  it("a held widget whose size is no longer listed comes back at the first listed size, and one whose microapp has no widget now comes back as its tile", async () => {
    const { commands, changes, gate } = await heldSetup([
      { id: "both", size: "small", column: 0, row: 0 }, { id: "page-only", size: "large", column: 2, row: 0 },
    ], ["both", "page-only"]);
    const tile = { id: "page-only", size: "small", column: 2, row: 0 };
    gate.list("page-only");
    await commands.recheckHeld("page-only");
    expect(await board(commands)).toEqual({ widgets: [tile] });
    gate.list("both");
    await commands.recheckHeld("both");
    const back = { widgets: [{ id: "both", size: "medium", column: 0, row: 0 }, tile] };
    expect(await board(commands)).toEqual(back);
    expect(await savedBoard()).toEqual(back);
    expect(changes).toEqual([{ widgets: [tile] }, back]);
  });

  it("a tile whose microapp's update brings a widget takes the widget's first size in its place, and pushes what is in the way", async () => {
    await writeFile(boardFile(), JSON.stringify({ widgets: [] }));
    let updated = false;
    const tileFirst: MicroappRegistry = {
      list: () => registry.list(),
      get: (id) => {
        const m = registry.get(id);
        if (id !== "both" || m === undefined || updated) return m;
        const { widget: _widget, ...rest } = m;
        return rest;
      },
    };
    const start = { widgets: [{ id: "both", size: "small" as const, column: 0, row: 0 }, { id: "widget-only", size: "small" as const, column: 1, row: 0 }] };
    const commands = createCommands({ registry: tileFirst, dir, layout: start, surfaces: fakeSurfaces() });
    const changes: BoardLayout[] = [];
    commands.onBoardChange((l) => changes.push(l));
    await commands.recheckHeld("both");
    expect(changes).toEqual([]);
    updated = true;
    await commands.recheckHeld("both");
    const after = await board(commands);
    expect(after.widgets[0]).toEqual({ id: "both", size: "medium", column: 0, row: 0 });
    expect(after.widgets[1]).not.toMatchObject({ column: 1, row: 0 });
    expect(await savedBoard()).toEqual(after);
    expect(changes).toEqual([after]);
  });

  it("a held entry is dropped once its microapp is neither listed nor blocked, and a later listing of the id does not place it", async () => {
    const start = { widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }] };
    const { commands, changes, gate } = await heldSetup([...start.widgets, { id: "tool-probe", size: "small", column: 4, row: 2 }], ["tool-probe"]);
    gate.unblock("tool-probe");
    await commands.recheckHeld("tool-probe");
    expect(await savedBoard()).toEqual(start);
    expect(changes).toEqual([]);
    gate.list("tool-probe");
    await commands.recheckHeld("tool-probe");
    expect(await board(commands)).toEqual(start);
    expect(await savedBoard()).toEqual(start);
    expect(changes).toEqual([]);
  });

  it("add_widget of an id that still has a held entry writes it once", async () => {
    const { commands, gate } = await heldSetup([
      { id: "tool-probe", size: "small", column: 4, row: 2 }, { id: "widget-only", size: "small", column: 0, row: 0 },
    ], ["tool-probe"]);
    // Listed and still held, as an update whose switches could not be saved leaves it.
    gate.list("tool-probe");
    value(await commands.run("add_widget", { id: "tool-probe" }));
    const written = { widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }, { id: "tool-probe", size: "small", column: 1, row: 0 }] };
    expect(await savedBoard()).toEqual(written);
    // Nothing is held for it any more.
    await commands.recheckHeld("tool-probe");
    expect(await savedBoard()).toEqual(written);
    expect(await board(commands)).toEqual(written);
  });

  it("a held entry whose microapp is listed and being removed is dropped, not placed", async () => {
    const start = { widgets: [{ id: "widget-only", size: "small", column: 0, row: 0 }] };
    const { commands, changes, gate } = await heldSetup([...start.widgets, { id: "tool-probe", size: "small", column: 4, row: 2 }], ["tool-probe"],
      { removing: (id) => id === "tool-probe" });
    gate.list("tool-probe");
    await commands.recheckHeld("tool-probe");
    expect(await board(commands)).toEqual(start);
    expect(await savedBoard()).toEqual(start);
    expect(changes).toEqual([]);
  });

  it.skipIf(POSIX_ONLY)("a failed save while putting a held widget back changes nothing and tells no listener", async () => {
    const saved = [
      { id: "widget-only", size: "small", column: 0, row: 0 }, { id: "both", size: "large", column: 3, row: 1 },
      { id: "page-only", size: "small", column: 2, row: 0 },
    ];
    const { commands, changes, gate } = await heldSetup(saved, ["both", "page-only"]);
    const text = await readFile(boardFile(), "utf8");
    gate.list("both");
    gate.list("page-only");
    await chmod(dir, 0o500);
    try {
      // Two put-backs, each refused by the save.
      expect(await commands.recheckHeld("both")).toBeUndefined();
      expect(await commands.recheckHeld("page-only")).toBeUndefined();
    } finally {
      await chmod(dir, 0o700);
    }
    expect(await readFile(boardFile(), "utf8")).toBe(text);
    expect(await board(commands)).toEqual({ widgets: [saved[0]] });
    expect(changes).toEqual([]);
    // Both are still held: the next save writes them, and a recheck now puts each back.
    await commands.recheckHeld("both");
    expect(await savedEntries()).toEqual(saved);
    expect(changes).toHaveLength(1);
    await commands.recheckHeld("page-only");
    expect(await savedEntries()).toEqual(saved);
    expect(value(await commands.run("read_board", undefined))).toEqual({ widgets: saved });
  });

  it("recheckHeld is not a command", async () => {
    const { commands } = await heldSetup([{ id: "both", size: "large", column: 3, row: 1 }], ["both"]);
    expect(refused(await commands.run("recheckHeld", { id: "both" }))).toBe("There is no command of that name.");
    expect(COMMAND_NAMES).toEqual(["list_microapps", "read_board", "add_widget", "remove_widget",
      "move_widget", "open_microapp", "close_microapp", "bring_forward"]);
  });
});
