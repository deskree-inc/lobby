// The Community tab's page (ADRs 0056 and 0098): what a person can do with the microapps in Lobby's public repository,
// as pictures under what they are for, with a search, and a page for each. Every word and number about an app came from
// that repository, so all of it is set as text; images come from main's copy, already checked, at /_community/. The
// page adds nothing itself: Review and add asks Settings to open that microapp's review.
import type { Catalog, CatalogEntry } from "../../main/microapps/catalog";
import { GROUPS, MAX_REQUEST, groupsOf, notesOf, reachOf, readiness, requestFor, searchApps, summaryOf, type Check, type GroupId, type Here,
  type ReachPlace } from "../../shared/community-page";
import { iconSvg, type IconName } from "../../shared/icons";
import { sizeWords } from "../../shared/size";

export type CommunityList = Catalog | "loading";
type Listed = Extract<Catalog, { ok: true }>;

// How the list is looked at now. The board keeps it, so it is the same after an app's page and after a reload.
export interface Browse { query: string; group: GroupId | null; readyOnly: boolean; asList: boolean }
export const BROWSE: Readonly<Browse> = { query: "", group: null, readyOnly: false, asList: false };

export interface CommunityActions {
  browse: Browse;                     // changed here, then kept() says so
  kept(): void;
  here(): Here | undefined;           // what is on this computer, once main has looked
  installed(id: string): boolean;
  show(view: string | null): void;    // an app's page by id, or the list
  open(id: string): void;             // an installed one, in its tab
  install(id: string): void;          // Settings, on its review
  update(id: string): string | undefined;   // the newer version on this list of an installed one (ADR 0074)
  openUpdate(id: string): void;       // Settings, on its page, where Check for update reviews it; "lobby" for Lobby's own
  copyRequest(words: string): Promise<boolean>;   // with Lobby's guide, by main
  retry(): void;
}

// The page, and what to call when what is on this computer or what has an update changed: it draws only what that
// changes, so a word half typed in the search stays.
export interface CommunityPage { nodes: Node[]; refresh(): void }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Constant markup only: none of it came from the repository.
function icon(name: IconName, className = "ic"): Element {
  const template = document.createElement("template");
  template.innerHTML = iconSvg(name, className);
  return template.content.firstElementChild!;
}

function button(label: string, className: string, act: () => void): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", act);
  return b;
}

const still = (nodes: Node[]): CommunityPage => ({ nodes, refresh: () => undefined });

// What the page shows: the list, or one app's page when `view` names one on it.
export function communityPage(list: CommunityList, view: string | null, act: CommunityActions): CommunityPage {
  if (list === "loading") return still(view === null ? listSkeleton() : appSkeleton());
  if (!list.ok) return still([title(ASKS), el("p", "x-comm-error", list.reason), button("Try again", "c-btn", act.retry)]);
  const entry = view === null ? undefined : list.entries.find((e) => e.id === view);
  return entry === undefined ? listPage(list, act) : appPage(entry, list, act);
}

const ASKS = "What would you like to do?";

// A page's title, where the keyboard lands when the page changes.
function title(text: string): HTMLElement {
  const h = el("h1", "", text);
  h.tabIndex = -1;
  h.dataset.key = "title";
  return h;
}

// ---- The list

function listPage(list: Listed, act: CommunityActions): CommunityPage {
  const { browse } = act;
  const results = el("div", "x-comm-results");
  const said = el("p", "x-comm-hidden");
  said.setAttribute("role", "status");
  if (list.entries.length === 0 && list.soon.length === 0) return still([title(ASKS), el("p", "x-comm-wait", "No community apps yet.")]);

  const box = el("div", "x-comm-search");
  const input = el("input");
  input.type = "search";
  input.placeholder = "Try “prepare for a hard talk” or “see what my agents did”";
  input.setAttribute("aria-label", "Search apps");
  input.autocomplete = "off";
  input.spellcheck = false;
  input.maxLength = 200;
  input.value = browse.query;
  const key = el("kbd", "c-kbd", "/");
  key.setAttribute("aria-hidden", "true");
  const clear = button("Clear", "x-comm-link", () => {
    input.value = "";
    look({ query: "" });
    input.focus();
  });
  box.append(icon("search"), input, key, clear);
  // Words are looked for in every group, so one never hides an app in another.
  input.addEventListener("input", () => look({ query: input.value, group: null }));

  const chips = el("div", "x-comm-chips");
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", "What for");
  const shelves = groupsOf(list.entries).filter((s) => s.id !== "more");
  const chip = (id: GroupId | null, name: string) => {
    const b = button(name, "x-comm-chip", () => {
      input.value = "";
      look({ query: "", group: id });
    });
    b.dataset.group = id ?? "";
    return b;
  };
  if (shelves.length > 1) chips.append(chip(null, "Everything"), ...shelves.map((s) => chip(s.id as GroupId, s.name)));

  function look(change: Partial<Browse>): void {
    Object.assign(browse, change);
    act.kept();
    draw(true);
  }

  // What is under the search, drawn again at each change; the search box itself never is, so the typing goes on.
  function draw(tell: boolean): void {
    const query = browse.query.trim();
    clear.hidden = browse.query === "";
    key.hidden = browse.query !== "";
    for (const c of chips.children) {
      const on = query === "" && (c as HTMLElement).dataset.group === (browse.group ?? "");
      c.classList.toggle("on", on);
      c.setAttribute("aria-pressed", String(on));
    }
    const here = act.here();
    const fits = (e: CatalogEntry) => !browse.readyOnly || here === undefined || readiness(yours(e, act), here).ready;
    const out: Node[] = [];
    let count = "";
    if (query !== "") {
      const { found, close } = searchApps(list.entries, browse.query);
      const shown = found.filter(fits);
      if (found.length === 0) {
        out.push(...noApp(query, close, act));
        count = "No app does this yet";
      } else {
        out.push(bar(shown.length, found.length));
        if (shown.length > 0) out.push(apps(shown, act));
        count = `${shown.length} app${shown.length === 1 ? "" : "s"} found`;
      }
    } else if (browse.group !== null) {
      const own = list.entries.filter((e) => e.group === browse.group);
      const shown = own.filter(fits);
      const group = GROUPS.find((g) => g.id === browse.group)!;
      out.push(bar(shown.length, own.length), shelf(group.name, group.line, shown, act));
      count = `${group.name}: ${shown.length} app${shown.length === 1 ? "" : "s"}`;
    } else {
      const picks = list.picks.map((id) => list.entries.find((e) => e.id === id)).filter((e) => e !== undefined).filter(fits);
      if (picks.length > 0) out.push(picked(picks, act));
      const all = list.entries.filter(fits);
      out.push(bar(all.length, list.entries.length));
      for (const s of groupsOf(all)) {
        // Three to a shelf, the rest behind See all; a list shows them all, being short already.
        const some = browse.asList || s.id === "more" || s.apps.length <= PER_SHELF ? s.apps : s.apps.slice(0, PER_SHELF);
        out.push(shelf(s.name, s.line, some, act, some.length === s.apps.length ? undefined
          : () => {
            look({ group: s.id as GroupId });
            chips.querySelector<HTMLElement>(`[data-group="${s.id}"]`)?.focus();
          }, s.apps.length));
      }
      if (list.soon.length > 0) out.push(soon(list.soon));
      count = `${all.length} apps`;
    }
    results.replaceChildren(...out);
    if (tell) said.textContent = count;
  }

  // How many are ready, once main has looked, and how the list is shown.
  function bar(shown: number, of: number): HTMLElement {
    const b = el("div", "x-comm-bar");
    const here = act.here();
    const words = el("div", "words");
    if (here !== undefined && list.entries.length > 0) {
      const sum = summaryOf(list.entries.map((e) => yours(e, act)), here);
      words.append(icon("check", "ic is-yes"), el("span", "", sum.label));
      if (sum.rest !== "") words.append(el("span", "rest", sum.rest));
    }
    if (shown === 0 && of > 0) words.replaceChildren(el("span", "", `None of these ${of} is ready yet. Turn off Ready only to see them.`));
    b.append(words);
    if (here !== undefined) {
      const label = el("label", "x-comm-readyonly");
      const sw = button("", `c-switch${browse.readyOnly ? " on" : ""}`, () => redraw(results, () => look({ readyOnly: !browse.readyOnly })));
      sw.dataset.key = "ready-only";
      sw.setAttribute("role", "switch");
      sw.setAttribute("aria-checked", String(browse.readyOnly));
      label.append(el("span", "", "Ready only"), sw);
      b.append(label);
    }
    const ways = el("div", "x-comm-ways");
    for (const [asList, name, glyph] of [[false, "Show as pictures", "layout-grid"], [true, "Show as a list", "list"]] as const) {
      const w = button("", "x-comm-way", () => redraw(results, () => look({ asList })));
      w.dataset.key = `way:${glyph}`;
      w.setAttribute("aria-label", name);
      w.title = name;
      w.setAttribute("aria-pressed", String(browse.asList === asList));
      w.append(icon(glyph));
      ways.append(w);
    }
    b.append(ways);
    return b;
  }

  draw(false);
  // A request the person may be writing is left as it is: nothing around it says what is ready.
  const refresh = () => {
    if (results.querySelector("textarea") === null) redraw(results, () => draw(false));
  };
  return { nodes: [title(ASKS), box, ...(shelves.length > 1 ? [chips] : []), said, results], refresh };
}

const PER_SHELF = 3;

// Draws again and puts the keyboard back on what it was on, when that is still there.
function redraw(within: HTMLElement, draw: () => void): void {
  const at = document.activeElement;
  const key = at instanceof HTMLElement && within.contains(at) ? at.dataset.key : undefined;
  draw();
  if (key !== undefined) within.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

function shelf(name: string, line: string, entries: CatalogEntry[], act: CommunityActions, all?: () => void, of = 0): HTMLElement {
  const s = el("section", "x-comm-shelf");
  const top = el("div", "top");
  top.append(el("h2", "", name), el("span", "line", line));
  if (all !== undefined) {
    const more = button(`See all ${of}`, "x-comm-link", all);
    more.setAttribute("aria-label", `See all ${of} in ${name}`);
    more.dataset.key = `all:${name}`;
    top.append(more);
  }
  s.append(top);
  if (entries.length > 0) s.append(apps(entries, act));
  return s;
}

function apps(entries: CatalogEntry[], act: CommunityActions): HTMLElement {
  const box = el("div", act.browse.asList ? "x-setlist" : "x-comm-grid");
  box.append(...entries.map((e) => (act.browse.asList ? appRow(e, act) : card(e, act))));
  return box;
}

// Everything about an app that is a button to its page. Its words are its name to a screen reader, in reading order.
function appButton(entry: CatalogEntry, className: string, act: CommunityActions): HTMLButtonElement {
  const b = button("", className, () => act.show(entry.id));
  b.dataset.id = entry.id;
  b.dataset.key = `${className.split(" ")[0]}:${entry.id}`;
  return b;
}

// An app already added is the version that works here: a newer one that needs a newer Lobby isn't offered, so its need
// isn't this one's.
function yours(entry: CatalogEntry, act: CommunityActions): CatalogEntry {
  if (entry.minLobby === undefined || !act.installed(entry.id)) return entry;
  const { minLobby: _, ...rest } = entry;
  return rest;
}

const lineOf = (entry: CatalogEntry) => entry.line || entry.description;

function wordsOf(entry: CatalogEntry, act: CommunityActions): HTMLElement {
  const text = el("span", "text");
  text.append(el("span", "name", entry.name));
  if (lineOf(entry) !== "") text.append(el("span", "line", lineOf(entry)));
  for (const note of notesOf(yours(entry, act), act.here())) {
    const n = el("span", `note is-${note.kind}`);
    n.append(icon(note.kind === "risk" ? "triangle-alert" : "info"), el("span", "", note.text));
    text.append(n);
  }
  return text;
}

function badge(entry: CatalogEntry, act: CommunityActions): HTMLElement | undefined {
  const newer = act.update(entry.id);
  if (newer !== undefined) return el("span", "s-badge is-update", `Update ${newer}`);
  return act.installed(entry.id) ? el("span", "s-badge", "Added") : undefined;
}

// An app's first picture, its banner when it has none, or its logo on a plain ground.
function picture(entry: CatalogEntry): HTMLElement {
  const box = el("span", "pic");
  const kind = entry.screens > 0 ? "screen-0" : entry.banner ? "banner" : undefined;
  if (kind === undefined) box.append(logo(entry.name, entry));
  else {
    const img = el("img");
    img.alt = "";
    img.loading = "lazy";
    img.draggable = false;
    img.src = `/_community/${entry.id}/${kind}`;
    box.append(img);
  }
  return box;
}

function card(entry: CatalogEntry, act: CommunityActions): HTMLElement {
  const c = appButton(entry, "x-comm-card", act);
  const foot = el("span", "foot");
  foot.append(logo(entry.name, entry), wordsOf(entry, act));
  const b = badge(entry, act);
  if (b !== undefined) foot.append(b);
  c.append(picture(entry), foot);
  return c;
}

function appRow(entry: CatalogEntry, act: CommunityActions): HTMLElement {
  const r = appButton(entry, "x-comm-row x-set is-link", act);
  r.append(logo(entry.name, entry), wordsOf(entry, act));
  const b = badge(entry, act);
  if (b !== undefined) r.append(b);
  r.append(icon("chevron-right", "ic chev"));
  return r;
}

// The hand-picked apps: the first large, the next two beside it.
function picked(entries: CatalogEntry[], act: CommunityActions): HTMLElement {
  const box = el("section", `x-comm-picks is-${entries.length}`);
  box.setAttribute("aria-label", "Hand-picked");
  entries.forEach((entry, i) => {
    const p = appButton(entry, `x-comm-pick${i === 0 ? " is-first" : ""}`, act);
    const foot = el("span", "foot");
    if (i === 0) foot.append(logo(entry.name, entry));
    foot.append(wordsOf(entry, act));
    const b = badge(entry, act);
    if (b !== undefined) foot.append(b);
    if (i === 0) {
      // Drawn as a button; the whole card is the one there is.
      const view = el("span", "c-btn primary", "View");
      view.setAttribute("aria-hidden", "true");
      foot.append(view);
    }
    p.append(picture(entry), foot);
    box.append(p);
  });
  return box;
}

function soon(list: Listed["soon"]): HTMLElement {
  const s = el("section", "x-comm-shelf");
  const top = el("div", "top");
  top.append(el("h2", "", "Coming soon"));
  const rows = el("div", "x-setlist");
  for (const app of list) {
    const r = el("div", "x-set x-comm-row");
    const text = el("span", "text");
    text.append(el("span", "name", app.name));
    if (app.description !== "") text.append(el("span", "line", app.description));
    r.append(logo(app.name), text);
    rows.append(r);
  }
  s.append(top, rows);
  return s;
}

// Nothing does what was asked: the closest apps, then a request the person can hand to their own agent.
function noApp(query: string, close: CatalogEntry[], act: CommunityActions): Node[] {
  const top = el("section", "x-comm-none");
  top.append(el("h2", "", "No app does this yet"));
  if (close.length > 0) {
    const near = el("div", "x-comm-near");
    near.append(...close.map((e) => card(e, act)));
    top.append(el("p", "line", close.length === 1 ? "This one comes closest." : "These two come closest."), near);
  }

  const make = el("section", "x-comm-make");
  const mark = el("span", "mark");
  mark.append(icon("bot"));
  const body = el("div", "body");
  const words = el("textarea", "c-textarea");
  words.setAttribute("aria-label", "Your request");
  words.maxLength = MAX_REQUEST;
  words.rows = 2;
  words.value = requestFor(query);
  const said = el("span", "said");
  said.setAttribute("role", "status");
  const copy = el("button", "c-btn primary");
  copy.type = "button";
  const label = el("span", "", "Copy for your agent");
  copy.append(icon("copy"), label);
  words.addEventListener("input", () => {
    label.textContent = "Copy for your agent";
    said.textContent = "";
    copy.disabled = words.value.trim() === "";
  });
  copy.addEventListener("click", () => {
    void act.copyRequest(words.value).catch(() => false).then((ok) => {
      label.textContent = ok ? "Copied" : "Copy for your agent";
      said.textContent = ok ? "Now paste it to your agent." : "That couldn’t be copied. Try again.";
    });
  });
  const acts = el("div", "acts");
  acts.append(copy, said);
  body.append(el("h2", "", "Have your agent make it"),
    el("p", "", "Lobby’s guide goes with your request. You add the app yourself when it’s done, after you see what it asks for."), words, acts);
  make.append(mark, body);
  return [top, make];
}

// ---- An app's page

function appPage(entry: CatalogEntry, list: Listed, act: CommunityActions): CommunityPage {
  const crumbs = el("nav", "c-crumbs");
  crumbs.setAttribute("aria-label", "Breadcrumb");
  const sep = el("span", "sep");
  sep.append(icon("chevron-right"));
  const cur = el("span", "cur", entry.name);
  cur.setAttribute("aria-current", "page");
  crumbs.append(button("Community", "", () => act.show(null)), sep, cur);

  // Beside its pictures: what it is and the button, whether it is ready, and what it can reach. First in the page's own
  // order, so the keyboard and a screen reader meet the name and the button before the pictures.
  const side = el("aside", "x-comm-side");
  const box = el("div", "x-comm-id");
  const drawId = () => box.replaceChildren(...identity(entry, act));
  drawId();
  const reach = el("ul", "x-comm-reach");
  for (const place of reachOf(entry.asks)) reach.append(placeRow(place));
  side.append(box, el("h2", "", "What it can reach"), reach,
    el("p", "x-comm-fine", `Version ${entry.version} · ${sizeWords(entry.size)}`),
    el("p", "x-comm-fine", `${list.url.replace(/^https:\/\//, "")} · ${entry.path}`));

  const main = el("div", "x-comm-main");
  main.append(...pictures(entry));
  if (entry.line !== "") main.append(el("h2", "", entry.line.replace(/\.$/, "")));
  const paragraphs = entry.about.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p !== "");
  if (paragraphs.length === 0 && entry.description !== "") paragraphs.push(entry.description);
  for (const p of paragraphs) main.append(el("p", "about", p));
  if (entry.uses.length > 0) main.append(...worksWith(entry, list, act));

  const cols = el("div", "x-comm-app");
  cols.append(side, main);
  return { nodes: [crumbs, cols], refresh: () => redraw(box, drawId) };
}

function identity(entry: CatalogEntry, act: CommunityActions): Node[] {
  const here = act.here();
  const installed = act.installed(entry.id);
  const state = here === undefined ? undefined : readiness(yours(entry, act), here);
  const held = installed && here !== undefined && readiness(entry, here).tooOld;
  const newer = installed ? act.update(entry.id) : undefined;
  const top = el("div", "top");
  const name = el("div", "grow");
  name.append(title(entry.name));
  if (installed) name.append(el("p", "s-lead", newer !== undefined ? `Added · ${newer} is out`
    : held ? `Added · version ${entry.version} needs Lobby ${entry.minLobby}` : "Added"));
  top.append(logo(entry.name, entry), name);

  const main = newer !== undefined ? button("Update", "c-btn primary", () => act.openUpdate(entry.id))
    : installed ? button("Open", "c-btn", () => act.open(entry.id))
    : state?.tooOld === true ? button("Update Lobby first", "c-btn primary", () => act.openUpdate("lobby"))
    : button("Review and add", "c-btn primary", () => act.install(entry.id));
  main.dataset.key = "main";
  const out: Node[] = [top, main];
  if (!installed && state?.tooOld !== true) out.push(el("p", "under", "You see every permission before you add it."));
  if (state !== undefined) {
    const ready = el("div", "x-comm-ready");
    const checks = el("ul");
    for (const check of state.checks) checks.append(checkRow(check));
    ready.append(el("h2", "", state.ready ? "Ready on this computer" : "Before you use it"), checks);
    out.push(ready);
  }
  return out;
}

const CHECK_ICONS: Record<Check["state"], IconName> = { yes: "check", no: "info", later: "folder", unknown: "info" };
function checkRow(check: Check): HTMLElement {
  const r = el("li", `is-${check.state}`);
  const text = el("span", "text");
  text.append(el("span", "name", check.label));
  if (check.detail !== undefined) text.append(el("span", "line", check.detail));
  r.append(icon(CHECK_ICONS[check.state]), text);
  return r;
}

const PLACE_ICONS: Record<ReachPlace["id"], IconName> = { computer: "monitor", agents: "bot", people: "users", internet: "globe" };
function placeRow(place: ReachPlace): HTMLElement {
  const r = el("li", place.asks.length === 0 ? "is-none" : "");
  const mark = el("span", "mark");
  mark.append(icon(PLACE_ICONS[place.id]));
  const body = el("div", "body");
  const h = el("h3", "", place.name);
  body.append(h);
  if (place.highest) {
    h.after(icon("triangle-alert", "ic is-risk"), el("span", "x-comm-hidden", "Highest risk"));
  }
  if (place.asks.length === 0) body.append(el("p", "line", place.none));
  else {
    const asks = el("ul");
    for (const ask of place.asks) {
      const a = el("li");
      a.append(el("span", "name", ask.label));
      // A web address is said in its label alone.
      if (ask.text !== `${ask.label}.`) a.append(el("span", "line", ask.text));
      asks.append(a);
    }
    body.append(asks);
  }
  r.append(mark, body);
  return r;
}

// One picture large and the rest under it, each a button. Nothing moves on its own.
function pictures(entry: CatalogEntry): Node[] {
  const count = entry.screens;
  if (count === 0) return [];
  const big = el("figure", "x-comm-big");
  const img = el("img");
  img.draggable = false;
  big.append(img);
  const thumbs: HTMLButtonElement[] = [];
  const show = (n: number) => {
    img.src = `/_community/${entry.id}/screen-${n}`;
    img.alt = `${entry.name}, picture ${n + 1} of ${count}`;
    thumbs.forEach((t, i) => t.setAttribute("aria-pressed", String(i === n)));
  };
  if (count > 1) {
    for (let n = 0; n < count; n++) {
      const t = button("", "", () => show(n));
      t.setAttribute("aria-label", `Picture ${n + 1} of ${count}`);
      const small = el("img");
      small.alt = "";
      small.draggable = false;
      small.src = `/_community/${entry.id}/screen-${n}`;
      t.append(small);
      thumbs.push(t);
    }
  }
  show(0);
  if (count === 1) return [big];
  const row = el("div", `x-comm-thumbs is-${count}`);
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", `Pictures of ${entry.name}`);
  row.append(...thumbs);
  return [big, row];
}

// The apps whose tools or events it uses, by name: the permissions reachOf leaves out.
function worksWith(entry: CatalogEntry, list: Listed, act: CommunityActions): Node[] {
  const box = el("div", "x-comm-with");
  for (const use of entry.uses) {
    const other = list.entries.find((e) => e.id === use.id);
    const node = other === undefined ? el("div", "x-comm-other") : appButton(other, "x-comm-other", act);
    const text = el("span", "text");
    text.append(el("span", "name", use.name));
    if (other !== undefined && lineOf(other) !== "") text.append(el("span", "line", lineOf(other)));
    node.append(logo(use.name, other), text);
    if (other !== undefined) node.append(act.installed(use.id) ? el("span", "end", "Added") : el("span", "end is-link", "View"));
    box.append(node);
  }
  return [el("h2", "x-comm-second", "Works with"), el("p", "x-comm-fine", "It asks to use what these apps offer, once you have them."), box];
}

// The app's own icon when it has one, else the first letters of its first two words.
function logo(name: string, entry?: CatalogEntry): HTMLElement {
  const box = el("span", "s-logo");
  box.setAttribute("aria-hidden", "true");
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

// ---- While the list is read: the page it will be, in grey blocks, so nothing jumps when it comes. One status says so
// to a screen reader; the blocks are hidden from it.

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
  const picks = el("div", "x-comm-picks is-3");
  picks.append(skel("x-comm-pick is-first"), skel("x-comm-pick"), skel("x-comm-pick"));
  return [title(ASKS), loadingNote(), skel("x-comm-skel-search"), skel("x-comm-skel-chips"), picks];
}

function appSkeleton(): Node[] {
  const cols = el("div", "x-comm-app");
  const side = el("div", "x-comm-side");
  side.append(skel("x-comm-skel-id"), skel("x-comm-skel-reach"));
  const main = el("div", "x-comm-main");
  main.append(skel("x-comm-big"), skel("x-comm-skel-line"), skel("x-comm-skel-line is-short"));
  cols.append(side, main);
  return [skel("x-comm-skel-crumbs"), loadingNote(), cols];
}
