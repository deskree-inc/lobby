// Home: Lobby's bar over a grid of square cells, beside the list of installed apps. Each widget is a microapp's
// page in a sandboxed frame on its own site, taking 1, 2 or 4 cells, at the cell it was put on. In edit mode the empty
// cells show, and widgets can be moved anywhere, resized, added and removed; saved, the widgets sit on the page with
// nothing around them. The page owns nothing: every change is a command, and it redraws from the layout the main
// process sends back. A microapp with no widget of its own can be on Home too, as a tile Lobby draws: its icon and
// name, which open it (ADR 0089).
import { addAt, cellsFor, emptyCells, moveTo, rowsUsed, samePlaces, settle, type Placed } from "../../shared/board-places";
import { iconSvg, type IconName } from "../../shared/icons";
import type { SharedSession } from "../../shared/types";
import { BROWSE, communityPage as drawCommunity, type Browse, type CommunityList, type CommunityPage } from "./community-view";
import { MAKE, makingOf } from "./making-view";
import type { MakeAnswer, MakeWith, Making, MakingNow } from "../../shared/making";
import { docsNodes, markDocsRail, type DocsText } from "./docs-view";
import { DOCS_LINK } from "../../shared/docs";
import { isGroupId, type Here } from "../../shared/community-page";
import { noticeWords, type UpdateNotice } from "../../shared/update-notice";
import { cellAt, fitting } from "./grid";
import { matches } from "./microapps-view";
import { canRemove, headLine, letterOf, readsSessions, sessionStatus, trail } from "./session-view";
import { dragTab, settleDraggedTab } from "./tab-drag";
import { easeTabs, tabPlaces } from "./tab-join";
import { PANEL_DEFAULT } from "../../shared/panel";
import { panelHandle, setPanelWidth } from "../panel-resize";

interface Saved { id: string; size: string; column?: number; row?: number }
interface BoardLayout { widgets: Saved[] }
interface MicroappEntry { id: string; name: string; site: string; hasIcon: boolean; widgetFile?: string }
interface MicroappInfo { id: string; name: string; description: string; hasWidget: boolean; hasPage: boolean; sizes: string[]; open: string; ownSessionControls?: boolean }
type Result<T> = { ok: true; value: T } | { ok: false; reason: string };
interface BoardApi {
  run(name: string, input?: unknown): Promise<Result<unknown>>;
  onBoard(cb: (layout: BoardLayout) => void): () => void;
  microapps(): Promise<MicroappEntry[]>;
  openSettings(section?: "microapps" | "add-folder" | "add-git" | "add-artifact"): void;
  community(): Promise<Exclude<CommunityList, "loading">>;
  onOpenCommunity(cb: (view: string | null | undefined) => void): () => void;
  communityTab(place: number | null): void;
  communityHere(): Promise<Here>;
  copyRequest(words: string): Promise<boolean>;
  making(): Promise<MakingNow>;
  makeApp(words: string): Promise<MakeAnswer>;
  changeMaking(id: string, words: string): Promise<MakeAnswer>;
  fixMaking(id: string): Promise<MakeAnswer>;
  retryMaking(id: string): Promise<MakeAnswer>;
  stopMaking(id: string): Promise<void>;
  deleteMaking(id: string): Promise<void>;
  tryMaking(id: string): Promise<boolean>;
  addMaking(id: string): void;
  makingAgent(): void;
  onMaking(cb: (list: Making[]) => void): () => void;
  onGoHome(cb: () => void): () => void;
  addFromCommunity(id: string): void;
  docs(): Promise<Exclude<DocsText, "loading">>;
  copyDocs(): Promise<boolean>;
  docsTab(place: number | null): void;
  onOpenDocs(cb: (open: boolean) => void): () => void;
  prepareSettings(on: boolean): void;
  homeMenu(): void;
  editing(on: boolean): void;
  onEditLayout(cb: () => void): () => void;
  chrome(): Promise<{ barHeight: number; inset: number; end?: number; fullScreen: boolean; panelWidth: number }>;
  setPanelWidth(width: number): void;
  onPanelWidth(cb: (width: number) => void): () => void;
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
  session(microapp: string): Promise<SharedSession | undefined>;
  copyInvitation(microapp: string): Promise<void>;
  removeFromSession(microapp: string, participant: number): Promise<void>;
  leaveSession(microapp: string): Promise<void>;
  updates(): Promise<UpdateNotice>;
  onUpdates(cb: (notice: UpdateNotice) => void): () => void;
  openUpdate(which: string): void;
}

const api = (window as unknown as { lobbyBoard: BoardApi }).lobbyBoard;
const root = document.documentElement;
const home = document.querySelector<HTMLElement>(".x-home")!;
const board = document.querySelector<HTMLElement>(".x-board")!;
const empty = document.querySelector<HTMLElement>(".x-empty")!;
const doneButton = document.querySelector<HTMLButtonElement>(".edit")!;
const gearButton = document.querySelector<HTMLButtonElement>(".x-bar-end > .settings")!;
const updateButton = document.querySelector<HTMLButtonElement>(".x-update")!;
const homeTab = document.querySelector<HTMLElement>(".c-tab.home")!;
const tabStrip = homeTab.parentElement!;
const main = document.querySelector<HTMLElement>(".x-main")!;
const addButton = document.querySelector<HTMLButtonElement>(".x-add")!;
const microappsButton = document.querySelector<HTMLButtonElement>(".x-microapps")!;
const editLayoutButton = document.querySelector<HTMLButtonElement>(".x-editlayout")!;
const apps = document.querySelector<HTMLElement>(".x-apps")!;
// One app's tab, copied for each app open inside. Its name is set as text.
const tabTemplate = document.querySelector<HTMLTemplateElement>(".x-apptab-template")!;
const appList = document.querySelector<HTMLElement>(".x-applist")!;
const communityPage = document.querySelector<HTMLElement>(".x-community")!;
const docsPage = document.querySelector<HTMLElement>(".x-docs")!;
const search = document.querySelector<HTMLInputElement>(".x-apps .c-input")!;

// Lobby's own icons (src/shared/icons.ts). Constant markup: nothing a microapp says ever goes into it.
function icon(name: IconName): SVGSVGElement {
  const template = document.createElement("template");
  template.innerHTML = iconSvg(name);
  return template.content.firstElementChild as SVGSVGElement;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, label: string, iconName: IconName): HTMLButtonElement {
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

// A widget's sizes, smallest first.
const SIZE_RANK = ["small", "medium", "large"];
const SIZE_WORDS: Record<string, string> = { small: "small, 1 cell", medium: "medium, 2 cells", large: "large, 4 cells" };
const sizesOf = (id: string): string[] => [...(infos.get(id)?.sizes ?? [])].sort((a, b) => SIZE_RANK.indexOf(a) - SIZE_RANK.indexOf(b));

let layout: BoardLayout = { widgets: [] };
// What is installed. It changes only when a microapp is installed, updated or removed, and Lobby reloads this page
// each time, so it is read once at start.
let entries = new Map<string, MicroappEntry>();
let infos = new Map<string, MicroappInfo>();
let placed: Placed[] = [];
let placedColumns = 1;
let editing = false;
let editStart: Saved[] | undefined;            // the layout when edit mode began, put back if Home is left mid-edit
const cards = new Map<string, HTMLElement>();   // kept across redraws, so a widget's frame is not rebuilt
let openMenu: (() => void) | undefined;
interface OpenInside { tabs: { id: string; name: string; split?: "left" | "right"; ratio?: number }[]; front: string | null; outside: string[] }
let open: OpenInside = { tabs: [], front: null, outside: [] };
let heardOpen = false;                          // whether Lobby has said what is open since this page loaded

const shown = (): Saved[] => layout.widgets.filter((w) => entries.has(w.id));
// The order Home draws: the one being arranged, then the one being saved, then the saved one.
const order = (): Saved[] => arranging?.preview ?? resizing?.preview ?? held ?? shown();
const addable = (): MicroappInfo[] => [...infos.values()].filter((m) => !layout.widgets.some((w) => w.id === m.id));

function closeMenu(): void {
  openMenu?.();
  openMenu = undefined;
}

// A menu of the design system's kind, under the element it belongs to. One is open at a time, and its first item
// takes the focus so it can be used from the keyboard. `onClose` runs however it closes.
function showMenu(anchor: HTMLElement, menu: HTMLElement, onClose?: () => void): void {
  closeMenu();
  menu.addEventListener("click", (event) => event.stopPropagation());
  anchor.append(menu);
  openMenu = () => {
    menu.remove();
    onClose?.();
  };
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

// Arranging, in edit mode. The widget picked up follows the pointer above the others, and can be put on any cell,
// empty rows included. Held over another widget of its own, the two swap: the other glides to where this one was
// picked up from. Any other widget it covers glides to the free place nearest its own (board-places.ts). Dropping
// saves the place; Esc, or dropping where nothing changed, puts everything back.
interface Arrange {
  id: string; card: HTMLElement; pointerId: number;
  startX: number; startY: number; grabX: number; grabY: number; x: number; y: number;
  cell: number; gap: number; rows: number;
  lifted: boolean; base: Saved[]; preview: Saved[];
  hovering: string | undefined; dwell: number | undefined;
}
let arranging: Arrange | undefined;
let held: Saved[] | undefined;             // the places being saved, drawn until the main process has saved them
let saving = false;
let saved: Promise<void> = Promise.resolve(); // the save under way, which putting an edit back waits for
let arrived: BoardLayout | undefined;      // a layout pushed while saving, drawn once the save is done
const GLIDE = "transform .28s cubic-bezier(.2, .7, .2, 1), background-color .2s, border-color .2s";
const LIFT_AFTER_PX = 4;                   // a press that moves less is a click
const DWELL_MS = 90;                       // how long the pointer rests on a place before Home answers it
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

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

// The places a drop there makes, worked out from the layout at pick-up only, so a preview never feeds back into the
// next answer. The widget stays inside the grid's rows; off the grid, everything goes back, as a drop there would
// leave it.
function placesFor(a: Arrange, place: string): Saved[] {
  if (place === "outside") return a.base;
  const [column, row] = place.split(",").map(Number);
  const span = cellsFor(a.base.find((w) => w.id === a.id)!.size, placedColumns);
  return moveTo(a.base, a.id, { column: column!, row: Math.min(row!, Math.max(0, a.rows - span.rows)) }, placedColumns);
}

function answer(a: Arrange, place: string): void {
  const next = placesFor(a, place);
  if (samePlaces(next, a.preview)) return;
  a.preview = next;
  glide(() => layOut());
  follow(a);
}

function pressWidget(event: PointerEvent, card: HTMLElement, id: string): void {
  if (!editing || event.button !== 0 || arranging || resizing || saving) return;
  if ((event.target as Element).closest("button, .x-resize, .c-menu")) return;
  const rest = slotOf(card);
  const base = placedNow();
  const { cell, gap, rows } = metrics();
  arranging = {
    id, card, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
    grabX: event.clientX - rest.left, grabY: event.clientY - rest.top, x: event.clientX, y: event.clientY, cell, gap,
    rows: Math.max(rows, rowsUsed(placed) + 1),
    lifted: false, base, preview: base, hovering: undefined, dwell: undefined,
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
  const final = cancel ? a.base : placesFor(a, under(a));
  held = final;
  glide(() => layOut(), a.card);
  land(a.card);
  if (samePlaces(final, a.base)) {
    held = undefined;
    return;
  }
  const at = final.find((w) => w.id === a.id)!;
  await save(final, () => api.run("move_widget", { id: a.id, column: at.column, row: at.row }));
}

// Saves places Home has drawn with one command, which settles them the same way in the main process. Pushes that
// arrive meanwhile wait, so the page does not jump; the layout the main process saved is then drawn, refused or not.
function save(drawn: Saved[], command: () => Promise<Result<unknown>>): Promise<void> {
  const run = async () => {
    saving = true;
    held = drawn;
    await command();
    saving = false;
    held = undefined;
    if (arrived) layout = arrived;
    arrived = undefined;
    glide(() => draw());
  };
  saved = saved.then(run, run);
  return saved;
}

// Every widget Home draws, at the place it is drawn now.
function placedNow(): Saved[] {
  const widgets = shown();
  return settle(widgets, placedColumns).map((p, i) => ({ id: p.id, size: widgets[i]!.size, column: p.column, row: p.row }));
}

// Resizing, in edit mode (the product owner, 2026-12-04): an arc at the widget's bottom-right corner, a 4 px stroke
// that follows the card's curve 2 px outside it, as iOS's Control Center has. Dragged, the card follows the pointer,
// between its smallest and largest listed size and a little past them with resistance, its page reflowing as it goes;
// the size nearest is previewed on the grid, the others gliding aside as a drop would leave them. Let go, the card
// glides to that size and it is saved. Esc puts it back. From the keyboard, the arrows step through the sizes.
interface Resize {
  id: string; card: HTMLElement; pointerId: number; grabX: number; grabY: number;
  cell: number; gap: number; sizes: string[]; base: Saved[]; preview: Saved[]; size: string;
}
let resizing: Resize | undefined;
const STRETCH = 0.25;                       // how far the card follows past its largest or smallest size
const SIZE_GLIDE = "width .3s cubic-bezier(.2, .7, .2, 1), height .3s cubic-bezier(.2, .7, .2, 1)";

const HANDLE = '<svg viewBox="0 0 36 36" aria-hidden="true"><path class="hit" d="M34 6V14A20 20 0 0 1 14 34H6"/><path class="arc" d="M34 6V14A20 20 0 0 1 14 34H6"/></svg>';

function resizeHandle(card: HTMLElement, m: MicroappEntry): HTMLElement {
  const handle = el("span", "x-resize");
  handle.tabIndex = 0;
  handle.setAttribute("role", "button");
  handle.setAttribute("aria-label", `Resize ${m.name}`);
  handle.title = "Drag to resize";
  const template = document.createElement("template");
  template.innerHTML = HANDLE;
  handle.append(template.content);
  handle.addEventListener("pointerdown", (event) => pressHandle(event, card, m.id));
  handle.addEventListener("pointermove", moveHandle);
  handle.addEventListener("pointerup", () => void releaseHandle(false));
  handle.addEventListener("pointercancel", () => void releaseHandle(true));
  handle.addEventListener("lostpointercapture", () => { if (resizing?.card === card) void releaseHandle(true); });
  handle.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0 || saving || arranging || resizing) return;
    event.preventDefault();
    const sizes = sizesOf(m.id);
    const now = layout.widgets.find((w) => w.id === m.id)?.size;
    const next = sizes[sizes.indexOf(now ?? "") + step];
    if (!next) return;
    const drawn = moveTo(placedNow(), m.id, { size: next }, placedColumns);
    void save(drawn, () => api.run("move_widget", { id: m.id, size: next })).then(() => {
      card.querySelector<HTMLElement>(".x-resize")?.focus();
    });
    handle.setAttribute("aria-description", `Now ${SIZE_WORDS[next] ?? next}`);
  });
  return handle;
}

// The width and height a size takes on the grid.
function sizePx(size: string, cell: number, gap: number): { width: number; height: number } {
  const span = cellsFor(size, placedColumns);
  return { width: span.columns * cell + (span.columns - 1) * gap, height: span.rows * cell + (span.rows - 1) * gap };
}

// Follows the pointer inside [min, max], and past either end by only a quarter of the way.
const resist = (value: number, min: number, max: number) =>
  value > max ? max + (value - max) * STRETCH : value < min ? min - (min - value) * STRETCH : value;

function pressHandle(event: PointerEvent, card: HTMLElement, id: string): void {
  if (!editing || event.button !== 0 || arranging || resizing || saving) return;
  event.stopPropagation();
  event.preventDefault();
  const sizes = sizesOf(id);
  if (sizes.length < 2) return;
  closeMenu();
  const box = card.getBoundingClientRect();
  const { cell, gap } = metrics();
  const base = placedNow();
  const size = base.find((w) => w.id === id)!.size;
  resizing = { id, card, pointerId: event.pointerId, grabX: box.right - event.clientX, grabY: box.bottom - event.clientY, cell, gap, sizes, base, preview: base, size };
  // The stroke the press landed on holds the pointer; its events reach the handle.
  (event.target as Element).setPointerCapture(event.pointerId);
  root.classList.add("is-resizing");
  card.classList.add("is-resizing");
  card.style.transition = "none";
  card.style.width = `${box.width}px`;
  card.style.height = `${box.height}px`;
}

function moveHandle(event: PointerEvent): void {
  const r = resizing;
  if (!r || event.pointerId !== r.pointerId) return;
  const ends = r.sizes.map((s) => sizePx(s, r.cell, r.gap));
  const slot = slotOf(r.card);
  const width = resist(event.clientX + r.grabX - slot.left, Math.min(...ends.map((e) => e.width)), Math.max(...ends.map((e) => e.width)));
  const height = resist(event.clientY + r.grabY - slot.top, Math.min(...ends.map((e) => e.height)), Math.max(...ends.map((e) => e.height)));
  r.card.style.width = `${width}px`;
  r.card.style.height = `${height}px`;
  // The listed size whose cells are nearest the card's, the one shown now on a tie.
  const across = (width + r.gap) / (r.cell + r.gap);
  const down = (height + r.gap) / (r.cell + r.gap);
  const distance = (s: string) => {
    const span = cellsFor(s, placedColumns);
    return Math.hypot(span.columns - across, span.rows - down) - (s === r.size ? 1e-6 : 0);
  };
  const nearest = [...r.sizes].sort((a, b) => distance(a) - distance(b))[0]!;
  if (nearest === r.size) return;
  r.size = nearest;
  r.preview = moveTo(r.base, r.id, { size: nearest }, placedColumns);
  glide(() => layOut(), r.card);
}

async function releaseHandle(cancel: boolean): Promise<void> {
  const r = resizing;
  if (!r) return;
  resizing = undefined;
  root.classList.remove("is-resizing");
  const final = cancel ? r.base : r.preview;
  held = final;
  // From the size the pointer left it at to its cells' size, then back to the grid's own sizing.
  const card = r.card;
  const from = card.getBoundingClientRect();
  card.style.width = "";
  card.style.height = "";
  glide(() => layOut(), card);
  const to = card.getBoundingClientRect();
  const done = () => {
    card.style.width = "";
    card.style.height = "";
    card.style.transition = "";
    card.classList.remove("is-resizing");
  };
  if (reduced.matches || (Math.abs(from.width - to.width) < 0.5 && Math.abs(from.height - to.height) < 0.5)) done();
  else {
    card.style.width = `${from.width}px`;
    card.style.height = `${from.height}px`;
    void card.offsetWidth;
    card.style.transition = SIZE_GLIDE;
    card.style.width = `${to.width}px`;
    card.style.height = `${to.height}px`;
    const end = (event: TransitionEvent) => {
      if (event.target !== card || event.propertyName !== "width") return;
      card.removeEventListener("transitionend", end);
      card.removeEventListener("transitioncancel", end);
      done();
    };
    card.addEventListener("transitionend", end);
    card.addEventListener("transitioncancel", end);
  }
  if (samePlaces(final, r.base)) {
    held = undefined;
    return;
  }
  await save(final, () => api.run("move_widget", { id: r.id, size: final.find((w) => w.id === r.id)!.size }));
}

// Moving from the keyboard (the product owner, 2026-12-09): a widget's menu moves it one place earlier or later in the
// board's order, the widgets read row by row by their top-left cell. A move puts it on its neighbour's cell with one
// command, as a drop there would, and the focus comes back to its menu button once the board is redrawn. Built each
// time it opens, so the first widget's Move earlier and the last one's Move later are off.
function moveMenu(card: HTMLElement, m: MicroappEntry, opener: HTMLButtonElement): HTMLElement {
  const menu = el("div", "c-menu x-movemenu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", `Move ${m.name}`);
  const ordered = placedNow().sort((a, b) => a.row! - b.row! || a.column! - b.column!);
  const at = ordered.findIndex((w) => w.id === m.id);
  const item = (label: string, step: number) => {
    const node = el("div", "mi", label);
    const to = at < 0 ? undefined : ordered[at + step];
    if (!to) {
      node.setAttribute("role", "menuitem");
      node.setAttribute("aria-disabled", "true");
      return node;
    }
    return chooser(node, "menuitem", () => {
      if (saving || arranging || resizing) return;
      const drawn = moveTo(placedNow(), m.id, { column: to.column, row: to.row }, placedColumns);
      void save(drawn, () => api.run("move_widget", { id: m.id, column: to.column, row: to.row })).then(() => {
        card.querySelector<HTMLElement>(".x-move")?.focus();
      });
    });
  };
  // Esc closes this menu, not the edit, and gives the focus back to its button.
  menu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    opener.focus();
  });
  menu.append(item("Move earlier", -1), item("Move later", 1));
  return menu;
}

// An app's icon, or its name's first letter when it has none or the file is no image. The name is text, never markup.
function appIcon(m: { id: string; name: string; hasIcon: boolean }, className: string): HTMLElement {
  const box = el("span", className);
  const letter = letterOf(m.name);
  if (!m.hasIcon) {
    box.append(letter);
    return box;
  }
  const img = el("img");
  img.alt = "";
  img.src = `/_icons/${encodeURIComponent(m.id)}`;
  img.addEventListener("error", () => img.replaceWith(letter));
  box.append(img);
  return box;
}

// Opens an app in front. Cmd-click (or Cmd-Enter) opens its tab behind and stays on Home, as a browser's Cmd-click does.
function openApp(id: string, event: Event): void {
  if ((event as MouseEvent | KeyboardEvent).metaKey) api.openBehind(id);
  else void api.run("open_microapp", { id });
}

function widgetFrame(m: MicroappEntry): HTMLElement {
  const frame = el("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.dataset.microapp = m.id;
  frame.title = m.name;
  frame.src = `lobby-app://${m.site}/${m.widgetFile}`;
  return frame;
}

// What stands for a microapp with no widget of its own: Lobby's own button, so none of the microapp's code runs.
function appTile(m: MicroappEntry): HTMLElement {
  const tile = el("button", "x-tile");
  tile.type = "button";
  tile.title = m.name;
  tile.setAttribute("aria-label", `Open ${m.name}`);
  tile.append(appIcon(m, "x-tile-icon"), el("span", "x-tile-name", m.name));
  tile.addEventListener("click", (event) => openApp(m.id, event));
  return tile;
}

function makeCard(m: MicroappEntry): HTMLElement {
  const card = el("section", "x-widget");
  card.dataset.id = m.id;

  // Edit mode lays this over the page: it takes the drag, and holds Remove, the menu button that moves the widget from
  // the keyboard (seen only once Tab reaches it) and, for a widget with more than one size, the resize handle at its
  // bottom-right corner.
  const cover = el("div", "x-widget-edit");
  const remove = button("x-remove", `Remove ${m.name}`, "minus");
  const move = button("x-move", `Move ${m.name}`, "ellipsis");
  move.setAttribute("aria-haspopup", "menu");
  move.setAttribute("aria-expanded", "false");
  cover.append(remove, move);
  if (sizesOf(m.id).length > 1) cover.append(resizeHandle(card, m));
  card.append(m.widgetFile === undefined ? appTile(m) : widgetFrame(m), cover);

  remove.addEventListener("click", (event) => {
    event.stopPropagation();
    void api.run("remove_widget", { id: m.id });
  });
  move.addEventListener("click", (event) => {
    event.stopPropagation();
    if (cover.querySelector(":scope > .c-menu")) return closeMenu();
    showMenu(cover, moveMenu(card, m, move), () => move.setAttribute("aria-expanded", "false"));
    move.setAttribute("aria-expanded", "true");
  });
  cover.addEventListener("pointerdown", (event) => pressWidget(event, card, m.id));
  cover.addEventListener("pointermove", moveWidget);
  cover.addEventListener("pointerup", () => void dropWidget(false));
  cover.addEventListener("pointercancel", () => void dropWidget(true));
  cover.addEventListener("lostpointercapture", () => { if (arranging?.card === card) void dropWidget(true); });
  return card;
}

// Every microapp by name, its widget or its tile, with a search over them at the top. One already on Home has a
// checkmark and cannot be chosen again; the others are added in this cell.
function addList(column: number, row: number): HTMLElement {
  const list = el("div", "c-menu x-addlist");
  list.setAttribute("role", "menu");
  list.setAttribute("aria-label", "Add a widget");
  const find = el("label", "c-input-wrap x-addlist-search");
  const input = el("input", "c-input") as HTMLInputElement;
  input.type = "search";
  input.placeholder = "Search widgets";
  input.setAttribute("aria-label", "Search widgets");
  input.spellcheck = false;
  find.append(icon("search"), input);
  // Typing here is the field's: a space must not reach the cell, which would close the list. Enter adds the first
  // widget the search leaves that is not on Home yet.
  input.addEventListener("keydown", (event) => {
    // Escape clears what was typed; with nothing typed it closes the list and gives the focus back to its cell.
    if (event.key === "Escape") {
      if (input.value !== "") return;
      event.preventDefault();
      event.stopPropagation();
      const cell = list.parentElement;
      closeMenu();
      cell?.focus();
      return;
    }
    event.stopPropagation();
    if (event.key !== "Enter") return;
    event.preventDefault();
    shown.querySelector<HTMLElement>(".c-item:not(.is-added):not([hidden])")?.click();
  });

  const onHome = new Set(layout.widgets.map((w) => w.id));
  const widgets = [...infos.values()].sort((a, b) => a.name.localeCompare(b.name));
  const items = widgets.map((m) => {
    const item = el("div", "c-item");
    item.dataset.name = m.name.toLowerCase();
    item.append(el("span", "t", m.name));
    if (onHome.has(m.id)) {
      item.classList.add("is-added");
      item.setAttribute("role", "menuitem");
      item.setAttribute("aria-disabled", "true");
      item.title = "Already on Home";
      item.append(icon("check"));
      return item;
    }
    return chooser(item, "menuitem", () => {
      // Drawn in this cell at once, then added there.
      const drawn = addAt(placedNow(), { id: m.id, size: m.sizes[0] ?? "small" }, { column, row }, placedColumns);
      void save(drawn, () => api.run("add_widget", { id: m.id, column, row }));
    });
  });
  const none = el("div", "x-addlist-none", widgets.length === 0 ? "No microapp is installed yet." : "No widget has that name.");
  const shown = el("div", "x-addlist-items");
  shown.append(...items, none);
  const filter = () => {
    const q = input.value.trim().toLowerCase();
    let any = false;
    for (const item of items) {
      const match = q === "" || (item.dataset.name ?? "").includes(q);
      item.hidden = !match;
      any ||= match;
    }
    none.hidden = any;
  };
  input.addEventListener("input", filter);
  filter();
  list.append(find, shown);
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
    // A key pressed in the open list (Enter on a widget, a space in the search) is the list's, never the cell's: it
    // would open the list again behind the one just chosen.
    if (event.type === "keydown" && event.target !== cell) return;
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
  placed = settle(order(), fit.columns);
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
      el("p", "", "No microapp is installed yet. When one is, you can add it here."));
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
  // Being arranged, a tile opens nothing and takes no Tab stop.
  for (const tile of board.querySelectorAll<HTMLElement>(".x-tile")) tile.inert = editing;
  const isEmpty = widgets.length === 0 && !editing;
  board.hidden = isEmpty;
  empty.hidden = !isEmpty;
  if (isEmpty) drawEmpty();
  layOut();
}

// A microapp open in its own window gets "Bring back into Lobby" on its row, on a line of its own under its name;
// changed in place each time Lobby says what is open outside.
function showBringBack(row: HTMLElement): void {
  const id = row.dataset.id ?? "";
  const holder = row.querySelector<HTMLElement>(":scope > .x-bringback");
  if (!open.outside.includes(id)) {
    holder?.remove();
    return;
  }
  if (holder) return;
  const back = textButton("c-btn", "Bring back into Lobby", "bring-back", () => void api.run("open_microapp", { id, where: "inside" }));
  back.setAttribute("aria-label", `Bring back into Lobby: ${infos.get(id)!.name}`);
  // The row's own open never runs too: not on a click, and not on Enter or Space, which it would cancel first.
  back.addEventListener("click", (event) => event.stopPropagation());
  back.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  });
  const line = el("div", "x-bringback");
  line.append(back);
  row.append(line);
}

// The apps that can be opened, filtered by the search box: every microapp with a page. A microapp that only has a
// widget is made for Home and lives on the grid, not here.
function drawApps(): void {
  const all = [...infos.values()].filter((m) => m.hasPage).sort((a, b) => a.name.localeCompare(b.name));
  const rows = all.filter((m) => matches(m, search.value)).map((m) => {
    const row = el("div", "c-item");
    row.setAttribute("role", "listitem");
    row.dataset.id = m.id;
    const lead = appIcon({ id: m.id, name: m.name, hasIcon: entries.get(m.id)?.hasIcon === true }, "lead x-appicon");
    const text = el("div", "body");
    text.append(el("span", "t", m.name));
    if (m.description.trim() !== "") text.append(el("span", "d", m.description));
    row.append(lead, text);
    row.tabIndex = 0;
    row.title = `Open ${m.name}`;
    const open = (event: Event) => openApp(m.id, event);
    row.addEventListener("click", open);
    onActivate(row, open);
    showBringBack(row);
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
  // Every width read before any class is set, so the strip is laid out once, not once per tab.
  const labels = [...tabStrip.querySelectorAll<HTMLElement>(".x-apptab > .t")];
  const clipped = labels.map((label) => label.scrollWidth > label.clientWidth);
  labels.forEach((label, k) => label.classList.toggle("is-clipped", clipped[k]!));
}
void document.fonts.ready.then(markClippedTabs);

// Each app open inside gets a tab after Home, in the order they were opened. Home puts the board in front and keeps
// every app open behind it; an app's tab brings it to the front, and its close button closes it.
function showOpenApps(next: OpenInside): void {
  open = next;
  heardOpen = true;
  appsKnown = true;
  for (const row of appList.querySelectorAll<HTMLElement>(":scope > .c-item")) showBringBack(row);
  if (next.front !== null) cancelEdit();
  const key = (t: OpenInside["tabs"][number]) => `${t.id}\n${t.name}\n${t.split ?? ""}`;
  // The same tabs in the same order and pairs: only which is in front (or a divider) changed, so the tabs stay as they
  // are (a tab easing into its place after a drag keeps easing).
  const drawn = [...tabStrip.querySelectorAll<HTMLElement>(".x-apptab")];
  if (drawn.length === next.tabs.length && drawn.every((tab, k) => tab.dataset.key === key(next.tabs[k]!))) {
    placeOwnTabs();
    markFront(next);
    return;
  }
  const focusedId = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".x-apptab")?.dataset.id;
  for (const id of [...sessions.keys()]) if (!next.tabs.some((t) => t.id === id)) sessions.delete(id);
  const before = tabPlaces(tabStrip);
  for (const old of tabStrip.querySelectorAll(":scope > .x-apptab, :scope > .x-pair")) old.remove();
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
      pair.addEventListener("pointerdown", dragInStrip);
      tabStrip.append(pair);
      k++;
    } else {
      tab.addEventListener("pointerdown", dragInStrip);
      tabStrip.append(tab);
    }
  }
  if (focusedId !== undefined) tabStrip.querySelector<HTMLElement>(`.x-apptab[data-id="${CSS.escape(focusedId)}"]`)?.focus();
  placeOwnTabs();
  markClippedTabs();
  settleDraggedTab(tabStrip);
  markFront(next, true);
  easeTabs(tabStrip, before);
}

// A window in two: the Separate button of a split's tabs.
const UNSPLIT_ICON = iconSvg("columns-2");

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
// scrolled into view when the tabs no longer fit, and the divider where the split in front has it. Changed tabs have
// their sessions read at once.
function markFront(next: OpenInside, tabsChanged = false): void {
  for (const tab of tabStrip.querySelectorAll<HTMLElement>(".x-apptab")) {
    const inFront = next.front === tab.dataset.id;
    tab.classList.toggle("on", inFront);
    tab.setAttribute("aria-selected", String(inFront));
  }
  for (const pair of tabStrip.querySelectorAll<HTMLElement>(".x-pair")) {
    pair.classList.toggle("on", pair.querySelector(".x-apptab.on") !== null);
  }
  tabStrip.querySelector<HTMLElement>(".x-apptab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (next.front !== null && community.shown) {
    community.shown = false;
    saveCommunity();
  }
  docsHearsFront(next.front);
  showCommunity();
  // Home is hidden under an app in front, so the gaps round a split show the plain ground, not Home's widgets.
  document.body.classList.toggle("has-front", next.front !== null);
  placeDivider();
  drawSessions();
  watchSessions(tabsChanged);
}

// ---- An open microapp in a shared session (stage 4 Task 102)

// Nothing pushes a session's changes to the board, so it reads each open tab's session from the main process (which
// contacts no relay to answer) at once when the tabs change and then every second, only while a microapp is open
// inside and the window is visible. A tab in a session carries a mark; with one in front, the bar shows who is here,
// and its row lets the host copy the invitation, remove someone and end the session, and a guest leave. The row takes
// the tabs' place inside the bar, since the microapp's page covers everything below it. The board never sees the
// invitation: the main process writes the clipboard. Names are other people's words, set as text only, and a failure's
// words never reach the page.
const SESSION_EVERY_MS = 1_000;
const COPIED_MS = 2_000;
type Ask = { kind: "remove"; participant: number } | { kind: "end" };
// copied: the timer that puts Copy invitation back; scrolled: how far the people were scrolled, kept across redraws.
interface SessionRow { id: string; ask?: Ask; copied?: number; scrolled?: number }
let sessions = new Map<string, SharedSession>();
let sessionTimer: number | undefined;
let sessionRead = 0;                            // the latest read; an older one's answers are dropped
let sessionRow: SessionRow | undefined;
const sessionControl = el("button", "c-selector x-sess");
sessionControl.type = "button";
sessionControl.setAttribute("aria-haspopup", "dialog");
sessionControl.setAttribute("aria-expanded", "false");
const sessionPanel = el("div", "x-sesspanel");
sessionPanel.setAttribute("role", "dialog");
sessionPanel.setAttribute("aria-label", "Session");

// A failed read keeps that microapp's last answer. An answer equal to the last redraws nothing.
function readSessions(): void {
  const read = ++sessionRead;
  const ids = open.tabs.map((t) => t.id);
  void Promise.allSettled(ids.map((id) => api.session(id))).then((answers) => {
    if (read !== sessionRead) return;
    const next = new Map<string, SharedSession>();
    ids.forEach((id, k) => {
      const answer = answers[k]!;
      const s = answer.status === "fulfilled" ? answer.value : sessions.get(id);
      if (s !== undefined) next.set(id, s);
    });
    if (JSON.stringify([...next]) === JSON.stringify([...sessions])) return;
    sessions = next;
    drawSessions();
  });
}

function watchSessions(tabsChanged = false): void {
  const reads = readsSessions(open.tabs.length, document.visibilityState);
  if (reads && sessionTimer === undefined) {
    readSessions();
    sessionTimer = window.setInterval(readSessions, SESSION_EVERY_MS);
  } else if (reads && tabsChanged) {
    readSessions();
  } else if (!reads && sessionTimer !== undefined) {
    window.clearInterval(sessionTimer);
    sessionTimer = undefined;
  }
}

// One letter for each person, with the whole name as its title.
function sessionPeople(people: SharedSession["people"]): HTMLElement {
  const letters = el("span", "x-people");
  letters.append(...people.map((p) => {
    const letter = el("span", "", letterOf(p.name));
    letter.title = p.name;
    return letter;
  }));
  return letters;
}

// A tab in a session carries the mark, and its title says so. True when the mark came or went.
function markSession(tab: HTMLElement): boolean {
  const inSession = sessions.has(tab.dataset.id ?? "");
  const mark = tab.querySelector(":scope > .ic.mark");
  if (inSession === (mark !== null)) return false;
  const name = tab.querySelector(".t")?.textContent ?? "";
  if (inSession) {
    const users = icon("users");
    users.classList.add("mark");
    tab.prepend(users);
    tab.title = `${name} · in a session`;
  } else {
    mark!.remove();
    tab.title = name;
  }
  return true;
}

// The marks, the control for the microapp in front, and its row, from the last answers.
function drawSessions(): void {
  let marked = false;
  for (const tab of tabStrip.querySelectorAll<HTMLElement>(".x-apptab")) marked = markSession(tab) || marked;
  if (marked && !tabStrip.hidden) markClippedTabs();
  const id = open.front;
  // A microapp whose page shows its session's controls ("sessionControls": "page") keeps its tab's mark and gets no
  // button in the bar: its own Copy invitation and leave() stand in for the row's (ADR 0052).
  const s = id === null || infos.get(id)?.ownSessionControls === true ? undefined : sessions.get(id);
  // The row closes when the microapp in front changes or its session ends.
  if (sessionRow && (sessionRow.id !== id || s === undefined)) closeSessionRow();
  if (s === undefined) {
    sessionControl.remove();
    return;
  }
  const status = sessionStatus(s.state);
  sessionControl.classList.toggle("is-warning", status.dot === "warning");
  sessionControl.classList.toggle("on", sessionRow !== undefined);
  sessionControl.setAttribute("aria-expanded", String(sessionRow !== undefined));
  const chevron = icon("chevron-down");
  chevron.classList.add("chev");
  sessionControl.replaceChildren(el("span", "c-dot"), el("span", "", status.words), sessionPeople(s.people), chevron);
  if (!sessionControl.isConnected) document.querySelector(".x-bar > .x-bar-end")!.before(sessionControl);
  if (sessionRow) drawSessionRow(sessionRow, s);
}

function openSessionRow(): void {
  const id = open.front;
  if (id === null || !sessions.has(id) || infos.get(id)?.ownSessionControls === true) return;
  closeMenu();
  sessionRow = { id };
  tabStrip.hidden = true;
  tabStrip.after(sessionPanel);
  drawSessions();
}

function closeSessionRow(): void {
  if (!sessionRow) return;
  window.clearTimeout(sessionRow.copied);
  sessionRow = undefined;
  sessionPanel.remove();
  sessionPanel.replaceChildren();
  tabStrip.hidden = false;
  sessionControl.classList.remove("on");
  sessionControl.setAttribute("aria-expanded", "false");
  markClippedTabs();
  tabStrip.querySelector<HTMLElement>(".x-apptab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function textButton(className: string, label: string, key: string, act: () => void): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.dataset.key = key;
  b.addEventListener("click", act);
  return b;
}

// A question asked once, in the row's place: the question over its note, then Cancel and the confirm at the row's end.
function sessionAsk(row: SessionRow, question: string, note: string, confirm: string, act: () => void): HTMLElement {
  const ask = el("div", "ask");
  const words = el("div", "qd");
  words.append(el("div", "q", question), el("div", "d", note));
  const acts = el("div", "acts");
  acts.append(
    textButton("c-btn ghost", "Cancel", "cancel", () => {
      row.ask = undefined;
      drawSessions();
    }),
    textButton("c-btn danger", confirm, "confirm", act),
  );
  ask.append(words, acts);
  return ask;
}

// Redrawn whole from the last answer and the row's own state; the button that had the keyboard keeps it.
function drawSessionRow(row: SessionRow, s: SharedSession): void {
  const id = row.id;
  const name = open.tabs.find((t) => t.id === id)?.name ?? id;
  // Someone already gone takes their question with them.
  const asked = row.ask;
  if (asked?.kind === "remove" && !s.people.some((p) => p.participant === asked.participant)) row.ask = undefined;
  const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".x-sesspanel [data-key]")?.dataset.key;
  const drawn = sessionPanel.querySelector<HTMLElement>(".x-sesspeople");
  if (drawn) row.scrolled = drawn.scrollLeft;
  // Each action's failure leaves the row as it was; the next read redraws from what session() says.
  const leave = () => void api.leaveSession(id).then(readSessions, () => undefined);

  const ask = row.ask;
  if (ask?.kind === "remove") {
    const person = s.people.find((p) => p.participant === ask.participant)!;
    sessionPanel.replaceChildren(sessionAsk(row, `Remove ${person.name}?`,
      "They can join again with the invitation. To keep them out, end the session and start a new one.", "Remove",
      () => void api.removeFromSession(id, ask.participant).then(() => {
        if (row.ask === ask) row.ask = undefined;
        readSessions();
      }, () => undefined)));
  } else if (ask?.kind === "end") {
    sessionPanel.replaceChildren(sessionAsk(row, `End ${name}?`, "Everyone in it is taken out.", "End session", leave));
  } else {
    const head = el("div", "ph");
    head.append(el("div", "n", name), el("div", "d", headLine(s)));
    const here = el("div", "mh", `Here · ${s.people.length}`);
    const who = el("div", "x-sesspeople");
    who.append(...s.people.map((p) => {
      const item = el("div", "who");
      const letter = el("span", "x-letter", letterOf(p.name));
      letter.title = p.name;
      item.append(letter, el("span", "n", p.name));
      const words = trail(s, p.participant);
      if (words !== undefined) item.append(el("span", "trail", words));
      if (canRemove(s, p.participant)) {
        const remove = textButton("c-btn ghost", "Remove", `remove:${p.participant}`, () => {
          row.ask = { kind: "remove", participant: p.participant };
          drawSessions();
        });
        remove.setAttribute("aria-label", `Remove ${p.name}`);
        item.append(remove);
      }
      return item;
    }));
    const parts: HTMLElement[] = [head, here, who];
    if (s.role === "host") {
      const copied = row.copied !== undefined;
      const copy = textButton("c-btn ghost x-copy", "", "copy", () => void api.copyInvitation(id).then(() => {
        if (sessionRow !== row) return;
        window.clearTimeout(row.copied);
        row.copied = window.setTimeout(() => {
          row.copied = undefined;
          if (sessionRow === row) drawSessions();
        }, COPIED_MS);
        drawSessions();
      }, () => undefined));
      copy.title = "Anyone with it can join until the session ends.";
      copy.append(icon(copied ? "check" : "copy"), copied ? "Copied" : "Copy invitation");
      parts.push(copy, textButton("c-btn danger x-end", "End session", "end", () => {
        row.ask = { kind: "end" };
        drawSessions();
      }));
    } else {
      parts.push(textButton("c-btn ghost x-leave", "Leave session", "leave", leave));
    }
    sessionPanel.replaceChildren(...parts);
    who.scrollLeft = row.scrolled ?? 0;
  }
  if (focused !== undefined) sessionPanel.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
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

// Edit mode starts from the pencil beside the panel's line, Home's menu (a right-click on Home or a widget) or an
// empty Home's own button. While it lasts, Done takes the pencil's place (the product owner, 2026-12-16); the
// stylesheet swaps the two.
function setEditing(on: boolean): void {
  editStart = on ? layout.widgets.map((w) => ({ ...w })) : undefined;
  editing = on;
  // The keyboard on the one going moves to the one coming, so it is not dropped when the first hides.
  const handOver = document.activeElement === (on ? editLayoutButton : doneButton);
  root.classList.toggle("is-editing", on);
  if (handOver) (on ? doneButton : editLayoutButton).focus();
  api.editing(on);
  // Edit mode started from a right-click inside a widget leaves the keys with that widget's frame; Home takes them
  // back, so Esc reaches it.
  if (on && document.activeElement instanceof HTMLIFrameElement) {
    document.activeElement.blur();
    window.focus();
  }
  draw();
}

// Esc, or leaving Home mid-edit (a tab, an app opened, Settings), ends edit mode and puts back the layout it began with:
// moves, resizes, adds and removals alike (the product owner, 2026-12-04). The changes were saved as they were made, so
// each is undone with the commands that made it. The edit's own saves finish
// first. Widgets added meanwhile are removed, removed ones added back, and every other widget is put back at its
// place and size, one at a time in the saved order; their old places never overlap, so none pushes another away.
function cancelEdit(): void {
  if (!editing) return;
  const back = editStart ?? [];
  if (arranging) void dropWidget(true);
  if (resizing) void releaseHandle(true);
  setEditing(false);
  saved = saved.then(async () => {
    // Each command answers with the board it saved, which the next step reads.
    let now = layout.widgets;
    const step = async (name: string, input: Record<string, unknown>) => {
      const result = await api.run(name, input);
      if (result.ok) now = (result.value as BoardLayout).widgets;
    };
    for (const w of [...now]) if (!back.some((b) => b.id === w.id)) await step("remove_widget", { id: w.id });
    for (const b of back) {
      const w = now.find((x) => x.id === b.id);
      if (!w) await step("add_widget", { id: b.id, size: b.size, column: b.column, row: b.row });
      else if (w.size !== b.size || w.column !== b.column || w.row !== b.row) {
        await step("move_widget", { id: b.id, size: b.size, column: b.column, row: b.row });
      }
    }
  });
}

// The grid's scale on a wide window (the product owner, 2026-12-16). Nothing changes until the room beside the panel
// is 1240 px, a window of about 1520 with the panel at its default: 300 px past the smallest. From there it grows in
// a straight line, with no steps, to 1.5 at 2000 px of room, so a window being resized grows it smoothly, frame by
// frame. It never grows past what four rows fit in the height. The stylesheet scales the cells, the gaps, the corners
// and the widgets' pages by it; a widget's page keeps its own layout and only draws bigger.
const SCALE_FROM = 1240;
const SCALE_TO = 2000;
const SCALE_MAX = 1.5;
const CELL_AT_ONE = 152;
const GAP_AT_ONE = 12;
const HOME_AT_ONE = 5 * CELL_AT_ONE + 4 * GAP_AT_ONE + 2 * 40;   // the grid and its 40 px sides
// Read from the observer and the handle, never from the page as it is drawn, so working out the scale forces no layout.
let mainWidth = 0;
let mainHeight = 0;
let homePaddingY: number | undefined;
let drawnPanel = PANEL_DEFAULT;
function rescale(): void {
  homePaddingY ??= (() => { const style = getComputedStyle(home); return parseFloat(style.paddingTop) + parseFloat(style.paddingBottom); })();
  const room = mainWidth - drawnPanel;
  const byWidth = 1 + (SCALE_MAX - 1) * (room - SCALE_FROM) / (SCALE_TO - SCALE_FROM);
  const byHeight = (mainHeight - homePaddingY) / (4 * CELL_AT_ONE + 3 * GAP_AT_ONE);
  const scale = Math.min(SCALE_MAX, Math.max(1, Math.min(byWidth, byHeight)));
  // To the thousandth: smooth to the eye, and no restyle for a change too small to see. Set on Home's part of the page
  // only, so the bar and the tabs are not restyled with it.
  const value = String(Math.round(scale * 1000) / 1000);
  if (main.style.getPropertyValue("--lobby-board-scale") !== value) main.style.setProperty("--lobby-board-scale", value);
}

// The panel never takes the room Home's grid needs at 1: in a narrow window it is drawn narrower than the width kept,
// which comes back when the window widens.
let keptPanel = PANEL_DEFAULT;
const panelRoom = () => mainWidth - HOME_AT_ONE;
let panelEdge: ReturnType<typeof panelHandle> | undefined;
function fitPanel(): void {
  if (mainWidth === 0) return;   // not laid out yet: the observer's first call comes
  drawnPanel = setPanelWidth(keptPanel, panelRoom());
  panelEdge?.sync(drawnPanel);
  rescale();
}

// ---- Community (ADR 0056)

// A tab of the board's own, opened last and dragged among the apps' tabs (ADR 0065): the microapps in Lobby's public
// repository, and a page for each. It is this page's, not an app open inside, so main knows nothing of it: it is kept
// in sessionStorage, so the reload that follows an install brings it back where it was. Lit only while nothing is in
// front; an app brought to the front puts it behind, and Home or the app's closing shows Home. The list is read from main when the tab first shows it.
// How its list is looked at (the search, the group, ready only, pictures or a list) is kept with it.
interface CommunityState { open: boolean; shown: boolean; view: string | null; browse: Browse }
const COMMUNITY_KEY = "lobby.community";
let community: CommunityState = readCommunity();
let communityList: CommunityList | undefined;
let communityTab: HTMLElement | undefined;
let communityDrawn: { list: CommunityList | undefined; view: string | null; page: CommunityPage } | undefined;   // what the page shows now
let communityHere: Here | undefined;     // what is ready on this computer (ADR 0098), as main last said
let communityFrom: string | undefined;   // the card an app's page was opened from, for the keyboard to come back to

function readCommunity(): CommunityState {
  try {
    const raw = JSON.parse(sessionStorage.getItem(COMMUNITY_KEY) ?? "null") as Partial<CommunityState> | null;
    if (raw?.open === true) return { open: true, shown: raw.shown === true, view: typeof raw.view === "string" ? raw.view : null, browse: browseOf(raw.browse) };
  } catch { /* nothing kept */ }
  return { open: false, shown: false, view: null, browse: { ...BROWSE } };
}

function browseOf(raw: Partial<Browse> | undefined): Browse {
  return { query: typeof raw?.query === "string" ? raw.query : "", group: isGroupId(raw?.group) ? raw.group : null,
    readyOnly: raw?.readyOnly === true, asList: raw?.asList === true };
}

function saveCommunity(): void {
  try {
    sessionStorage.setItem(COMMUNITY_KEY, JSON.stringify(community));
  } catch { /* kept for this load only */ }
}

function openCommunity(view: string | null = null): void {
  cancelEdit();
  putDocsBehind();
  community = { open: true, shown: true, view, browse: community.browse };
  communityFrom = undefined;
  saveCommunity();
  if (open.front !== null) api.showHome();
  showCommunity();
}

function closeCommunity(): void {
  // Closed, it starts afresh next time, but for how the apps are shown.
  community = { open: false, shown: false, view: null, browse: { ...BROWSE, asList: community.browse.asList } };
  communityDrawn = undefined;
  communityFrom = undefined;
  saveCommunity();
  showCommunity();
  homeTab.focus();
}

function loadCommunity(): void {
  communityList = "loading";
  api.community().then((list) => { communityList = list; }, () => {
    communityList = { ok: false, reason: "Lobby couldn't reach the community apps. Check your connection and try again." };
  }).finally(showCommunity);
}

// Asked for each time the page is shown or changes, so a program installed meanwhile is found; main looks at most every
// few seconds. The page draws only what a new answer changes.
function lookHere(): void {
  api.communityHere().then((here) => {
    if (JSON.stringify(here) === JSON.stringify(communityHere)) return;
    communityHere = here;
    communityDrawn?.page.refresh();
  }, () => undefined);
}

// ---- Apps made from the person's words (ADR 0104)

let makings: Making[] = [];
let makeWith: MakeWith | undefined;
const unseen = new Set<string>();   // finished while the person was looking at something else

function lookMaking(): Promise<void> {
  return api.making().then((now) => {
    makeWith = now.with;
    heardMaking(now.list);
  }, () => undefined);
}

// One that ends where the person can't see it leaves a dot on its tab, which is opened behind if it was closed.
function heardMaking(list: Making[]): void {
  const before = new Map(makings.map((m) => [m.id, m.state]));
  makings = list;
  const lit = community.open && community.shown && open.front === null;
  for (const m of list) if (before.get(m.id) === "working" && (m.state === "ready" || m.state === "failed")) unseen.add(m.id);
  for (const id of [...unseen]) if (!list.some((m) => m.id === id)) unseen.delete(id);
  if (unseen.size > 0 && !community.open) {
    community = { ...community, open: true, shown: false, view: null };
    saveCommunity();
  }
  // Its page has nothing left to show: added or deleted, here or in settings.
  const own = makingOf(community.view);
  if (own !== undefined && !list.some((m) => m.id === own)) {
    community.view = null;
    saveCommunity();
    showCommunity();
    if (lit) communityPage.querySelector<HTMLElement>("h1")?.focus();
    return;
  }
  communityDrawn?.page.refresh();
  showCommunity();
}

// Whether Community, in front, shows that app now: its own page, or the list with nothing searched for or picked.
function onShow(id: string): boolean {
  return makingOf(community.view) === id || (community.view === null && community.browse.query === "" && community.browse.group === null);
}

function markCommunityTab(lit: boolean): void {
  if (lit) for (const id of [...unseen]) if (onShow(id)) unseen.delete(id);
  if (communityTab === undefined) return;
  communityTab.classList.toggle("has-news", unseen.size > 0);
  communityTab.title = unseen.size > 0 ? "Community: an app you asked for is finished" : "Community";
  communityTab.setAttribute("aria-label", communityTab.title);
}

// To an app's page, the page that asks for one, one being made, or the list.
function showView(view: string | null): void {
  const left = community.view;
  if (view !== null && left === null) communityFrom = (document.activeElement as HTMLElement | null)?.dataset.key;
  community.view = view;
  saveCommunity();
  showCommunity();
  communityPage.scrollTop = 0;
  lookHere();
  void lookMaking();
  // The keyboard lands on the page's title, or back on the card it left.
  const back = (by: string, value: string | null | undefined) => (view === null && typeof value === "string"
    ? communityPage.querySelector<HTMLElement>(`.x-comm-results [data-${by}="${CSS.escape(value)}"]`) : null);
  const card = back("key", communityFrom) ?? back("id", left);
  if (view === null) communityFrom = undefined;
  (card ?? communityPage.querySelector<HTMLElement>("h1"))?.focus();
}

// The tab there or not, lit or not (Home lit when nothing is in front and it is not), and the page drawn again only
// when its list or view changed, so a surface push leaves the focus and the scroll where they are.
function showCommunity(): void {
  if (!community.open) {
    communityTab?.remove();
    communityTab = undefined;
  } else if (communityTab === undefined) {
    communityTab = makeCommunityTab();
    tabStrip.append(communityTab);
  }
  const lit = community.open && community.shown && open.front === null;
  const docsLit = showDocs(lit);
  placeOwnTabs();
  const homeLit = open.front === null && !lit && !docsLit;
  homeTab.classList.toggle("on", homeLit);
  homeTab.setAttribute("aria-selected", String(homeLit));
  communityTab?.classList.toggle("on", lit);
  communityTab?.setAttribute("aria-selected", String(lit));
  markCommunityTab(lit);
  // Opened last, the tab lit may be past the strip's end when the tabs scroll.
  if (lit) communityTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  document.body.classList.toggle("is-community", lit);
  if (lit && communityPage.hidden) {
    lookHere();
    void lookMaking();
  }
  communityPage.hidden = !lit;
  if (!lit) return;
  if (communityList === undefined) loadCommunity();
  // The pages that make an app show nothing of the list, so its coming leaves what is typed there alone. One whose app
  // isn't known yet, or any more, is the list.
  const own = makingOf(community.view);
  const view = own !== undefined && !makings.some((m) => m.id === own) ? null : community.view;
  const apart = view === MAKE || makingOf(view) !== undefined;
  if (communityDrawn !== undefined && communityDrawn.view === view && (apart || communityDrawn.list === communityList)) return;
  const page = drawCommunity(communityList ?? "loading", view, {
    browse: community.browse,
    kept: () => {
      saveCommunity();
      // The list may show again an app that finished while something was searched for.
      markCommunityTab(true);
    },
    here: () => communityHere,
    installed: (id) => entries.has(id),
    show: showView,
    open: (id) => {
      if (infos.get(id)?.hasPage) void api.run("open_microapp", { id, where: "inside" });
    },
    install: (id) => api.addFromCommunity(id),
    update: (id) => notice.apps.find((a) => a.id === id)?.to,
    openUpdate: (id) => api.openUpdate(id),
    making: {
      list: () => makings,
      with: () => makeWith,
      // The list is asked for before the new one's page is shown: a push may come after the answer.
      make: async (words) => {
        const answer = await api.makeApp(words);
        if (answer.ok) await lookMaking();
        return answer;
      },
      change: (id, words) => api.changeMaking(id, words),
      fix: (id) => api.fixMaking(id),
      retry: (id) => api.retryMaking(id),
      stop: (id) => void api.stopMaking(id).catch(() => undefined),
      remove: (id) => void api.deleteMaking(id).catch(() => undefined),
      tryIt: (id) => void api.tryMaking(id).catch(() => undefined),
      add: (id) => api.addMaking(id),
      chooseAgent: () => api.makingAgent(),
      copyRequest: (words) => api.copyRequest(words),
      show: showView,
    },
    retry: () => {
      loadCommunity();
      communityPage.querySelector<HTMLElement>("h1")?.focus();
    },
  });
  communityDrawn = { list: communityList, view, page };
  communityPage.replaceChildren(...page.nodes);
}

// ---- Docs (ADR 0061)

// A second tab of the board's own: Lobby's README and the microapp guide under it. Kept and lit as the Community tab
// is, and never lit with it: bringing either to the front puts the other behind. Its text is read from main when the
// tab first shows it, and drawn once.
interface DocsState { open: boolean; shown: boolean }
const DOCS_KEY = "lobby.docs";
let docs: DocsState = readDocs();
let docsText: DocsText | undefined;
let docsTab: HTMLElement | undefined;
let docsDrawn: DocsText | undefined;   // what the page shows now
let docsLand = false;                  // the keyboard is to land on the page's title once it is in front

function readDocs(): DocsState {
  try {
    const raw = JSON.parse(sessionStorage.getItem(DOCS_KEY) ?? "null") as Partial<DocsState> | null;
    if (raw?.open === true) return { open: true, shown: raw.shown === true };
  } catch { /* nothing kept */ }
  return { open: false, shown: false };
}

function saveDocs(): void {
  try {
    sessionStorage.setItem(DOCS_KEY, JSON.stringify(docs));
  } catch { /* kept for this load only */ }
}

// Docs open but not in front: Home, Community or an app is about to be.
function putDocsBehind(): void {
  if (!docs.shown) return;
  docs.shown = false;
  saveDocs();
}

// Main says which app is in front, on every change to the tabs. An app newly in front puts Docs behind it. One that
// was in front already does not: with an app in front, a click on the Docs tab asks main for Home, and a word from
// main that left before it heard that (another app opened behind, say) still names the app. Taking that for the
// person choosing the app would undo the click.
let frontHeard: string | null = null;
function docsHearsFront(front: string | null): void {
  if (front !== null && front !== frontHeard) putDocsBehind();
  frontHeard = front;
}

function openDocs(): void {
  cancelEdit();
  const wasShown = docs.shown && open.front === null;
  if (community.shown) {
    community.shown = false;
    saveCommunity();
  }
  docs = { open: true, shown: true };
  saveDocs();
  docsLand = !wasShown;
  // A read that failed is tried again each time the tab is opened.
  if (docsText !== undefined && docsText !== "loading" && !docsText.ok) docsText = undefined;
  if (open.front !== null) api.showHome();
  showCommunity();
}

function closeDocs(): void {
  docs = { open: false, shown: false };
  saveDocs();
  docsDrawn = undefined; // opened again, the page is drawn anew, from its top
  showCommunity();
  homeTab.focus();
}

function loadDocs(): void {
  docsText = "loading";
  api.docs().then((text) => { docsText = text; }, () => { docsText = { ok: false }; }).finally(showCommunity);
}

// The Docs tab there or not, lit or not, and its page drawn when its text changed. Called from showCommunity, which
// every change to what is in front goes through, with whether Community is lit; says whether Docs is.
function showDocs(communityLit: boolean): boolean {
  if (!docs.open) {
    docsTab?.remove();
    docsTab = undefined;
  } else if (docsTab === undefined) {
    docsTab = makeDocsTab();
    tabStrip.append(docsTab);
  }
  const lit = docs.open && docs.shown && open.front === null && !communityLit;
  docsTab?.classList.toggle("on", lit);
  docsTab?.setAttribute("aria-selected", String(lit));
  if (lit) docsTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  document.body.classList.toggle("is-docs", lit);
  docsPage.hidden = !lit;
  if (!lit) return false;
  if (docsText === undefined) loadDocs();
  if (docsDrawn !== docsText) {
    docsDrawn = docsText;
    docsPage.replaceChildren(...docsNodes(docsText ?? "loading", {
      copy: () => api.copyDocs(),
      retry: () => {
        docsLand = true;
        loadDocs();
      },
    }));
    docsPage.scrollTop = 0;
    markDocsRail(docsPage);
  }
  // The title takes the keyboard when the tab comes to the front, and again when its text has been read and drawn.
  // The page stays where it was scrolled to.
  if (docsLand) docsPage.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  if (docsText !== "loading") docsLand = false;
  return true;
}

function makeDocsTab(): HTMLElement {
  const tab = tabTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
  tab.classList.replace("x-apptab", "x-docstab");
  tab.dataset.id = DOCS_TAB;
  tab.addEventListener("pointerdown", dragInStrip);
  tab.title = "Docs";
  tab.querySelector(".t")!.textContent = "Docs";
  const close = tab.querySelector<HTMLElement>(".x")!;
  close.setAttribute("aria-label", "Close Docs");
  const closeIt = (event: Event) => {
    event.stopPropagation();
    closeDocs();
  };
  tab.addEventListener("click", openDocs);
  onActivate(tab, openDocs);
  close.addEventListener("click", closeIt);
  onActivate(close, closeIt);
  return tab;
}

// ---- Community and Docs among the apps' tabs (the product owner, 2026-12-15)

// Community and Docs are dragged among the apps' tabs as an app's tab is, and opened at the end of the strip as an app
// is. Main keeps the apps' order and knows nothing of these two, so the board keeps where they are: the strip's order,
// in the page's session storage, as the tab ids from Home on. Each is put back after the app tab it last followed, so
// an app closed or opened elsewhere leaves it where it was. Main hears each one's place, how many tabs are before it
// after Home (a split's two count as two), so settings' bar shows them in the same order.
const COMMUNITY_TAB = ":community";   // not a microapp id, so never one of main's tabs
const DOCS_TAB = ":docs";
const STRIP_KEY = "lobby.tab-order";
let stripOrder: string[] = readStripOrder();
let appsKnown = false;   // the page knows which apps are open: Lobby said so, or the first read found none open
const placeTold = new Map<string, number | null>();

function readStripOrder(): string[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(STRIP_KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) return raw.filter((id): id is string => typeof id === "string");
  } catch { /* nothing kept */ }
  return [];
}

// What the strip holds after Home, in order: each entry (a split is one) and the ids it holds.
function stripEntries(): { node: HTMLElement; ids: string[] }[] {
  return [...tabStrip.querySelectorAll<HTMLElement>(":scope > .x-apptab, :scope > .x-pair, :scope > .x-commtab, :scope > .x-docstab")]
    .map((node) => ({ node, ids: node.classList.contains("x-pair") ? [...node.querySelectorAll<HTMLElement>(":scope > .x-apptab")].map((t) => t.dataset.id ?? "") : [node.dataset.id ?? ""] }));
}

// Puts Community and Docs where the kept order says, a newly opened one at the end; then keeps the order as drawn and
// tells main the places that changed. Nothing is placed until the page knows which apps are open and has built the
// two tabs that are open: before, they are not all drawn and the kept order would lose them.
function placeOwnTabs(): void {
  if (!appsKnown || (community.open && communityTab === undefined) || (docs.open && docsTab === undefined)) return;
  const own = new Map<string, HTMLElement>();
  if (communityTab !== undefined) own.set(COMMUNITY_TAB, communityTab);
  if (docsTab !== undefined) own.set(DOCS_TAB, docsTab);
  const entryOf = new Map<string, HTMLElement>();
  for (const entry of stripEntries()) for (const id of entry.ids) if (!own.has(id)) entryOf.set(id, entry.node);
  // Moving a node takes the keyboard off it, so a moved tab that had it gets it back.
  const put = (tab: HTMLElement, after: HTMLElement) => {
    if (after.nextElementSibling === tab) return;
    const had = tab.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    after.after(tab);
    had?.focus({ preventScroll: true });
  };
  const last = new Map<HTMLElement, HTMLElement>();   // the own tab last put after each anchor, so two keep their order
  for (const id of stripOrder.filter((k) => own.has(k))) {
    const k = stripOrder.indexOf(id);
    const before = stripOrder.slice(0, k).reverse().find((x) => entryOf.has(x));
    const anchor = before === undefined ? homeTab : entryOf.get(before)!;
    put(own.get(id)!, last.get(anchor) ?? anchor);
    last.set(anchor, own.get(id)!);
  }
  for (const [id, tab] of own) if (!stripOrder.includes(id) && tabStrip.lastElementChild !== tab) put(tab, tabStrip.lastElementChild as HTMLElement);
  keepStripOrder();
}

function keepStripOrder(): void {
  stripOrder = stripEntries().flatMap((e) => e.ids);
  try {
    sessionStorage.setItem(STRIP_KEY, JSON.stringify(stripOrder));
  } catch { /* kept for this load only */ }
  for (const id of [COMMUNITY_TAB, DOCS_TAB]) {
    const at = stripOrder.indexOf(id);
    const place = at < 0 ? null : at;
    if (placeTold.has(id) && placeTold.get(id) === place) continue;
    placeTold.set(id, place);
    if (id === COMMUNITY_TAB) api.communityTab(place);
    else api.docsTab(place);
  }
}

// A tab let go in another place. The strip is put in its new order here, so nothing jumps; an app's tab that changed
// places among the apps' tabs is moved in main too, which draws the same order back.
function moveInStrip(id: string, to: number): void {
  const entries = stripEntries();
  const from = entries.findIndex((e) => e.ids.includes(id));
  if (from < 0) {
    // Closed while it was dragged: the tabs it pushed aside go back to their places.
    for (const e of entries) Object.assign(e.node.style, { transition: "none", transform: "" });
    settleDraggedTab(tabStrip);
    return;
  }
  const appPlace = (list: typeof entries, node: HTMLElement) => list.filter((e) => !isOwnTab(e.node)).indexOf(list.find((e) => e.node === node)!);
  const moved = entries[from]!;
  const was = appPlace(entries, moved.node);
  const next = [...entries];
  next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, moved);
  // The others slid aside while it was dragged: in their new places they stand still, with no slide back.
  for (const e of next) if (e !== moved) Object.assign(e.node.style, { transition: "none", transform: "" });
  const focused = document.activeElement instanceof HTMLElement && tabStrip.contains(document.activeElement) ? document.activeElement : null;
  homeTab.after(...next.map((e) => e.node));
  focused?.focus({ preventScroll: true });
  keepStripOrder();
  settleDraggedTab(tabStrip);
  if (!isOwnTab(moved.node) && appPlace(next, moved.node) !== was) api.moveTab(id, appPlace(next, moved.node));
}

const isOwnTab = (node: HTMLElement) => node.classList.contains("x-commtab") || node.classList.contains("x-docstab");

function dragInStrip(event: PointerEvent): void {
  dragTab(event, {
    move: moveInStrip,
    hover: (id, x, y) => void api.splitHover(id, x, y),
    drop: (id) => api.splitDrop(id),
  });
}

// Copied from an app's tab, so it looks, closes and is dragged as one, but kept apart from them: the joins, the split
// and the session marks never see it.
function makeCommunityTab(): HTMLElement {
  const tab = tabTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
  tab.classList.replace("x-apptab", "x-commtab");
  tab.dataset.id = COMMUNITY_TAB;
  tab.addEventListener("pointerdown", dragInStrip);
  tab.title = "Community";
  tab.querySelector(".t")!.textContent = "Community";
  tab.prepend(icon("globe"));
  const close = tab.querySelector<HTMLElement>(".x")!;
  close.setAttribute("aria-label", "Close Community");
  const toFront = () => {
    if (community.shown && open.front === null) return;
    openCommunity(community.view);
  };
  const closeIt = (event: Event) => {
    event.stopPropagation();
    closeCommunity();
  };
  tab.addEventListener("click", toFront);
  onActivate(tab, toFront);
  close.addEventListener("click", closeIt);
  onActivate(close, closeIt);
  return tab;
}

// Add: the ways a microapp comes to this Mac (the product owner, 2026-12-04). Adding one is the settings view's to do
// (the board can install nothing), so the first three open Settings on Microapps with that way's dialog open. Community
// apps opens the Community tab (ADR 0056), whose Install hands over to Settings' review; it opens no dialog, so unlike
// those its label has no ellipsis. No icons; a line keeps Community apps apart from those that add your own.
function addMenu(): HTMLElement {
  const menu = el("div", "c-menu x-addmenu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Add apps");
  const toSettings = (section: "add-folder" | "add-git" | "add-artifact") => () => {
    cancelEdit();
    api.openSettings(section);
  };
  const item = (label: string, onChoose: () => void) => {
    const node = el("div", "mi");
    node.append(label);
    return chooser(node, "menuitem", onChoose);
  };
  // How to build (the Docs tab, ADR 0061) first, with its help mark; then the ways to add your own; then Community,
  // set apart with a blue globe, as its tab has (the product owner, 2026-12-16).
  const how = item(DOCS_LINK, openDocs);
  how.append(icon("circle-help"));
  const community = item("Community apps", () => openCommunity());
  community.classList.add("is-community");
  community.append(icon("globe"));
  menu.append(how, el("hr"), item("From a folder…", toSettings("add-folder")), item("From a Git URL…", toSettings("add-git")),
    item("From a Claude artifact…", toSettings("add-artifact")),
    el("hr"), community);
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
    root.style.setProperty("--lobby-board-bar-end", `${bar.end ?? 0}px`);
    fullScreen(bar.fullScreen);
    keptPanel = bar.panelWidth;
    fitPanel();
  } finally {
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add("is-ready")));
  }
}

// ---- Updates (ADR 0074)

// What has an update, as main last said. The bar shows a button for it beside the gear: a newer Lobby first, else the
// microapps Community has a newer version of. Its words come from Lobby and the microapps' names, set as text.
let notice: UpdateNotice = { apps: [] };

function showNotice(next: UpdateNotice): void {
  const appsBefore = JSON.stringify(notice.apps);
  notice = { ...(next.lobby === undefined ? {} : { lobby: next.lobby }), apps: Array.isArray(next.apps) ? next.apps : [] };
  const words = noticeWords(notice);
  updateButton.hidden = words === undefined;
  updateButton.querySelector(".t")!.textContent = words?.label ?? "";
  updateButton.title = words?.detail ?? "";
  updateButton.setAttribute("aria-label", words?.detail ?? "");
  updateButton.classList.toggle("is-lobby", notice.lobby !== undefined);
  // The Community tab marks the apps too.
  if (JSON.stringify(notice.apps) !== appsBefore) communityDrawn?.page.refresh();
}

// Lobby's own first; one microapp opens its own page, several the Microapps list.
function openNotice(): void {
  if (notice.lobby !== undefined) return api.openUpdate("lobby");
  api.openUpdate(notice.apps.length === 1 ? notice.apps[0]!.id : "microapps");
}

async function start(): Promise<void> {
  updateButton.addEventListener("click", openNotice);
  api.onUpdates(showNotice);
  void api.updates().then(showNotice, () => undefined);
  // The pointer or the keyboard on the gear makes settings ahead, hidden, so the click shows it at once.
  const gear = gearButton;
  gear.addEventListener("click", () => api.openSettings());
  gear.addEventListener("pointerenter", () => api.prepareSettings(true));
  gear.addEventListener("focus", () => api.prepareSettings(true));
  gear.addEventListener("pointerleave", () => api.prepareSettings(false));
  gear.addEventListener("blur", () => api.prepareSettings(false));
  doneButton.addEventListener("click", () => setEditing(false));
  api.onEditLayout(() => { if (!editing) setEditing(true); });
  // A right-click on Home asks Lobby for Home's menu; one inside a widget reaches Lobby without the board. In edit mode
  // its one item has nothing to do, so there is no menu.
  home.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (!editing) api.homeMenu();
  });
  addButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (addButton.parentElement!.querySelector(":scope > .c-menu")) return closeMenu();
    showMenu(addButton.parentElement!, addMenu());
  });
  // A shortcut to Microapps in settings, where the installed apps are managed.
  microappsButton.addEventListener("click", () => {
    cancelEdit();
    api.openSettings("microapps");
  });
  editLayoutButton.addEventListener("click", () => setEditing(true));
  // The panel's line: dragged, it changes settings' sidebar too; dragged there, this page follows.
  panelEdge = panelHandle(apps, "right", {
    save: (width) => {
      // At the window's limit a wider kept width is only drawn narrower: widening into the limit keeps it, so it comes
      // back when the window widens. Narrowing below the limit saves as ever.
      if (width >= panelRoom() && keptPanel > width) return;
      keptPanel = width;
      api.setPanelWidth(width);
    },
    onChange: (width) => {
      drawnPanel = width;
      rescale();
    },
    max: panelRoom,
  });
  main.append(panelEdge.edge);
  api.onPanelWidth((width) => {
    keptPanel = width;
    fitPanel();
  });
  new ResizeObserver(([entry]) => {
    mainWidth = entry!.contentRect.width;
    mainHeight = entry!.contentRect.height;
    fitPanel();
  }).observe(main);
  // A mouse wheel scrolls the tabs sideways once they no longer fit.
  tabStrip.addEventListener("wheel", (event) => {
    if (tabStrip.scrollWidth <= tabStrip.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    tabStrip.scrollLeft += event.deltaY;
    event.preventDefault();
  }, { passive: false });
  search.addEventListener("input", drawApps);
  // Lobby ignores it when Home is already in front, so the tab never has to be sure which is.
  const goHome = () => {
    if (docs.shown) {
      putDocsBehind();
      showCommunity();
    }
    if (community.shown) {
      community.shown = false;
      saveCommunity();
      showCommunity();
    }
    api.showHome();
  };
  homeTab.addEventListener("click", goHome);
  onActivate(homeTab, goHome);
  api.onSurface(showOpenApps);
  // Settings opens the same tab (ADR 0057): Community apps in its ways to add on the list, a Community app's review on
  // that app's page, and the tab in its bar where it was.
  api.onOpenCommunity((view) => openCommunity(view !== undefined ? view : community.open ? community.view : null));
  api.onMaking(heardMaking);
  void lookMaking();
  // The Docs tab in settings' bar, or its close button there.
  api.onOpenDocs((open) => (open ? openDocs() : closeDocs()));
  docsPage.addEventListener("scroll", () => markDocsRail(docsPage), { passive: true });
  // Home in settings' bar shows Home, whatever was in front before settings opened.
  api.onGoHome(goHome);
  document.addEventListener("click", closeMenu);
  document.addEventListener("keydown", (event) => {
    // "/" goes to Community's search, unless it is being typed somewhere.
    if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey && !communityPage.hidden
      && !(event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable]"))) {
      const search = communityPage.querySelector<HTMLInputElement>(".x-comm-search > input");
      if (search !== null) {
        event.preventDefault();
        search.focus();
        communityPage.scrollTop = 0;
      }
      return;
    }
    // Esc in the search box clears the search, and nothing else.
    if (event.key !== "Escape" || event.target instanceof HTMLInputElement) return;
    // An open session row closes, and the keyboard goes back to its control.
    if (sessionRow) {
      closeSessionRow();
      sessionControl.focus();
      return;
    }
    // Esc closes an open menu first; otherwise, while editing, it cancels the whole edit, a drag in hand included
    // (the product owner, 2026-12-04). Done is the only way to keep it.
    if (openMenu && !arranging?.lifted && !resizing) closeMenu();
    else if (editing) cancelEdit();
  });
  new ResizeObserver(() => layOut()).observe(home);
  // Back from another program, such as the one Community said to install.
  window.addEventListener("focus", () => {
    if (communityPage.hidden) return;
    lookHere();
    void lookMaking();
  });
  // Lobby losing focus mid-drag (another app, a dialog) puts everything back.
  window.addEventListener("blur", () => {
    if (arranging) void dropWidget(true);
    if (resizing) void releaseHandle(true);
  });
  api.onBoard(async (next) => {
    if (saving) {
      arrived = next;
      return;
    }
    // A change from elsewhere (the agent, another command) mid-drag: the drag is put back, then the change drawn.
    if (arranging) await dropWidget(true);
    if (resizing) await releaseHandle(true);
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
    if (tabs.length > 0) showOpenApps({ tabs, front: null, outside: [] });
  }
  if (!appsKnown) {
    appsKnown = true;
    placeOwnTabs();
  }
  draw();
  drawApps();
  showCommunity();
  document.addEventListener("visibilitychange", () => watchSessions());
  sessionControl.addEventListener("click", () => (sessionRow ? closeSessionRow() : openSessionRow()));
  // A mouse wheel scrolls the people in the session row sideways once they no longer fit, as it does the tabs.
  sessionPanel.addEventListener("wheel", (event) => {
    const people = (event.target as Element).closest<HTMLElement>(".x-sesspeople");
    if (!people || people.scrollWidth <= people.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    people.scrollLeft += event.deltaY;
    event.preventDefault();
  }, { passive: false });
}

void start();
