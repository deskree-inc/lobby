// The board's first page: Lobby's name in a bar, and one card per widget of the saved layout, each widget in
// a sandboxed frame on its microapp's own site. It draws what the main process says and has no buttons yet.
interface Placed { id: string; size: string }
interface BoardLayout { widgets: Placed[] }
interface MicroappEntry { id: string; name: string; site: string; widgetFile?: string }
type Result<T> = { ok: true; value: T } | { ok: false; reason: string };
interface BoardApi {
  run(name: string, input?: unknown): Promise<Result<unknown>>;
  onBoard(cb: (layout: BoardLayout) => void): () => void;
  microapps(): Promise<MicroappEntry[]>;
  openSettings(): void;
}

const api = (window as unknown as { lobbyBoard: BoardApi }).lobbyBoard;
const board = document.querySelector<HTMLElement>(".board")!;

function draw(layout: BoardLayout, microapps: Map<string, MicroappEntry>): void {
  const cards: HTMLElement[] = [];
  for (const { id, size } of layout.widgets) {
    const m = microapps.get(id);
    if (m?.widgetFile === undefined) continue;
    const card = document.createElement("section");
    card.className = `card card-${size}`;
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.dataset.microapp = m.id;
    frame.title = m.name;
    frame.src = `lobby-app://${m.site}/${m.widgetFile}`;
    card.append(frame);
    cards.push(card);
  }
  board.replaceChildren(...cards);
}

async function start(): Promise<void> {
  const microapps = new Map((await api.microapps()).map((m) => [m.id, m]));
  api.onBoard((layout) => draw(layout, microapps));
  const first = await api.run("read_board");
  if (first.ok) draw(first.value as BoardLayout, microapps);
}

void start();
