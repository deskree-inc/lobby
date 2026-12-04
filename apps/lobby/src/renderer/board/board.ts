// Home: Lobby's bar over a grid of square cells, beside the list of available apps. Each widget is a microapp's
// page in a sandboxed frame on its own site, taking 1, 2 or 4 cells. In edit mode the empty cells show, and widgets
// can be moved, resized, added and removed; saved, the widgets sit on the page with nothing around them. The page
// owns nothing: every change is a command, and it redraws from the layout the main process sends back.
import { arranged, cellAt, emptyCells, fitting, movesBetween, orderIndexAt, place, rowsUsed, spread, targetAt, type Placed } from "./grid";
import { matches } from "./microapps-view";
import { dragTab, settleDraggedTab } from "./tab-drag";

interface Saved { id: string; size: string }
interface BoardLayout { widgets: Saved[] }
interface MicroappEntry { id: string; name: string; site: string; hasIcon: boolean; widgetFile?: string }
interface MicroappInfo { id: string; name: string; description: string; hasWidget: boolean; hasPage: boolean; sizes: string[]; open: string }
type Result<T> = { ok: true; value: T } | { ok: false; reason: string };
interface BoardApi {
  run(name: string, input?: unknown): Promise<Result<unknown>>;
  onBoard(cb: (layout: BoardLayout) => void): () => void;
  microapps(): Promise<MicroappEntry[]>;
  openSettings(section?: "microapps"): void;
  prepareSettings(on: boolean): void;
  homeMenu(): void;
  onEditLayout(cb: () => void): () => void;
  chrome(): Promise<{ barHeight: number; inset: number; fullScreen: boolean }>;
  onFullScreen(cb: (full: boolean) => void): () => void;
  onSurface(cb: (open: OpenInside) => void): () => void;
  surfaceMenu(id: string): void;
  showHome(): void;
  moveTab(id: string, to: number): void;
  openBehind(id: string): void;
  splitHover(id: string, x: number | null, y: number): Promise<{ x: number; y: number; width: number; height: number } | null>;
  splitDrop(id: string): void;
  splitRatio(ratio: number): void;
  separate(id: string): void;
}

const api = (window as unknown as { lobbyBoard: BoardApi }).lobbyBoard;
const root = document.documentElement;
const home = document.querySelector<HTMLElement>(".x-home")!;
const board = document.querySelector<HTMLElement>(".x-board")!;
const empty = document.querySelector<HTMLElement>(".x-empty")!;
const editButton = document.querySelector<HTMLButtonElement>(".edit")!;
const homeTab = document.querySelector<HTMLElement>(".c-tab.home")!;
const tabStrip = homeTab.parentElement!;
const main = document.querySelector<HTMLElement>(".x-main")!;
const addButton = document.querySelector<HTMLButtonElement>(".x-add")!;
const collapseButton = document.querySelector<HTMLButtonElement>(".x-collapse")!;
// One app's tab, copied for each app open inside. Its name is set as text.
const tabTemplate = document.querySelector<HTMLTemplateElement>(".x-apptab-template")!;
const appList = document.querySelector<HTMLElement>(".x-applist")!;
const search = document.querySelector<HTMLInputElement>(".x-apps .c-input")!;

// Lobby's own icons, from design/system.html. Constant markup: nothing a microapp says ever goes into it.
const PATHS: Record<string, string> = {
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  minus: '<path d="M4 8h8"/>',
  more: '<circle cx="3.5" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="12.5" cy="8" r=".9" fill="currentColor"/>',
  check: '<path d="M3.5 8.5l3 3 6-7"/>',
  reload: '<path d="M13 8a5 5 0 11-1.46-3.54M13 2.5v3h-3"/>',
  x: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  folder: '<path d="M2 4.5h4l1.5 1.5H14v6.5H2z"/>',
  link: '<path d="M7 9a2.5 2.5 0 003.5 0l2-2A2.5 2.5 0 009 3.5l-.75.75M9 7a2.5 2.5 0 00-3.5 0l-2 2A2.5 2.5 0 007 12.5l.75-.75"/>',
  terminal: '<path d="M3 4.5l3 3-3 3M8 11h5"/>',
};
function icon(name: string): SVGSVGElement {
  const template = document.createElement("template");
  template.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;
  return template.content.firstElementChild as SVGSVGElement;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, label: string, iconName: string): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(icon(iconName));
  return b;
}

// Enter and Space act on something that is not a button, as they would on one; Space does not scroll the page.
function onActivate(node: HTMLElement, act: (event: Event) => void): void {
  node.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    act(event);
  });
}

const SIZE_NAMES: Record<string, string> = { small: "Small, 1 cell", medium: "Medium, 2 cells", large: "Large, 4 cells" };
const SIZE_RANK = Object.keys(SIZE_NAMES);

let layout: BoardLayout = { widgets: [] };
// What is installed. It changes only when a microapp is installed, updated or removed, and Lobby reloads this page
// each time, so it is read once at start.
let entries = new Map<string, MicroappEntry>();
let infos = new Map<string, MicroappInfo>();
let placed: Placed[] = [];
let placedColumns = 1;
let editing = false;
const cards = new Map<string, HTMLElement>();   // kept across redraws, so a widget's frame is not rebuilt
let openMenu: (() => void) | undefined;
interface OpenInside { tabs: { id: string; name: string; split?: "left" | "right"; ratio?: number }[]; front: string | null }
let open: OpenInside = { tabs: [], front: null };
let heardOpen = false;                          // whether Lobby has said what is open since this page loaded

const shown = (): Saved[] => layout.widgets.filter((w) => entries.get(w.id)?.widgetFile !== undefined);
// The order Home draws: the one being arranged, then the one being saved, then the saved one.
const order = (): Saved[] => arranging?.preview ?? held ?? shown();
const addable = (): MicroappInfo[] => [...infos.values()].filter((m) => m.hasWidget && !layout.widgets.some((w) => w.id === m.id));

function closeMenu(): void {
  openMenu?.();
  openMenu = undefined;
}

// A menu of the design system's kind, under the element it belongs to. One is open at a time, and its first item
// takes the focus so it can be used from the keyboard.
function showMenu(anchor: HTMLElement, menu: HTMLElement): void {
  closeMenu();
  menu.addEventListener("click", (event) => event.stopPropagation());
  anchor.append(menu);
  openMenu = () => menu.remove();
  menu.querySelector<HTMLElement>("[tabindex]")?.focus();
}

function chooser(node: HTMLElement, role: string, onChoose: () => void): HTMLElement {
  node.setAttribute("role", role);
  node.tabIndex = 0;
  const choose = () => {
    closeMenu();
    onChoose();
  };
  node.addEventListener("click", choose);
  onActivate(node, choose);
  return node;
}

function menuItem(label: string, iconName: string | undefined, onChoose: () => void, className = ""): HTMLElement {
  const item = el("div", `mi ${className}`.trim());
  item.append(iconName ? icon(iconName) : el("span", "ic"), label);
  return chooser(item, "menuitem", onChoose);
}

// The columns are fixed by the stylesheet; the rows that fit are worked out from Home's height.
function metrics(): { columns: number; rows: number; cell: number; gap: number } {
  const style = getComputedStyle(board);
  const cell = parseFloat(style.gridAutoRows) || 1;
  const gap = parseFloat(style.rowGap) || 0;
  const own = getComputedStyle(home);
  const height = home.clientHeight - parseFloat(own.paddingTop) - parseFloat(own.paddingBottom);
  const columns = Number(getComputedStyle(root).getPropertyValue("--lobby-board-columns")) || 1;
  return { columns, rows: fitting(height, cell, gap), cell, gap };
}

// Reload starts the widget again in a new frame: the main process knows a frame by its first page, so a frame
// reloaded in place would no longer be recognised and its calls would be refused.
function reloadWidget(card: HTMLElement): void {
  const old = card.querySelector("iframe");
  old?.replaceWith(old.cloneNode(false));
}

function widgetMenu(card: HTMLElement, saved: Saved): HTMLElement {
  const menu = el("div", "c-menu");
  menu.setAttribute("role", "menu");
  const sizes = [...(infos.get(saved.id)?.sizes ?? [saved.size])].sort((a, b) => SIZE_RANK.indexOf(a) - SIZE_RANK.indexOf(b));
  if (sizes.length > 1) {
    menu.append(el("div", "c-sh", "Size"));
    for (const size of sizes) {
      const current = size === saved.size;
      const item = menuItem(SIZE_NAMES[size] ?? size, current ? "check" : undefined, () => {
        if (!current) void api.run("move_widget", { id: saved.id, size });
      });
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String(current));
      menu.append(item);
    }
    menu.append(el("hr"));
  }
  menu.append(
    menuItem("Reload", "reload", () => reloadWidget(card)),
    menuItem("Remove", "x", () => void api.run("remove_widget", { id: saved.id }), "danger"),
  );
  return menu;
}

// Arranging, in edit mode. The widget picked up follows the pointer above the others. Held over another widget, the
// two swap: the other glides to where this one was picked up from. Held over an empty cell, this one's place in the
// order moves there. Every other widget glides to its new place. Dropping saves the order; Esc, or dropping where
// nothing changed, puts everything back.
interface Arrange {
  id: string; card: HTMLElement; pointerId: number;
  startX: number; startY: number; grabX: number; grabY: number; x: number; y: number;
  cell: number; gap: number;
  lifted: boolean; base: Saved[]; basePlaced: Placed[]; preview: Saved[];
  hovering: string | undefined; dwell: number | undefined;
}
let arranging: Arrange | undefined;
let held: Saved[] | undefined;             // the order being saved, drawn until the main process has saved it
let saving = false;
let arrived: BoardLayout | undefined;      // a layout pushed while saving, drawn once the save is done
const GLIDE = "transform .28s cubic-bezier(.2, .7, .2, 1), background-color .2s, border-color .2s";
const LIFT_AFTER_PX = 4;                   // a press that moves less is a click
const DWELL_MS = 90;                       // how long the pointer rests on a place before Home answers it
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const sameOrder = (a: Saved[], b: Saved[]) => a.length === b.length && a.every((w, i) => w.id === b[i]!.id);

// Where a node sits in the grid, ignoring any transform on it.
function slotOf(node: HTMLElement): { left: number; top: number } {
  const b = board.getBoundingClientRect();
  return { left: b.left + node.offsetLeft, top: b.top + node.offsetTop };
}

// Moves the widgets to their new places smoothly, from wherever each is drawn now, even mid-glide. Reads all the
// places, then writes all the moves, so the page is laid out once for the lot. `except` is left where it is.
function glide(change: () => void, except?: HTMLElement): void {
  const moving = [...cards.values()].filter((c) => c !== except && c !== arranging?.card);
  const before = moving.map((c) => c.getBoundingClientRect());
  change();
  if (reduced.matches) return;
  for (const c of moving) {
    c.style.transition = "none";
    c.style.transform = "";
  }
  const after = moving.map((c) => c.getBoundingClientRect());
  const shifted: HTMLElement[] = [];
  moving.forEach((c, i) => {
    const dx = before[i]!.left - after[i]!.left;
    const dy = before[i]!.top - after[i]!.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
      c.style.transition = "";
      return;
    }
    c.style.transform = `translate(${dx}px, ${dy}px)`;
    shifted.push(c);
  });
  if (shifted.length === 0) return;
  void board.offsetWidth;
  for (const c of shifted) {
    c.style.transition = GLIDE;
    c.style.transform = "";
  }
}

function follow(a: Arrange): void {
  const slot = slotOf(a.card);
  const scale = reduced.matches ? "" : " scale(1.03)";
  a.card.style.transform = `translate(${a.x - a.grabX - slot.left}px, ${a.y - a.grabY - slot.top}px)${scale}`;
}

// The cell the lifted widget's first cell is nearest, as "column,row", or "outside" when the pointer is off the grid.
// A single cell is under the pointer; a wide or large widget goes where its top-left lands.
function under(a: Arrange): string {
  const b = board.getBoundingClientRect();
  if (a.x < b.left || a.x >= b.right || a.y < b.top || a.y >= b.bottom) return "outside";
  const { column, row } = cellAt(a.x - a.grabX + a.cell / 2 - b.left, a.y - a.grabY + a.cell / 2 - b.top, a.cell, a.gap, placedColumns);
  return `${column},${row}`;
}

// The order a drop at that place makes, worked out from the layout at pick-up only (see targetAt). Off the grid,
// everything goes back, as a drop there would leave it.
function orderFor(a: Arrange, place: string): Saved[] {
  if (place === "outside") return a.base;
  const [column, row] = place.split(",").map(Number);
  return arranged(a.base, a.id, targetAt(a.basePlaced, a.id, column!, row!), placedColumns);
}

function answer(a: Arrange, place: string): void {
  const next = orderFor(a, place);
  if (sameOrder(next, a.preview)) return;
  a.preview = next;
  glide(() => layOut());
  follow(a);
}

function pressWidget(event: PointerEvent, card: HTMLElement, id: string): void {
  if (!editing || event.button !== 0 || arranging || saving) return;
  if ((event.target as Element).closest("button")) return;
  const rest = slotOf(card);
  const base = shown();
  const { cell, gap } = metrics();
  arranging = {
    id, card, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
    grabX: event.clientX - rest.left, grabY: event.clientY - rest.top, x: event.clientX, y: event.clientY, cell, gap,
    lifted: false, base, basePlaced: place(base, placedColumns), preview: base, hovering: undefined, dwell: undefined,
  };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function moveWidget(event: PointerEvent): void {
  const a = arranging;
  if (!a || event.pointerId !== a.pointerId) return;
  a.x = event.clientX;
  a.y = event.clientY;
  if (!a.lifted) {
    if (Math.hypot(a.x - a.startX, a.y - a.startY) < LIFT_AFTER_PX) return;
    a.lifted = true;
    closeMenu();
    root.classList.add("is-arranging");
    a.card.classList.add("is-lifted");
    a.card.style.transition = "none";
  }
  // Read where the pointer is before moving the widget, so each move lays the page out once.
  const place = under(a);
  follow(a);
  if (place === a.hovering) return;
  a.hovering = place;
  window.clearTimeout(a.dwell);
  a.dwell = window.setTimeout(() => {
    if (arranging === a && a.hovering === place) answer(a, place);
  }, DWELL_MS);
}

// The lifted widget is drawn where the pointer left it, then glides into its place and settles under the others.
function land(card: HTMLElement): void {
  const settle = (event?: TransitionEvent) => {
    if (event && (event.target !== card || event.propertyName !== "transform")) return;
    card.classList.remove("is-lifted");
    card.removeEventListener("transitionend", settle);
    card.removeEventListener("transitioncancel", settle);
  };
  const from = card.getBoundingClientRect();
  card.style.transition = "none";
  card.style.transform = "";
  const to = card.getBoundingClientRect();
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  if (reduced.matches || (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5)) {
    card.style.transition = "";
    settle();
    return;
  }
  card.style.transform = `translate(${dx}px, ${dy}px)`;
  void card.offsetWidth;
  card.addEventListener("transitionend", settle);
  card.addEventListener("transitioncancel", settle);
  card.style.transition = GLIDE;
  card.style.transform = "";
}

async function dropWidget(cancel: boolean): Promise<void> {
  const a = arranging;
  if (!a) return;
  window.clearTimeout(a.dwell);
  arranging = undefined;
  if (!a.lifted) return;
  root.classList.remove("is-arranging");
  // Dropped off the grid, or cancelled: everything goes back. Otherwise the drop answers where the pointer is now,
  // even if it got there faster than the pause before a preview.
  const final = cancel ? a.base : orderFor(a, under(a));
  held = final;
  glide(() => layOut(), a.card);
  land(a.card);
  if (sameOrder(final, a.base)) {
    held = undefined;
    return;
  }
  await save(final);
}

// Saves an order Home has drawn: runs `first` if given (adding a widget), then the move_widget calls that turn the
// saved order into it. Pushes that arrive meanwhile wait, so the page does not jump through the steps. If a move is
// refused, the moves already made are undone, so the order is never left half changed.
async function save(drawn: Saved[], first?: () => Promise<Result<unknown>>): Promise<void> {
  saving = true;
  held = drawn;
  let now = layout.widgets.map((w) => w.id);
  let go = true;
  if (first) {
    const result = await first();
    go = result.ok;
    if (result.ok) now = (result.value as BoardLayout).widgets.map((w) => w.id);
  }
  const before = [...now];
  const target = spread(now, drawn.map((w) => w.id).filter((id) => now.includes(id)));
  for (const move of go ? movesBetween(now, target) : []) {
    const result = await api.run("move_widget", move);
    if (!result.ok) {
      for (const back of movesBetween(now, before)) await api.run("move_widget", back);
      break;
    }
    now.splice(now.indexOf(move.id), 1);
    now.splice(move.index, 0, move.id);
  }
  saving = false;
  held = undefined;
  if (arrived) layout = arrived;
  arrived = undefined;
  glide(() => draw());
}

function makeCard(m: MicroappEntry): HTMLElement {
  const card = el("section", "x-widget");
  card.dataset.id = m.id;
  const frame = el("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.dataset.microapp = m.id;
  frame.title = m.name;
  frame.src = `lobby-app://${m.site}/${m.widgetFile}`;

  // Edit mode lays this over the page: it takes the drag, and holds Remove and the menu.
  const cover = el("div", "x-widget-edit");
  const remove = button("x-remove", `Remove ${m.name}`, "minus");
  const more = button("c-ibtn x-more", `${m.name} menu`, "more");
  cover.append(remove, more);
  card.append(frame, cover);

  remove.addEventListener("click", (event) => {
    event.stopPropagation();
    void api.run("remove_widget", { id: m.id });
  });
  more.addEventListener("click", (event) => {
    event.stopPropagation();
    if (card.querySelector(":scope > .c-menu")) return closeMenu();
    const saved = layout.widgets.find((w) => w.id === m.id);
    if (saved) showMenu(card, widgetMenu(card, saved));
  });
  cover.addEventListener("pointerdown", (event) => pressWidget(event, card, m.id));
  cover.addEventListener("pointermove", moveWidget);
  cover.addEventListener("pointerup", () => void dropWidget(false));
  cover.addEventListener("pointercancel", () => void dropWidget(true));
  cover.addEventListener("lostpointercapture", () => { if (arranging?.card === card) void dropWidget(true); });
  return card;
}

function addList(column: number, row: number): HTMLElement {
  const list = el("div", "c-menu x-addlist");
  list.setAttribute("role", "menu");
  list.append(el("div", "c-sh", "Add a widget"));
  for (const m of addable()) {
    const item = el("div", "c-item");
    const text = el("div", "body");
    text.append(el("span", "t", m.name), el("span", "d", m.description));
    item.append(text);
    list.append(chooser(item, "menuitem", () => {
      // Drawn in this cell at once; the widget is added, then moved to this place in the order.
      const drawn = [...shown()];
      drawn.splice(orderIndexAt(placed, column, row), 0, { id: m.id, size: m.sizes[0] ?? "small" });
      void save(drawn, () => api.run("add_widget", { id: m.id }));
    }));
  }
  if (addable().length === 0) list.append(el("div", "x-addlist-none", "Every widget is already on Home."));
  return list;
}

function makeCell(column: number, row: number): HTMLElement {
  const cell = el("div", "x-cell");
  cell.setAttribute("role", "button");
  cell.tabIndex = 0;
  cell.setAttribute("aria-label", "Add a widget here");
  cell.style.gridColumn = `${column + 1}`;
  cell.style.gridRow = `${row + 1}`;
  const open = (event: Event) => {
    event.stopPropagation();
    if (cell.querySelector(".x-addlist")) return closeMenu();
    const list = addList(column, row);
    // Near the right edge the list opens leftwards, so it stays in the window.
    if (column >= placedColumns - 1) list.classList.add("is-end");
    showMenu(cell, list);
  };
  cell.addEventListener("click", open);
  onActivate(cell, open);
  cell.append(icon("plus"));
  return cell;
}

function layOut(): void {
  const fit = metrics();
  placedColumns = fit.columns;
  placed = place(order(), fit.columns);
  for (const p of placed) {
    const card = cards.get(p.id);
    if (!card) continue;
    card.style.gridColumn = `${p.column + 1} / span ${p.columns}`;
    card.style.gridRow = `${p.row + 1} / span ${p.rows}`;
  }
  // Only redrawn when the cells change, so an open add list is not thrown away by a resize that changes nothing.
  const rows = editing ? Math.max(fit.rows, rowsUsed(placed) + 1) : 0;
  const cells = emptyCells(placed, fit.columns, rows);
  const key = cells.map((c) => `${c.column},${c.row}`).join(" ");
  if (board.dataset.cells === key) return;
  board.dataset.cells = key;
  if (board.querySelector(".x-cell .x-addlist")) closeMenu();
  for (const cell of [...board.querySelectorAll(".x-cell")]) cell.remove();
  for (const { column, row } of cells) board.append(makeCell(column, row));
}

function drawEmpty(): void {
  empty.replaceChildren();
  if (addable().length > 0) {
    const edit = el("button", "c-btn");
    edit.type = "button";
    edit.textContent = "Edit Home";
    edit.addEventListener("click", () => setEditing(true));
    empty.append(el("div", "h", "Home is empty"), el("p", "", "Choose Edit Home, then an empty cell, to add a widget."), edit);
  } else {
    empty.append(el("div", "h", "Home is empty"),
      el("p", "", "No microapp with a widget is installed yet. When one is, you can add its widget here."));
  }
}

function draw(): void {
  closeMenu();
  const widgets = shown();
  for (const [id, card] of cards) {
    if (!widgets.some((w) => w.id === id)) {
      card.remove();
      cards.delete(id);
    }
  }
  for (const w of widgets) {
    if (!cards.has(w.id)) {
      const card = makeCard(entries.get(w.id)!);
      cards.set(w.id, card);
      board.append(card);
    }
  }
  const isEmpty = widgets.length === 0 && !editing;
  board.hidden = isEmpty;
  empty.hidden = !isEmpty;
  if (isEmpty) drawEmpty();
  layOut();
}

// The apps that can be opened, filtered by the search box: every microapp with a page. A microapp that only has a
// widget is made for Home and lives on the grid, not here.
function drawApps(): void {
  const all = [...infos.values()].filter((m) => m.hasPage).sort((a, b) => a.name.localeCompare(b.name));
  const rows = all.filter((m) => matches(m, search.value)).map((m) => {
    const row = el("div", "c-item");
    row.setAttribute("role", "listitem");
    const lead = el("span", "lead x-appicon");
    const letter = (Array.from(m.name)[0] ?? "").toUpperCase();
    if (entries.get(m.id)?.hasIcon) {
      const img = el("img");
      img.alt = "";
      img.src = `/_icons/${encodeURIComponent(m.id)}`;
      img.addEventListener("error", () => img.replaceWith(letter));
      lead.append(img);
    } else {
      lead.append(letter);
    }
    const text = el("div", "body");
    text.append(el("span", "t", m.name));
    if (m.description.trim() !== "") text.append(el("span", "d", m.description));
    row.append(lead, text);
    row.tabIndex = 0;
    row.title = `Open ${m.name}`;
    // Cmd-click (or Cmd-Enter) opens its tab behind and stays on Home, as a browser's Cmd-click does.
    const open = (event: Event) => {
      if ((event as MouseEvent | KeyboardEvent).metaKey) api.openBehind(m.id);
      else void api.run("open_microapp", { id: m.id });
    };
    row.addEventListener("click", open);
    onActivate(row, open);
    return row;
  });
  if (rows.length === 0) {
    appList.replaceChildren(el("div", "x-applist-none", all.length === 0 ? "No apps are installed yet." : `No app matches "${search.value.trim()}".`));
  } else {
    appList.replaceChildren(...rows);
  }
}

// A tab grows with its app's name up to the widest a tab may be; a name cut off there fades out. Measured again once
// the fonts are in, since they change how wide a name is.
function markClippedTabs(): void {
  for (const label of tabStrip.querySelectorAll<HTMLElement>(".x-apptab > .t")) {
    label.classList.toggle("is-clipped", label.scrollWidth > label.clientWidth);
  }
}
void document.fonts.ready.then(markClippedTabs);

// Each app open inside gets a tab after Home, in the order they were opened. Home puts the board in front and keeps
// every app open behind it; an app's tab brings it to the front, and its close button closes it.
function showOpenApps(next: OpenInside): void {
  open = next;
  heardOpen = true;
  const key = (t: OpenInside["tabs"][number]) => `${t.id}\n${t.name}\n${t.split ?? ""}`;
  // The same tabs in the same order and pairs: only which is in front (or a divider) changed, so the tabs stay as they
  // are (a tab easing into its place after a drag keeps easing).
  const drawn = [...tabStrip.querySelectorAll<HTMLElement>(".x-apptab")];
  if (drawn.length === next.tabs.length && drawn.every((tab, k) => tab.dataset.key === key(next.tabs[k]!))) {
    markFront(next);
    return;
  }
  const focusedId = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".x-apptab")?.dataset.id;
  const before = tabPlaces();
  for (const old of tabStrip.querySelectorAll(":scope > .x-apptab, :scope > .x-pair")) old.remove();
  const drag = (event: PointerEvent) => dragTab(event, {
    move: (id, to) => api.moveTab(id, to),
    hover: (id, x, y) => void api.splitHover(id, x, y),
    drop: (id) => api.splitDrop(id),
  });
  for (let k = 0; k < next.tabs.length; k++) {
    const t = next.tabs[k]!;
    const tab = makeTab(t);
    tab.dataset.key = key(t);
    const partner = next.tabs[k + 1];
    if (t.split === "left" && partner?.split === "right") {
      // A split: its two tabs joined into one, dragged as one.
      const other = makeTab(partner);
      other.dataset.key = key(partner);
      const pair = el("span", "x-pair");
      pair.dataset.id = t.id;
      // At its right end, the button that separates the two again; the half in front stays in front.
      const apart = el("button", "x-unsplit");
      apart.setAttribute("type", "button");
      apart.setAttribute("aria-label", `Separate ${t.name} and ${partner.name}`);
      apart.title = "Separate";
      apart.innerHTML = UNSPLIT_ICON;
      apart.addEventListener("click", (event) => {
        event.stopPropagation();
        api.separate(open.front === partner.id ? partner.id : t.id);
      });
      pair.append(tab, other, apart);
      pair.addEventListener("pointerdown", drag);
      tabStrip.append(pair);
      k++;
    } else {
      tab.addEventListener("pointerdown", drag);
      tabStrip.append(tab);
    }
  }
  if (focusedId !== undefined) tabStrip.querySelector<HTMLElement>(`.x-apptab[data-id="${CSS.escape(focusedId)}"]`)?.focus();
  markClippedTabs();
  settleDraggedTab(tabStrip);
  markFront(next);
  easeTabs(before);
}

// Where each tab and each pair's outline was, before the tabs are drawn again.
interface TabPlace { left: number; paired: boolean; background: string; radius: string }
interface TabPlaces { tabs: Map<string, TabPlace>; pairs: Map<string, { rect: DOMRect; right: string; lit: boolean }> }
function tabPlaces(): TabPlaces {
  const tabs = new Map<string, TabPlace>();
  for (const tab of tabStrip.querySelectorAll<HTMLElement>(".x-apptab")) {
    const pair = tab.parentElement?.classList.contains("x-pair") ? tab.parentElement : null;
    // A half of a pair looks like its share of the pair's fill, with square corners at the seam.
    const look = getComputedStyle(tab);
    const background = pair && look.backgroundColor === "rgba(0, 0, 0, 0)" ? getComputedStyle(pair).backgroundColor : look.backgroundColor;
    tabs.set(tab.dataset.id ?? "", { left: tab.getBoundingClientRect().left, paired: pair !== null, background, radius: look.borderRadius });
  }
  const pairs = new Map<string, { rect: DOMRect; right: string; lit: boolean }>();
  for (const pair of tabStrip.querySelectorAll<HTMLElement>(".x-pair")) {
    const halves = pair.querySelectorAll<HTMLElement>(":scope > .x-apptab");
    pairs.set(pair.dataset.id ?? "", { rect: pair.getBoundingClientRect(), right: halves[1]?.dataset.id ?? "", lit: pair.classList.contains("on") });
  }
  return { tabs, pairs };
}

// After the tabs are drawn again, each eases from where it was to where it is now (a tab new to the strip fades in),
// so a pair coming apart or together reads as one movement: a pair's outline that is gone fades out where it was, and
// one that is new fades in round its tabs as they slide together. A tab settling after a drag eases on its own.
const EASE = { duration: 280, easing: "cubic-bezier(.16, 1, .3, 1)" };
// A pair coming apart or together eases in and out, slower, so its fills and corners can cross over softly.
const SOFT = { duration: 360, easing: "cubic-bezier(.4, 0, .2, 1)" };
const APART = 3;
function easeTabs(before: TabPlaces): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const liquid = new Set<HTMLElement>();
  // A pair come apart: its two tabs pull away from each other like two drops of one, a neck between them thinning
  // until it snaps, then settle into their places.
  for (const [id, was] of before.pairs) {
    if (tabStrip.querySelector(`.x-pair[data-id="${CSS.escape(id)}"]`)) continue;
    const left = tabStrip.querySelector<HTMLElement>(`:scope > .x-apptab[data-id="${CSS.escape(id)}"]`);
    const right = tabStrip.querySelector<HTMLElement>(`:scope > .x-apptab[data-id="${CSS.escape(was.right)}"]`);
    const a = before.tabs.get(id);
    const b = before.tabs.get(was.right);
    if (left && right && a && b && was.lit) {
      pullApart(left, right, a.left, b.left, was.rect);
      liquid.add(left).add(right);
    } else {
      const outline = el("span", "x-pair-gone");
      Object.assign(outline.style, { left: `${was.rect.left}px`, top: `${was.rect.top}px`, width: `${was.rect.width}px`, height: `${was.rect.height}px` });
      document.body.append(outline);
      outline.animate([{ opacity: 1 }, { opacity: 0 }], SOFT).finished.then(() => outline.remove(), () => outline.remove());
    }
  }
  // A new pair: its two tabs, adjacent or far apart, travel to each other and flow together into one.
  for (const pair of tabStrip.querySelectorAll<HTMLElement>(".x-pair")) {
    const id = pair.dataset.id ?? "";
    if (before.pairs.has(id)) continue;
    const [left, right] = pair.querySelectorAll<HTMLElement>(":scope > .x-apptab");
    const a = left && before.tabs.get(left.dataset.id ?? "");
    const b = right && before.tabs.get(right.dataset.id ?? "");
    if (left && right && a && b) {
      flowTogether(pair, left, right, a, b);
      liquid.add(left).add(right);
    } else {
      pair.animate([{ boxShadow: "inset 0 0 0 1px transparent", backgroundColor: "transparent" }, { boxShadow: getComputedStyle(pair).boxShadow, backgroundColor: getComputedStyle(pair).backgroundColor }], SOFT);
    }
  }
  // Every other tab eases from where it was to where it is now; a tab new to the strip fades in.
  for (const tab of tabStrip.querySelectorAll<HTMLElement>(".x-apptab")) {
    if (tab.classList.contains("is-dragged") || liquid.has(tab)) continue;
    const was = before.tabs.get(tab.dataset.id ?? "");
    if (was === undefined) {
      tab.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
      continue;
    }
    const dx = was.left - tab.getBoundingClientRect().left;
    if (Math.abs(dx) >= 0.5) tab.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], EASE);
  }
}

// The liquid layer: the tabs' fills drawn as plain shapes under a filter (blur, then a sharp cut of the alpha) that
// melts shapes that come near into one and stretches a neck between shapes that part. While it shows, the tabs' own
// fills and the pair's outline are off and their labels ride on top of it.
const SPREAD = 7;          // how far past their places the two tabs of a pair coming apart pull before settling
function liquidLayer(): { layer: HTMLElement; shape(rect: DOMRect | { left: number; top: number; width: number; height: number }): HTMLElement; end(): void } {
  tabStrip.querySelector(":scope > .x-goo")?.remove();
  const layer = el("span", "x-goo");
  tabStrip.prepend(layer);
  tabStrip.classList.add("is-liquid");
  const base = tabStrip.getBoundingClientRect();
  return {
    layer,
    shape(rect) {
      const s = el("span");
      Object.assign(s.style, { left: `${rect.left - base.left + tabStrip.scrollLeft}px`, top: `${rect.top - base.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      layer.append(s);
      return s;
    },
    end() {
      layer.remove();
      tabStrip.classList.remove("is-liquid");
    },
  };
}

function pullApart(left: HTMLElement, right: HTMLElement, leftWas: number, rightWas: number, pill: DOMRect): void {
  const duration = 520;
  const l = left.getBoundingClientRect();
  const r = right.getBoundingClientRect();
  const goo = liquidLayer();
  // Each shape is its tab's place now; the right one starts as the rest of the pill, its Separate button too.
  const sl = goo.shape(l);
  const sr = goo.shape({ left: r.left, top: r.top, width: Math.max(r.width, pill.right - rightWas), height: r.height });
  const frames = (from: number, out: number): Keyframe[] => [
    { transform: `translateX(${from}px)`, easing: "cubic-bezier(.45, 0, .55, 1)" },
    { transform: `translateX(${out}px)`, offset: 0.55, easing: "cubic-bezier(.2, .9, .3, 1)" },
    { transform: "none" },
  ];
  const fl = frames(leftWas - l.left, -SPREAD);
  const fr = frames(rightWas - r.left, SPREAD);
  for (const [node, f] of [[left, fl], [sl, fl], [right, fr], [sr, fr]] as const) node.animate(f, { duration });
  // Once the neck has snapped, the shapes are plain again; the one whose tab is not in front fades as they settle.
  setTimeout(() => {
    goo.layer.classList.add("is-plain");
    sr.style.width = `${r.width}px`;
    for (const [tab, shape] of [[left, sl], [right, sr]] as const) {
      if (!tab.classList.contains("on")) shape.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration * 0.45, fill: "forwards", easing: "ease-out" });
    }
  }, duration * 0.55);
  setTimeout(() => goo.end(), duration);
}

function flowTogether(pair: HTMLElement, left: HTMLElement, right: HTMLElement, leftWas: TabPlace, rightWas: TabPlace): void {
  const l = left.getBoundingClientRect();
  const r = right.getBoundingClientRect();
  const p = pair.getBoundingClientRect();
  const dl = leftWas.left - l.left;
  const dr = rightWas.left - r.left;
  // The farther they come, the longer they take.
  const duration = Math.min(700, 380 + Math.max(Math.abs(dl), Math.abs(dr)) * 0.5);
  const goo = liquidLayer();
  const sl = goo.shape(l);
  const sr = goo.shape({ left: r.left, top: r.top, width: p.right - r.left, height: r.height });
  const easing = "cubic-bezier(.5, 0, .2, 1)";
  tabStrip.classList.remove("is-liquid");
  const outline = getComputedStyle(pair).boxShadow;
  tabStrip.classList.add("is-liquid");
  for (const [node, d] of [[left, dl], [sl, dl], [right, dr], [sr, dr]] as const) {
    node.animate([{ transform: `translateX(${d}px)` }, { transform: "none" }], { duration, easing });
  }
  // A tab that has to pass its partner to reach its side lets its name go while it crosses, so the two names never
  // run over each other; its fill still carries it across.
  if (leftWas.left > rightWas.left) {
    const crossing = Math.abs(dl) > Math.abs(dr) ? left : right;
    crossing.querySelector<HTMLElement>(".t")?.animate([{ opacity: 1 }, { opacity: 0, offset: 0.2 }, { opacity: 0, offset: 0.75 }, { opacity: 1 }], { duration });
  }
  // A tab that was not lit fills in on the way.
  for (const [shape, was] of [[sl, leftWas], [sr, rightWas]] as const) {
    if (was.background === "rgba(0, 0, 0, 0)") shape.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration * 0.6, easing: "ease-out" });
  }
  pair.animate([{ boxShadow: "inset 0 0 0 1px transparent" }, { boxShadow: "inset 0 0 0 1px transparent", offset: 0.8 }, { boxShadow: outline }], { duration });
  setTimeout(() => goo.end(), duration);
}

// A window in two: the Separate button of a split's tabs.
const UNSPLIT_ICON = '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M8 2.75v10.5"/></svg>';

function makeTab(t: OpenInside["tabs"][number]): HTMLElement {
  const tab = tabTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
  tab.dataset.id = t.id;
  tab.title = t.name;
  tab.querySelector(".t")!.textContent = t.name;
  const close = tab.querySelector<HTMLElement>(".x")!;
  close.setAttribute("aria-label", `Close ${t.name}`);
  const toFront = () => { if (open.front !== t.id) void api.run("open_microapp", { id: t.id, where: "inside" }); };
  const closeIt = (event: Event) => {
    event.stopPropagation();
    void api.run("close_microapp", { id: t.id });
  };
  tab.addEventListener("click", toFront);
  onActivate(tab, toFront);
  close.addEventListener("click", closeIt);
  onActivate(close, closeIt);
  tab.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    api.surfaceMenu(t.id);
  });
  return tab;
}

// The tab in front lit (a pair lit whole when either half is), Home's tab lit when nothing is, the tab in front
// scrolled into view when the tabs no longer fit, and the divider where the split in front has it.
function markFront(next: OpenInside): void {
  for (const tab of tabStrip.querySelectorAll<HTMLElement>(".x-apptab")) {
    const inFront = next.front === tab.dataset.id;
    tab.classList.toggle("on", inFront);
    tab.setAttribute("aria-selected", String(inFront));
  }
  for (const pair of tabStrip.querySelectorAll<HTMLElement>(".x-pair")) {
    pair.classList.toggle("on", pair.querySelector(".x-apptab.on") !== null);
  }
  tabStrip.querySelector<HTMLElement>(".x-apptab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  homeTab.classList.toggle("on", next.front === null);
  homeTab.setAttribute("aria-selected", String(next.front === null));
  // Home is hidden under an app in front, so the gaps round a split show the plain ground, not Home's widgets.
  document.body.classList.toggle("has-front", next.front !== null);
  placeDivider();
}

// The split in front's divider: a handle in the gap between its two halves, where the board shows through. Dragged, it
// tells the main process the left half's new share; double-clicked, it goes back to the middle.
const divider = document.querySelector<HTMLElement>(".x-divider")!;
let dividerRatio: number | undefined;
function placeDivider(ratio = open.tabs.find((t) => t.id === open.front)?.ratio, dragged = false): void {
  // While it is dragged, only the pointer moves it: the main process's answers trail the pointer and would pull it back.
  if (divider.classList.contains("is-dragging") && !dragged) return;
  dividerRatio = ratio;
  divider.hidden = ratio === undefined;
  if (ratio !== undefined) divider.style.left = `${Math.round(innerWidth * ratio) - Math.floor(divider.offsetWidth / 2)}px`;
}
addEventListener("resize", () => placeDivider(dividerRatio));
divider.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  divider.setPointerCapture(event.pointerId);
  divider.classList.add("is-dragging");
  let asked = false;
  let latest = dividerRatio ?? 0.5;
  const move = (ev: PointerEvent) => {
    const lo = Math.min(0.5, (MIN_HALF + divider.offsetWidth / 2) / innerWidth);
    latest = Math.min(1 - lo, Math.max(lo, ev.clientX / innerWidth));
    placeDivider(latest, true);
    if (asked) return;
    asked = true;
    requestAnimationFrame(() => {
      asked = false;
      api.splitRatio(latest);
    });
  };
  const up = () => {
    divider.removeEventListener("pointermove", move);
    divider.removeEventListener("pointerup", up);
    divider.removeEventListener("pointercancel", up);
    divider.classList.remove("is-dragging");
    api.splitRatio(latest);
  };
  divider.addEventListener("pointermove", move);
  divider.addEventListener("pointerup", up);
  divider.addEventListener("pointercancel", up);
});
divider.addEventListener("dblclick", () => api.splitRatio(0.5));
const MIN_HALF = 320;

// Edit mode starts from Home's menu (a right-click on Home or a widget) or from an empty Home's own button. Done
// shows in the bar only while it lasts, so the bar is otherwise the tabs and Settings.
function setEditing(on: boolean): void {
  editing = on;
  root.classList.toggle("is-editing", on);
  editButton.hidden = !on;
  draw();
}

// The apps list can be hidden; Home then has the window to itself, centred. The choice is kept on this Mac only
// where the page may keep it, and the list shows when it cannot be read.
const COLLAPSED_KEY = "lobby.apps-hidden";
function setCollapsed(on: boolean, focus = false): void {
  closeMenu();
  main.classList.toggle("is-collapsed", on);
  const label = on ? "Show apps" : "Hide apps";
  collapseButton.setAttribute("aria-label", label);
  collapseButton.title = label;
  collapseButton.setAttribute("aria-expanded", String(!on));
  try {
    if (on) localStorage.setItem(COLLAPSED_KEY, "1");
    else localStorage.removeItem(COLLAPSED_KEY);
  } catch {
    // A page that may not keep it shows the list next time.
  }
  if (focus) collapseButton.focus();
}
function collapsedBefore(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

// Add: the ways a microapp comes to this Mac. Adding one is the settings view's to do (the board can install
// nothing), so each opens Settings on Microapps.
function addMenu(): HTMLElement {
  const menu = el("div", "c-menu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Add apps");
  const toSettings = () => api.openSettings("microapps");
  menu.append(
    menuItem("Add from a folder…", "folder", toSettings),
    menuItem("Add from a git address…", "link", toSettings),
    menuItem("Make one with your agent…", "terminal", toSettings),
  );
  return menu;
}

// The bar is the window's title bar: as tall as macOS's title bar for this window, its content past the lights,
// and at 12 px from the edge in full screen, where there are none. Its slide is turned on only once these first
// values are in, so it does not play when the page opens.
async function chrome(): Promise<void> {
  const fullScreen = (full: boolean) => root.classList.toggle("is-full-screen", full);
  api.onFullScreen(fullScreen);
  try {
    const bar = await api.chrome();
    root.style.setProperty("--lobby-board-bar-height", `${bar.barHeight}px`);
    root.style.setProperty("--lobby-board-bar-inset", `${bar.inset}px`);
    fullScreen(bar.fullScreen);
  } finally {
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add("is-ready")));
  }
}

async function start(): Promise<void> {
  // The pointer or the keyboard on the gear makes settings ahead, hidden, so the click shows it at once.
  const gear = document.querySelector<HTMLElement>(".settings")!;
  gear.addEventListener("click", () => api.openSettings());
  gear.addEventListener("pointerenter", () => api.prepareSettings(true));
  gear.addEventListener("focus", () => api.prepareSettings(true));
  gear.addEventListener("pointerleave", () => api.prepareSettings(false));
  gear.addEventListener("blur", () => api.prepareSettings(false));
  editButton.addEventListener("click", () => setEditing(false));
  api.onEditLayout(() => { if (!editing) setEditing(true); });
  // A right-click on Home asks Lobby for Home's menu; one inside a widget reaches Lobby without the board.
  home.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    api.homeMenu();
  });
  addButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (addButton.parentElement!.querySelector(":scope > .c-menu")) return closeMenu();
    showMenu(addButton.parentElement!, addMenu());
  });
  collapseButton.addEventListener("click", () => setCollapsed(!main.classList.contains("is-collapsed"), true));
  if (collapsedBefore()) setCollapsed(true);
  // A mouse wheel scrolls the tabs sideways once they no longer fit.
  tabStrip.addEventListener("wheel", (event) => {
    if (tabStrip.scrollWidth <= tabStrip.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    tabStrip.scrollLeft += event.deltaY;
    event.preventDefault();
  }, { passive: false });
  search.addEventListener("input", drawApps);
  // Lobby ignores it when Home is already in front, so the tab never has to be sure which is.
  const goHome = () => api.showHome();
  homeTab.addEventListener("click", goHome);
  onActivate(homeTab, goHome);
  api.onSurface(showOpenApps);
  document.addEventListener("click", closeMenu);
  document.addEventListener("keydown", (event) => {
    // Esc in the search box clears the search, and nothing else.
    if (event.key !== "Escape" || event.target instanceof HTMLInputElement) return;
    if (arranging?.lifted) void dropWidget(true);
    else if (openMenu) closeMenu();
    else if (editing) setEditing(false);
  });
  new ResizeObserver(() => layOut()).observe(home);
  // Lobby losing focus mid-drag (another app, a dialog) puts everything back.
  window.addEventListener("blur", () => { if (arranging) void dropWidget(true); });
  api.onBoard(async (next) => {
    if (saving) {
      arrived = next;
      return;
    }
    // A change from elsewhere (the agent, another command) mid-drag: the drag is put back, then the change drawn.
    if (arranging) await dropWidget(true);
    layout = next;
    draw();
  });

  const [microapps, listed, first] = await Promise.all([api.microapps(), api.run("list_microapps"), api.run("read_board"), chrome().catch(() => undefined)]);
  entries = new Map(microapps.map((m) => [m.id, m]));
  if (listed.ok) infos = new Map((listed.value as MicroappInfo[]).map((m) => [m.id, m]));
  if (first.ok) layout = first.value as BoardLayout;
  // Pages left open inside Lobby across a reload of this page keep their tabs, until Lobby says which is in front.
  if (!heardOpen) {
    const tabs = [...infos.values()].filter((m) => m.open === "inside").map((m) => ({ id: m.id, name: m.name }));
    if (tabs.length > 0) showOpenApps({ tabs, front: null });
  }
  draw();
  drawApps();
}

void start();
