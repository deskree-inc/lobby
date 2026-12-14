// The Community tab's page (ADR 0055), from docs/mockups/community-apps.html: the list of microapps in Lobby's public
// repository, under a banner for the one it features, and a page for each. Every word and number here came from that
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
  if (list === "loading") return [...head(), el("p", "x-comm-wait", "Reading the list…")];
  if (!list.ok) return [...head(), el("p", "x-comm-error", list.reason), button("Try again", "c-btn", act.retry)];
  const entry = view === null ? undefined : list.entries.find((e) => e.id === view);
  return entry === undefined ? listPage(list, act) : appPage(entry, list.url, act);
}

function head(): Node[] {
  return [title("Community"), el("p", "s-lead", "Apps you can add to Lobby.")];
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
  if (act.installed(entry.id)) acts.append(el("span", "s-badge", "Installed"));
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
  name.append(title(entry.name), el("p", "s-lead", `Version ${entry.version}${installed ? " · Installed" : ""}`));
  top.append(logo(entry.name, entry), name,
    installed ? button("Open", "c-btn", () => act.open(entry.id)) : button("Install", "c-btn primary", () => act.install(entry.id)));

  const out: Node[] = [crumbs, top];
  const paragraphs = entry.about.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p !== "");
  if (paragraphs.length === 0 && entry.description !== "") paragraphs.push(entry.description);
  if (paragraphs.length > 0) {
    const about = el("div", "x-comm-about");
    for (const p of paragraphs) about.append(el("p", "", p));
    out.push(about);
  }

  const asks = el("div", "x-setlist");
  if (entry.asks.length === 0) {
    asks.append(row("Needs no permissions"));
  } else {
    for (const ask of entry.asks) asks.append(row(ask.label, ask.text));
  }
  out.push(group("What it asks for", asks));

  const details = el("div", "x-setlist");
  details.append(row("Size", undefined, sizeWords(entry.size)), row("Source", `${url.replace(/^https:\/\//, "")} · ${entry.path}`));
  out.push(group("Details", details));
  return out;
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
