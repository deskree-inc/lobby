// The eight commands the person's board and the agent share. Each checks its own input, and anything wrong or
// impossible comes back as a fixed plain sentence that never echoes the input or an underlying error.
import { addAt, BOARD_COLUMNS, isSpot, moveTo, settle, withPlaces } from "../shared/board-places";
import { saveLayout, type BoardLayout, type Held, type Placed } from "./board/layout";
import { boardSizes, type Microapp, type WidgetSize } from "./microapps/manifest";
import type { MicroappRegistry } from "./microapps/registry";

export type Result<T> = { ok: true; value: T } | { ok: false; reason: string };
export type Where = "inside" | "outside";
export interface MicroappInfo {
  id: string; name: string; description: string;
  hasWidget: boolean; hasPage: boolean;                        // hasWidget: one of its own, not Lobby's tile
  sizes: WidgetSize[];                                         // what it can take on the board, the tile's one size included
  onBoard: boolean; open: "no" | Where;
  ownSessionControls?: true;                                   // its page shows its session's controls, so the bar does not
}
export interface Surfaces {                                    // Task 26 builds the real one
  where(id: string): "no" | Where;
  open(id: string, where: Where): Promise<void>;
  close(id: string): Promise<void>;
  bringForward(): void;
}
export const COMMAND_NAMES = ["list_microapps", "read_board", "add_widget", "remove_widget",
  "move_widget", "open_microapp", "close_microapp", "bring_forward"] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];
export interface Commands {
  run(name: string, input: unknown): Promise<Result<unknown>>;
  onBoardChange(cb: (layout: BoardLayout) => void): () => void;
}
// recheckHeld is Lobby's own, not a command: no page and no agent reaches it.
export type BoardCommands = Commands & { recheckHeld(id: string): Promise<void> };

// Thrown inside a command to refuse it with that sentence.
class Refusal extends Error {}

const REASONS = {
  unknownCommand: "There is no command of that name.",
  notObject: "The input must be an object.",
  notInstalled: "There is no installed microapp with that id.",
  noPage: "That microapp has no page.",
  onBoard: "That widget is already on the board.",
  notOnBoard: "That widget is not on the board.",
  badSize: "That size is not one the microapp's widget lists.",
  nothingToMove: "Give a new place, a new size, or both.",
  badPlace: "A place is a column and a row, each a whole number of 0 or more, and the column less than 5.",
  badWhere: "The place to open it must be inside or outside.",
  notOpen: "That microapp is not open.",
  surface: "The window could not do that.",
  save: "The board could not be saved.",
  failed: "The command could not be done.",
  removing: "That microapp is being removed.",
} as const;

const copy = (layout: BoardLayout): BoardLayout => ({ widgets: layout.widgets.map(({ id, size, column, row }) => ({ id, size, column, row })) });

// removing is the importer's (Task 41): while it says true, the microapp is being removed and is neither opened nor
// added to the board. held are the saved entries of widgets whose microapp blocked(id) says is blocked: never on the
// board, written back on every save in their place in the order, and put back by recheckHeld once it is listed again.
export function createCommands(deps: { registry: MicroappRegistry; dir: string; layout: BoardLayout; surfaces: Surfaces;
  removing?(id: string): boolean; held?: Held[]; blocked?(id: string): boolean }): BoardCommands {
  const { registry, dir, surfaces } = deps;
  const blocked = deps.blocked ?? (() => false);
  let board = copy(deps.layout);
  let held: Held[] = (deps.held ?? []).map((h) => ({ ...h }));
  const listeners = new Set<(layout: BoardLayout) => void>();
  let queue: Promise<unknown> = Promise.resolve();

  const surface = async <T>(call: () => T | Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch {
      throw new Refusal(REASONS.surface);
    }
  };

  // The microapp named by the input's id, which must be an object.
  const target = (input: unknown): { m: Microapp; input: Record<string, unknown> } => {
    if (!isPlainObject(input)) throw new Refusal(REASONS.notObject);
    const m = typeof input.id === "string" ? registry.get(input.id) : undefined;
    if (!m) throw new Refusal(REASONS.notInstalled);
    return { m, input };
  };

  const size = (m: Microapp, value: unknown): WidgetSize | undefined => {
    if (value === undefined) return undefined;
    const listed = boardSizes(m).find((s) => s === value);
    if (!listed) throw new Refusal(REASONS.badSize);
    return listed;
  };

  // Saved first; only a save that succeeded changes the board and the held entries in memory.
  const save = async (next: BoardLayout, nextHeld: Held[]): Promise<void> => {
    try {
      await saveLayout(dir, next, nextHeld);
    } catch {
      throw new Refusal(REASONS.save);
    }
    board = next;
    held = nextHeld;
  };

  // Only a save that succeeded tells the listeners.
  const change = async (next: BoardLayout, nextHeld: Held[] = held): Promise<BoardLayout> => {
    await save(next, nextHeld);
    for (const cb of [...listeners]) {
      try {
        cb(copy(board));
      } catch {
        // One listener's failure never turns a saved change into a failure, nor stops the other listeners.
      }
    }
    return copy(board);
  };

  // The place given, if any: both a column and a row, or neither.
  const spot = (input: Record<string, unknown>): { column: number; row: number } | undefined => {
    if (input.column === undefined && input.row === undefined) return undefined;
    if (!isSpot(input.column, input.row) || (input.column as number) >= BOARD_COLUMNS) throw new Refusal(REASONS.badPlace);
    return { column: input.column as number, row: input.row as number };
  };

  // The held entries with the entry at `at` in board.json's order gone: the ones after it move up one.
  const without = (from: Held[], at: number): Held[] =>
    from.filter((h) => h.at !== at).map((h) => (h.at > at ? { ...h, at: h.at - 1 } : h));

  // Where the board's widget at index i sits in board.json's order, held entries counted.
  const savedIndex = (i: number): number => {
    let at = i;
    for (const h of [...held].sort((a, b) => a.at - b.at)) if (h.at <= at) at++;
    return at;
  };

  const indexOnBoard = (id: string): number => {
    const i = board.widgets.findIndex((w) => w.id === id);
    if (i < 0) throw new Refusal(REASONS.notOnBoard);
    return i;
  };

  const commands = new Map<string, (input: unknown) => Promise<unknown>>([
    ["list_microapps", async () => {
      const infos: MicroappInfo[] = [];
      for (const m of registry.list()) {
        infos.push({
          id: m.id, name: m.name, description: m.description,
          hasWidget: m.widget !== undefined, hasPage: m.page !== undefined, sizes: boardSizes(m),
          onBoard: board.widgets.some((w) => w.id === m.id), open: await surface(() => surfaces.where(m.id)),
          ...(m.ownSessionControls ? { ownSessionControls: true as const } : {}),
        });
      }
      return infos;
    }],
    ["read_board", async () => copy(board)],
    ["add_widget", async (raw) => {
      const { m, input } = target(raw);
      if (deps.removing?.(m.id) === true) throw new Refusal(REASONS.removing);
      if (board.widgets.some((w) => w.id === m.id)) throw new Refusal(REASONS.onBoard);
      const added = { id: m.id, size: size(m, input.size) ?? boardSizes(m)[0]! };
      // An entry still held for the id goes in the same save, so board.json never holds it twice.
      const stale = held.find((h) => h.id === m.id);
      return change({ widgets: addAt(copy(board).widgets, added, spot(input), BOARD_COLUMNS) as Placed[] },
        stale === undefined ? held : without(held, stale.at));
    }],
    ["remove_widget", async (raw) => {
      const { m } = target(raw);
      const i = indexOnBoard(m.id);
      return change({ widgets: copy(board).widgets.filter((w) => w.id !== m.id) }, without(held, savedIndex(i)));
    }],
    ["move_widget", async (raw) => {
      const { m, input } = target(raw);
      indexOnBoard(m.id);
      const place = spot(input);
      if (place === undefined && input.size === undefined) throw new Refusal(REASONS.nothingToMove);
      const resized = size(m, input.size);
      return change({ widgets: moveTo(copy(board).widgets, m.id, { ...place, ...(resized ? { size: resized } : {}) }, BOARD_COLUMNS) as Placed[] });
    }],
    ["open_microapp", async (raw) => {
      const { m, input } = target(raw);
      if (deps.removing?.(m.id) === true) throw new Refusal(REASONS.removing);
      if (m.page === undefined) throw new Refusal(REASONS.noPage);
      const where = input.where === undefined ? "inside" : input.where;
      if (where !== "inside" && where !== "outside") throw new Refusal(REASONS.badWhere);
      await surface(() => surfaces.open(m.id, where));
      return { id: m.id, where };
    }],
    ["close_microapp", async (raw) => {
      const { m } = target(raw);
      if ((await surface(() => surfaces.where(m.id))) === "no") throw new Refusal(REASONS.notOpen);
      await surface(() => surfaces.close(m.id));
      return { id: m.id };
    }],
    ["bring_forward", async () => {
      await surface(() => surfaces.bringForward());
      return null;
    }],
  ]);

  async function execute(name: unknown, input: unknown): Promise<Result<unknown>> {
    const command = typeof name === "string" ? commands.get(name) : undefined;
    if (!command) return { ok: false, reason: REASONS.unknownCommand };
    try {
      return { ok: true, value: await command(input) };
    } catch (error) {
      return { ok: false, reason: error instanceof Refusal ? error.message : REASONS.failed };
    }
  }

  // The start-time load done late (loadLayout's rules): a held widget whose microapp is listed again goes back on the
  // board at its saved place in the order, with its saved cell and size, and the whole board is settled in that order.
  // A held entry whose microapp is still blocked stays; any other is dropped, with no listener told, since the board did
  // not change. A failed save changes nothing.
  async function recheck(id: string): Promise<void> {
    try {
      const h = held.find((x) => x.id === id);
      const m = registry.get(id);
      if (h === undefined) {
        // Already on the board: an update can change the sizes it takes, as one that brings a tile a widget does.
        const on = board.widgets.find((w) => w.id === id);
        if (m === undefined || on === undefined || boardSizes(m).includes(on.size)) return;
        await change({ widgets: moveTo(copy(board).widgets, id, { size: boardSizes(m)[0]! }, BOARD_COLUMNS) as Placed[] });
        return;
      }
      if (m === undefined && blocked(id)) return;
      if (m && deps.removing?.(id) !== true && !board.widgets.some((w) => w.id === id)) {
        const sizes = boardSizes(m);
        const place = h.column !== undefined && h.row !== undefined ? { column: h.column, row: h.row } : {};
        const back = { id, size: sizes.find((s) => s === h.size) ?? sizes[0]!, ...place };
        const widgets: { id: string; size: WidgetSize; column?: number; row?: number }[] = copy(board).widgets;
        widgets.splice(h.at - held.filter((x) => x.at < h.at).length, 0, back);
        // Back in the order, so the held entries after it keep their `at`.
        await change({ widgets: withPlaces(widgets, settle(widgets, BOARD_COLUMNS)) as Placed[] }, held.filter((x) => x !== h));
      } else {
        await save(board, without(held, h.at));
      }
    } catch {
      // A refused save leaves the board and the held entry as they were; recheckHeld never rejects.
    }
  }

  return {
    // One after another: each run waits for every earlier one, its save and its surface call included.
    run(name, input) {
      const result = queue.then(() => execute(name, input));
      queue = result;
      return result;
    },
    recheckHeld(id) {
      const result = queue.then(() => recheck(id));
      queue = result;
      return result;
    },
    onBoardChange(cb) {
      const own = (layout: BoardLayout) => cb(layout);
      listeners.add(own);
      return () => { listeners.delete(own); };
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
