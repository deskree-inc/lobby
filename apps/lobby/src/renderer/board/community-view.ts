// The Community tab's page (ADR 0056), from docs/mockups/community-apps.html: the list of microapps in Lobby's public
// repository, under a banner for the one it features, and a page for each, from docs/mockups/community-app-page.html. Every word and number here came from that
// repository, so all of it is set as text; images come from main's copy, already checked, at /_community/. The page
// adds nothing itself: Install asks Settings to open that microapp's review.
import type { Catalog, CatalogEntry } from "../../main/microapps/catalog";
import { iconSvg } from "../../shared/icons";
import { sizeWords } from "../../shared/size";

export type CommunityList = Catalog | "loading";
export interface CommunityActions {
  installed(id: string): boolean;
  show(view: string | null): void;    // an app's page by id, or the list
  open(id: string): void;             // an installed one, in its tab
  install(id: string): void;          // Settings, on its review
  update(id: string): string | undefined;   // the newer version on this list of an installed one (ADR 0074)
  openUpdate(id: string): void;       // Settings, on its page, where Check for update reviews it
  retry(): void;
}


function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Constant markup only: none of it came from the repository.
function svg(markup: string): Element {
  const template = document.createElement("template");
  template.innerHTML = markup;
  return template.content.firstElementChild!;
}

function button(label: string, className: string, act: () => void): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", act);
  return b;
}

// What the page shows: the list, or one app's page when `view` names one on it.
export function communityNodes(list: CommunityList, view: string | null, act: CommunityActions): Node[] {
  if (list === "loading") return view === null ? listSkeleton() : appSkeleton();
  if (!list.ok) return [...head(), el("p", "x-comm-error", list.reason), button("Try again", "c-btn", act.retry)];
  const entry = view === null ? undefined : list.entries.find((e) => e.id === view);
  return entry === undefined ? listPage(list, act) : appPage(entry, list.url, act);
}

function head(): Node[] {
  return [title("Community"), el("p", "s-lead", "Apps you can add to Lobby.")];
}

// While the list is read: the page it will be, in grey blocks, so nothing jumps when it comes. One status says so to a
// screen reader; the blocks are hidden from it.
function skel(className: string): HTMLElement {
  const b = el("span", `c-skel ${className}`);
  b.setAttribute("aria-hidden", "true");
  return b;
}

function loadingNote(): HTMLElement {
  const note = el("p", "x-comm-hidden", "Reading the list…");
  note.setAttribute("role", "status");
  return note;
}

function listSkeleton(): Node[] {
  const rows = el("div", "x-setlist x-comm-skel");
  rows.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 3; i++) {
    const r = el("div", "x-set x-comm-row");
    const text = el("div", "grow");
    text.append(skel("x-comm-skel-l"), skel("x-comm-skel-d"));
    r.append(skel("x-comm-skel-logo"), text);
    rows.append(r);
  }
  const group = el("section", "s-group");
  group.append(rows);
  return [...head(), loadingNote(), skel("x-comm-hero is-skel"), skel("x-comm-skel-title"), group];
}

function appSkeleton(): Node[] {
  const top = el("div", "x-comm-head");
  const name = el("div", "grow");
  name.append(skel("x-comm-skel-name"), skel("x-comm-skel-lead"));
  top.append(skel("x-comm-skel-logo is-big"), name);
  const track = el("div", "x-comm-track");
  track.setAttribute("aria-hidden", "true");
  track.append(skel("x-comm-shot"));
  const about = el("div", "x-comm-about");
  for (const w of ["is-full", "is-full", "is-short"]) about.append(skel(`x-comm-skel-line ${w}`));
  const cols = el("div", "x-comm-cols");
  cols.append(about, skel("x-comm-skel-side"));
  const shots = el("div", "x-comm-shots");
  shots.append(track);
  return [skel("x-comm-skel-crumbs"), top, loadingNote(), shots, cols];
}

// A page's title, where the keyboard lands when the page changes.
function title(text: string): HTMLElement {
  const h = el("h1", "", text);
  h.tabIndex = -1;
  return h;
}

function listPage(list: Extract<Catalog, { ok: true }>, act: CommunityActions): Node[] {
  const out = head();
  const featured = list.entries.find((e) => e.featured);
  if (featured !== undefined) out.push(hero(featured, act));
  if (list.entries.length === 0 && list.soon.length === 0) {
    out.push(el("p", "x-comm-wait", "No community apps yet."));
    return out;
  }
  out.push(el("h2", "x-comm-title", "Available apps"));
  const rows = el("div", "x-setlist");
  for (const entry of list.entries) rows.append(appRow(entry, act));
  for (const soon of list.soon) {
    const r = el("div", "x-set x-comm-row");
    const text = el("div", "grow");
    text.append(el("div", "l", soon.name));
    if (soon.description !== "") text.append(el("div", "d", soon.description));
    const acts = el("div", "acts");
    acts.append(el("span", "s-badge", "Coming soon"));
    r.append(logo(soon.name), text, acts);
    rows.append(r);
  }
  const group = el("section", "s-group");
  group.append(rows);
  out.push(group);
  return out;
}

// The featured app: its banner behind its name, its description and View.
function hero(entry: CatalogEntry, act: CommunityActions): HTMLElement {
  const box = el("div", "x-comm-hero");
  if (entry.banner) box.style.backgroundImage = `url("/_community/${entry.id}/banner")`;
  const text = el("div", "text");
  text.append(el("div", "kicker", "Featured"), el("h2", "", entry.name));
  if (entry.description !== "") text.append(el("p", "", entry.description));
  const view = button("View", "c-btn primary", () => act.show(entry.id));
  view.setAttribute("aria-label", `View ${entry.name}`);
  text.append(view);
  box.append(text);
  return box;
}

function appRow(entry: CatalogEntry, act: CommunityActions): HTMLElement {
  const r = el("div", "x-set is-link x-comm-row");
  r.dataset.id = entry.id;
  r.tabIndex = 0;
  r.setAttribute("role", "button");
  const text = el("div", "grow");
  text.append(el("div", "l", entry.name));
  if (entry.description !== "") text.append(el("div", "d", entry.description));
  const acts = el("div", "acts");
  const newer = act.update(entry.id);
  if (newer !== undefined) acts.append(el("span", "s-badge is-update", `Update ${newer}`));
  else if (act.installed(entry.id)) acts.append(el("span", "s-badge", "Installed"));
  acts.append(svg(iconSvg("chevron-right", "ic chev")));
  r.append(logo(entry.name, entry), text, acts);
  const go = () => act.show(entry.id);
  r.addEventListener("click", go);
  r.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    go();
  });
  return r;
}

function appPage(entry: CatalogEntry, url: string, act: CommunityActions): Node[] {
  const crumbs = el("nav", "c-crumbs");
  crumbs.setAttribute("aria-label", "Breadcrumb");
  const sep = el("span", "sep");
  sep.append(svg(iconSvg("chevron-right")));
  const cur = el("span", "cur", entry.name);
  cur.setAttribute("aria-current", "page");
  crumbs.append(button("Community", "", () => act.show(null)), sep, cur);

  const installed = act.installed(entry.id);
  const top = el("div", "x-comm-head");
  const name = el("div", "grow");
  const newer = installed ? act.update(entry.id) : undefined;
  name.append(title(entry.name), el("p", "s-lead", `Version ${entry.version}${newer !== undefined ? " · An update for yours" : installed ? " · Installed" : ""}`));
  top.append(logo(entry.name, entry), name,
    newer !== undefined ? button("Update", "c-btn primary", () => act.openUpdate(entry.id))
      : installed ? button("Open", "c-btn", () => act.open(entry.id)) : button("Install", "c-btn primary", () => act.install(entry.id)));

  // The app's screens, then two columns: what it does, and beside it what it asks for and its details.
  const out: Node[] = [crumbs, top, ...screens(entry)];
  const cols = el("div", "x-comm-cols");
  const about = el("div", "x-comm-about");
  const paragraphs = entry.about.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p !== "");
  if (paragraphs.length === 0 && entry.description !== "") paragraphs.push(entry.description);
  for (const p of paragraphs) about.append(el("p", "", p));
  const side = el("aside", "x-comm-side");
  cols.append(about, side);
  out.push(cols);

  const asks = el("div", "x-setlist");
  if (entry.asks.length === 0) {
    asks.append(row("Needs no permissions"));
  } else {
    for (const ask of entry.asks) asks.append(row(ask.label, ask.text));
  }
  side.append(group("What it asks for", asks));

  const details = el("div", "x-setlist");
  details.append(row("Size", undefined, sizeWords(entry.size)), row("Source", `${url.replace(/^https:\/\//, "")} · ${entry.path}`));
  side.append(group("Details", details));
  return out;
}

// The screens (the product owner, 2026-12-16): one at a time, as wide as the page's column, with an arrow on each side
// just outside the column and a dot a screen under it, the one in view drawn long. The arrows go round from the last
// to the first. Left alone, it moves on every 5 seconds; never while the pointer or the keyboard is on it or its dots,
// for 5 seconds after it was moved by hand, while it or the window is hidden, or with reduced motion asked for. One
// screen has neither arrows nor dots.
const AUTO_MS = 5000;
function screens(entry: CatalogEntry): Node[] {
  const count = entry.screens;
  if (count === 0) return [];
  const box = el("section", "x-comm-shots");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", `Screens of ${entry.name}`);
  box.setAttribute("aria-roledescription", "carousel");
  const track = el("div", "x-comm-track");
  const shots: HTMLElement[] = [];
  for (let i = 0; i < count; i++) {
    const shot = el("figure", "x-comm-shot");
    shot.setAttribute("aria-roledescription", "slide");
    const img = el("img");
    img.alt = `${entry.name}, screen ${i + 1} of ${count}`;
    img.draggable = false;
    img.src = `/_community/${entry.id}/screen-${i}`;
    shot.append(img);
    shots.push(shot);
  }
  track.append(...shots);
  box.append(track);
  if (count === 1) return [box];

  const step = () => shots[1]!.offsetLeft - shots[0]!.offsetLeft || 1;   // 1 while not laid out, never a division by 0
  const now = () => Math.min(count - 1, Math.max(0, Math.round(track.scrollLeft / step())));
  let touched = 0;                                                         // when it was last moved by hand
  const go = (i: number, byHand = true) => {
    if (byHand) touched = Date.now();
    track.scrollTo({ left: (((i % count) + count) % count) * step() });
  };
  const arrow = (dir: "left" | "right", label: string, by: number) => {
    const b = button("", `x-comm-nav is-${dir}`, () => go(now() + by));
    b.setAttribute("aria-label", label);
    b.append(svg(iconSvg(`chevron-${dir}`, "ic")));
    return b;
  };
  box.append(arrow("left", "Previous screen", -1), arrow("right", "Next screen", 1));
  const dots = el("div", "x-comm-dots");
  for (let i = 0; i < count; i++) {
    const d = button("", "", () => go(i));
    d.setAttribute("aria-label", `Screen ${i + 1} of ${count}`);
    dots.append(d);
  }
  const mark = () => {
    const i = now();
    [...dots.children].forEach((d, j) => {
      d.classList.toggle("on", j === i);
      d.setAttribute("aria-current", String(j === i));
    });
  };
  let frame = 0;
  track.addEventListener("scroll", () => {
    if (frame === 0) frame = requestAnimationFrame(() => { frame = 0; mark(); });
  }, { passive: true });
  for (const type of ["wheel", "pointerdown", "keydown"]) track.addEventListener(type, () => { touched = Date.now(); }, { passive: true });
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const timer = setInterval(() => {
    if (!box.isConnected) return clearInterval(timer);
    const held = [box, dots].some((part) => part.matches(":hover") || part.contains(document.activeElement));
    if (reduced.matches || document.hidden || !box.checkVisibility() || held) return;
    if (Date.now() - touched < AUTO_MS) return;
    go(now() + 1, false);
  }, AUTO_MS);
  // The first screen is in view: marked now, as it is drawn, and again once it is laid out.
  dots.firstElementChild!.classList.add("on");
  requestAnimationFrame(mark);
  return [box, dots];
}

function group(title: string, list: HTMLElement): HTMLElement {
  const g = el("section", "s-group");
  g.append(el("div", "c-sh normal", title), list);
  return g;
}

function row(label: string, detail?: string, end?: string): HTMLElement {
  const r = el("div", "x-set");
  const text = el("div", "grow");
  text.append(el("div", "l", label));
  if (detail !== undefined) text.append(el("div", "d", detail));
  r.append(text);
  if (end !== undefined) {
    const acts = el("div", "acts");
    acts.append(el("span", "d", end));
    r.append(acts);
  }
  return r;
}

// The app's own icon when it has one, else the first letters of its first two words.
function logo(name: string, entry?: CatalogEntry): HTMLElement {
  const box = el("span", "s-logo");
  if (entry?.icon) {
    const img = el("img");
    img.alt = "";
    img.src = `/_community/${entry.id}/icon`;
    box.append(img);
  } else {
    box.textContent = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join("");
  }
  return box;
}
