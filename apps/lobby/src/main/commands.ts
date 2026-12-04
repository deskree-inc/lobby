// The eight commands the person's board and the agent share. Each checks its own input, and anything wrong or
// impossible comes back as a fixed plain sentence that never echoes the input or an underlying error.
import { addAt, BOARD_COLUMNS, isSpot, moveTo } from "../shared/board-places";
import { saveLayout, type BoardLayout, type Placed } from "./board/layout";
import type { Microapp, WidgetSize } from "./microapps/manifest";
import type { MicroappRegistry } from "./microapps/registry";

export type Result<T> = { ok: true; value: T } | { ok: false; reason: string };
export type Where = "inside" | "outside";
export interface MicroappInfo {
  id: string; name: string; description: string;
  hasWidget: boolean; hasPage: boolean; sizes: WidgetSize[];
  onBoard: boolean; open: "no" | Where;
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

// Thrown inside a command to refuse it with that sentence.
class Refusal extends Error {}

const REASONS = {
  unknownCommand: "There is no command of that name.",
  notObject: "The input must be an object.",
  notInstalled: "There is no installed microapp with that id.",
  noWidget: "That microapp has no widget.",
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
// added to the board.
export function createCommands(deps: { registry: MicroappRegistry; dir: string; layout: BoardLayout; surfaces: Surfaces;
  removing?(id: string): boolean }): Commands {
  const { registry, dir, surfaces } = deps;
  let board = copy(deps.layout);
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
    const listed = m.widget?.sizes.find((s) => s === value);
    if (!listed) throw new Refusal(REASONS.badSize);
    return listed;
  };

  // Saved first; only a save that succeeded changes the board in memory and tells the listeners.
  const change = async (next: BoardLayout): Promise<BoardLayout> => {
    try {
      await saveLayout(dir, next);
    } catch {
      throw new Refusal(REASONS.save);
    }
    board = next;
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
          hasWidget: m.widget !== undefined, hasPage: m.page !== undefined, sizes: [...(m.widget?.sizes ?? [])],
          onBoard: board.widgets.some((w) => w.id === m.id), open: await surface(() => surfaces.where(m.id)),
        });
      }
      return infos;
    }],
    ["read_board", async () => copy(board)],
    ["add_widget", async (raw) => {
      const { m, input } = target(raw);
      if (deps.removing?.(m.id) === true) throw new Refusal(REASONS.removing);
      if (!m.widget) throw new Refusal(REASONS.noWidget);
      if (board.widgets.some((w) => w.id === m.id)) throw new Refusal(REASONS.onBoard);
      const added = { id: m.id, size: size(m, input.size) ?? m.widget.sizes[0]! };
      return change({ widgets: addAt(copy(board).widgets, added, spot(input), BOARD_COLUMNS) as Placed[] });
    }],
    ["remove_widget", async (raw) => {
      const { m } = target(raw);
      indexOnBoard(m.id);
      return change({ widgets: copy(board).widgets.filter((w) => w.id !== m.id) });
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

  return {
    // One after another: each run waits for every earlier one, its save and its surface call included.
    run(name, input) {
      const result = queue.then(() => execute(name, input));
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
