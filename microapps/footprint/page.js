// Footprint's page. The three cards on the right pick what the map on the left shows: every project by its disk
// space, every project by its dependencies, or the shared caches outside any project. Picking a tile shows what it is
// made of. The numbers come from the last measurement (scan.js), kept in state. Before the first one the page shows
// what it needs and Allow. Every piece of text goes on as text.
import { measureAndKeep, measuring, settled } from "./scan.js";
import "./tip.js";

// The numbers on show: the last measurement saved in state, until a new one comes in.
let projects = [];
let caches = [];
let totals = { projects: 0, total: 0, deps: 0, caches: 0 };

const byId = (id) => document.getElementById(id);
const map = byId("map");

// Sizes are in MB. From 1000 MB up they read in GB, so a tile never says "1010 MB".
const size = (mb) => (mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : mb > 0 && mb < 1 ? "Under 1 MB" : `${Math.round(mb)} MB`);
// A folder macOS would not let the measuring read has no size to show.
const sizeOf = (item, mb) => (item.noAccess ? "Size unknown" : size(mb));

// 0 this week, 1 this month, 2 one to two months, 3 older or unknown.
const age = (days) => (days === null ? 3 : days <= 7 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : 3);

function when(days) {
  if (days === null) return "No date found";
  if (days === 0) return "Last activity today";
  if (days === 1) return "Last activity yesterday";
  return `Last activity ${days} days ago`;
}

const sumOf = (list) => list.reduce((sum, n) => sum + n, 0);

// The smallest a tile gets, in px, so a tiny item is still a tile and not a line. Below this, tiles stop being to
// scale. GAP is the space between tiles.
const MIN = 32;
const GAP = 2;

// A squarified treemap read like text: each row fills left to right, rows go top to bottom. A row takes tiles for as
// long as that keeps them closer to square. value(item) is the size a tile stands for.
function layout(items, value, w, h) {
  // Every item gets at least a MIN by MIN share, and the small-items tile room for its name and size. Raising the
  // small ones shrinks the rest, so settle it in a few passes.
  const least = (item) => (item.members ? 120 * 72 : MIN * MIN);
  let weights = items.map(value);
  for (let pass = 0; pass < 4; pass += 1) {
    const perPx = sumOf(weights) / (w * h);
    weights = items.map((item) => Math.max(value(item), least(item) * perPx));
  }
  const scale = (w * h) / sumOf(weights);

  const rows = [];
  let i = 0;
  while (i < items.length) {
    const row = [];
    let sum = 0;
    let best = Infinity;
    while (i < items.length) {
      const area = weights[i] * scale;
      const next = sum + area;
      const areas = [...row.map((r) => r.area), area];
      const worst = Math.max((w * w * Math.max(...areas)) / (next * next), (next * next) / (w * w * Math.min(...areas)));
      if (row.length > 0 && worst > best) break;
      row.push({ item: items[i], area });
      sum = next;
      best = worst;
      i += 1;
    }
    // A row is never thinner than MIN; the whole map is then squeezed back to its height.
    rows.push({ row, sum, thick: Math.max(sum / w, MIN) });
  }
  // A last row too thin to stand on its own joins the row above, so no lone tile stretches across the bottom.
  const last = rows.at(-1);
  if (rows.length > 1 && last.sum / w < MIN) {
    rows.pop();
    const above = rows.at(-1);
    above.row.push(...last.row);
    above.sum += last.sum;
    above.thick = Math.max(above.sum / w, MIN);
  }

  const fit = h / sumOf(rows.map((r) => r.thick));
  const out = [];
  let y = 0;
  for (const { row, sum, thick } of rows) {
    let x = 0;
    for (const { item, area } of row) {
      const long = (area / sum) * w;
      out.push({ item, x, y, w: long, h: thick * fit });
      x += long;
    }
    y += thick * fit;
  }
  return out;
}

// Items under SMALL MB share one tile, which lists them when picked.
const SMALL = 100;

function withSmallGrouped(items, value, noun, keep = () => false) {
  // Biggest first, by what this map measures, so the biggest sits top-left. keep lets an item with no size stay, in
  // the small-items tile.
  const shown = items.filter((item) => value(item) > 0 || keep(item)).sort((a, b) => value(b) - value(a));
  const small = shown.filter((item) => value(item) < SMALL);
  if (small.length < 2) return shown;
  const add = (key) => sumOf(small.map((item) => item[key] ?? 0));
  const group = { name: `${small.length} small ${noun}`, total: add("total"), deps: add("deps"), build: add("build"), sessions: add("sessions"), codex: add("codex"), days: null, members: small };
  return [...shown.filter((item) => value(item) >= SMALL), group];
}

// What the map can show. Each keeps its own selection.
const views = {
  total: { title: "Projects by disk size", value: (p) => p.total, kind: "project" },
  deps: { title: "Projects by dependency size", value: (p) => p.deps, kind: "project" },
  caches: { title: "Shared caches by size", value: (c) => c.total, kind: "cache" },
};

// Which agent's work to show: every project and cache, or only the projects that agent has sessions in and the
// folders it keeps for itself. Project tiles always wear their last-activity colour; caches have no date.
const AGENTS = {
  all: { sessions: (p) => p.sessions + p.codex, caches: "Docker, simulators, npm and more" },
  claude: { sessions: (p) => p.sessions, caches: "Claude Code's sessions and app data" },
  codex: { sessions: (p) => p.codex, caches: "Codex's sessions and app data" },
};
let agent = "all";

function buildViews() {
  const mine = agent === "all" ? projects : projects.filter((p) => AGENTS[agent].sessions(p) > 0);
  const mineCaches = agent === "all" ? caches : caches.filter((c) => c.agent === agent);
  views.total.items = withSmallGrouped(mine, views.total.value, "projects");
  views.deps.items = withSmallGrouped(mine, views.deps.value, "projects");
  views.caches.items = withSmallGrouped(mineCaches, views.caches.value, "caches");
  for (const v of Object.values(views)) {
    const flat = v.items.flatMap((item) => item.members ?? [item]);
    if (!flat.includes(v.selected)) v.selected = v.items[0];
  }
  // The cards count what is shown. With every agent they are the measured totals, empty folders included.
  const add = (list, key) => sumOf(list.map((x) => x[key]));
  byId("total-size").textContent = size(agent === "all" ? totals.total : add(mine, "total"));
  const projectsOf = (n) => `from ${n} ${n === 1 ? "project" : "projects"}`;
  byId("total-projects").textContent = projectsOf(agent === "all" ? totals.projects : mine.length);
  byId("total-deps").textContent = size(agent === "all" ? totals.deps : add(mine, "deps"));
  byId("total-deps-projects").textContent = projectsOf(mine.filter((p) => p.deps > 0).length);
  byId("total-caches").textContent = size(agent === "all" ? totals.caches : add(mineCaches, "total"));
  byId("total-caches-sub").textContent = AGENTS[agent].caches;
}
buildViews();

let view = views.total;

// The tile that shows the selected item: its own, or the small-items tile it is part of.
const isShown = (item) => item === view.selected || (item.members?.includes(view.selected) ?? false);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// The numbers are already here, so a change is instant; a half-second skeleton shows that something did change.
const LOADING_MS = 500;
const loadingTimers = new Map();
function showLoading(...nodes) {
  for (const node of nodes) {
    node.classList.add("is-loading");
    node.setAttribute("aria-busy", "true");
    clearTimeout(loadingTimers.get(node));
    loadingTimers.set(node, setTimeout(() => {
      node.classList.remove("is-loading");
      node.removeAttribute("aria-busy");
    }, LOADING_MS));
  }
}

// Which item each tile on the map stands for, so a new selection can move the border on the tiles already there
// instead of drawing new ones, and the border fades from one tile to the other.
const tileItems = new Map();

function markSelection() {
  for (const [tile, item] of tileItems) {
    tile.classList.toggle("is-selected", isShown(item));
    tile.setAttribute("aria-pressed", String(isShown(item)));
  }
}

function select(item) {
  view.selected = item;
  markSelection();
  drawDetail();
  showLoading(byId("detail"));
}

// The tooltip's second line for a tile: what its size is of, then when it was last active or where it lives.
function tipLine(item) {
  const known = !item.noAccess;
  const amount = view === views.deps ? `${size(item.deps)} of dependencies` : known ? `${size(view.value(item))} on disk` : "Size unknown";
  if (item.members) return `${amount} in all`;
  if (view.kind === "cache") return `${amount} · ${item.path}`;
  return `${amount} · ${when(item.days).toLowerCase()}`;
}

function drawMap() {
  const { width, height } = map.getBoundingClientRect();
  if (width === 0 || height === 0) return;
  tileItems.clear();
  // Laid out GAP wider and taller than the map, then each tile gives up GAP on its right and bottom: the gaps match
  // everywhere and the outer tiles sit flush with the map's edges. Edges are rounded, not sizes, so no gap drifts.
  const tiles = layout(view.items, view.value, width + GAP, height + GAP).map((box) => {
    const item = box.item;
    const left = Math.round(box.x);
    const top = Math.round(box.y);
    const right = Math.round(box.x + box.w) - GAP;
    const bottom = Math.round(box.y + box.h) - GAP;
    const shade = view.kind === "cache" ? "is-cache" : `age-${age(item.days)}`;
    const tile = el("button", `tile ${shade}${isShown(item) ? " is-selected" : ""}`);
    tile.type = "button";
    tile.setAttribute("aria-label", `${item.name}, ${size(view.value(item))}`);
    tile.dataset.tip = `${item.name}\n${tipLine(item)}`;
    tile.setAttribute("aria-pressed", String(isShown(item)));
    tile.style.left = `${left}px`;
    tile.style.top = `${top}px`;
    tile.style.width = `${Math.max(0, right - left)}px`;
    tile.style.height = `${Math.max(0, bottom - top)}px`;
    if (box.w > 64 && box.h > 26) {
      tile.append(el("span", "tile-name", item.name));
      if (box.h > 46) tile.append(el("span", "tile-size", size(view.value(item))));
    } else {
      // Too small for a label: without its padding the tile can be as small as its share of the map.
      tile.classList.add("is-bare");
    }
    tile.addEventListener("click", () => select(item));
    tileItems.set(tile, item);
    return tile;
  });
  map.replaceChildren(...tiles);
  markMatches();
}

// Opens a folder in Finder through Lobby, which shows folders only and needs no permission. It must be called straight
// from the click, before any await, or Lobby will not open it.
function openFolder(path) {
  window.lobby?.showFolder?.(path).catch(() => undefined);
}

// One line of the breakdown: swatch, name, size.
function partRow(swatch, label, mb) {
  const item = el("li");
  const name = el("span", "part-name");
  name.append(el("span", `swatch ${swatch}`), label);
  item.append(name, el("span", "part-size", size(mb)));
  return item;
}

function drawDetail() {
  const item = view.selected;
  const isCache = view.kind === "cache";
  // An agent with nothing on this map leaves nothing to show.
  byId("detail").hidden = item === undefined;
  if (item === undefined) return;
  byId("d-name-text").textContent = item.name;
  // Where it lives: a cache or a project knows its folder, a group has none.
  const path = item.members ? "" : item.path;
  byId("d-path").hidden = !path;
  byId("d-path-text").textContent = path;
  byId("d-total").textContent = sizeOf(item, view.value(item));

  // A group lists what is in it; picking one shows that one.
  byId("members").replaceChildren(...(item.members ?? []).map((member) => {
    const li = el("li");
    const button = el("button", "member");
    button.type = "button";
    button.append(el("span", "", member.name), el("span", "part-size", sizeOf(member, view.value(member))));
    button.addEventListener("click", () => select(member));
    li.append(button);
    return li;
  }));

  byId("bar").hidden = isCache || item.noAccess === true;
  if (isCache) {
    byId("d-when").textContent = "";
    byId("d-second-label").textContent = "Of all caches";
    byId("d-second").textContent = `${Math.round((item.total / totals.caches) * 100)}%`;
    byId("parts").replaceChildren();
    return;
  }

  const yours = Math.max(0, item.total - item.deps - item.build);
  byId("d-when").textContent = item.members ? "" : item.backup ? `${when(item.days)} · ${item.backup}` : when(item.days);
  byId("d-second-label").textContent = "Sessions";
  // The picked agent's sessions, or every agent's together.
  byId("d-second").textContent = String(AGENTS[agent].sessions(item));
  byId("b-deps").style.flexGrow = String(item.deps);
  byId("b-build").style.flexGrow = String(item.build);
  byId("b-yours").style.flexGrow = String(yours);
  // With no size known there is nothing to break down.
  if (item.noAccess) {
    byId("parts").replaceChildren();
    return;
  }
  byId("parts").replaceChildren(
    partRow("seg-deps", "Dependencies", item.deps),
    partRow("seg-build", "Build output", item.build),
    partRow("seg-yours", "Your work", yours),
  );
}

// Search: tiles whose name, or a name inside a small-items tile, holds the text stay; the rest fade.
const search = byId("search");
const query = () => search.value.trim().toLowerCase();
const nameMatches = (item, q) => item.name.toLowerCase().includes(q);
const matches = (item, q) => nameMatches(item, q) || (item.members?.some((m) => nameMatches(m, q)) ?? false);

const clearButton = byId("search-clear");

function markMatches() {
  const q = query();
  clearButton.hidden = search.value === "";
  for (const [tile, item] of tileItems) tile.classList.toggle("is-dim", q !== "" && !matches(item, q));
}

search.addEventListener("input", markMatches);
clearButton.addEventListener("click", () => {
  search.value = "";
  markMatches();
  search.focus();
});
search.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    search.value = "";
    markMatches();
    return;
  }
  if (event.key !== "Enter") return;
  // Enter picks the first match on the map; inside a small-items tile, the project itself.
  const q = query();
  const hit = q && view.items.find((item) => matches(item, q));
  if (hit) select(hit.members && !nameMatches(hit, q) ? hit.members.find((m) => nameMatches(m, q)) : hit);
});

function drawView() {
  byId("title").textContent = view.title;
  search.placeholder = view.kind === "cache" ? "Search shared caches" : "Search projects";
  byId("map-foot").classList.toggle("is-caches", view.kind === "cache");
  for (const card of document.querySelectorAll(".card")) {
    const on = views[card.dataset.view] === view;
    card.classList.toggle("is-on", on);
    card.setAttribute("aria-pressed", String(on));
  }
  drawMap();
  drawDetail();
}

byId("d-path").addEventListener("click", () => {
  openFolder(byId("d-path-text").textContent);
});

for (const card of document.querySelectorAll(".card")) {
  card.addEventListener("click", () => {
    view = views[card.dataset.view];
    drawView();
    showLoading(map, byId("detail"));
  });
}

// The agent picker, remembered in this microapp's state when Lobby is there.
const agentPicker = byId("agent");
const remember = (key, value) => { window.lobby?.state?.set(key, value).catch(() => undefined); };

agentPicker.addEventListener("change", () => {
  agent = AGENTS[agentPicker.value] ? agentPicker.value : "all";
  remember("agent", agent);
  buildViews();
  drawView();
  showLoading(map, byId("detail"), document.querySelector(".cards"));
});

drawView();
new ResizeObserver(drawMap).observe(map);

// Measuring: every time the page opens, on Cmd+R, which reloads it, and on Rescan. The last result is kept in state, so the
// page opens on it straight away; a new one replaces it quietly, and a refused run leaves it as it is. Before the
// first one, or with either permission off, the page shows what it needs and Allow, which asks for both in Lobby's
// dialog and, once allowed, measures without another click.
const empty = document.querySelector(".page-empty");
const full = document.querySelector(".layout");

// Rescan, beside the agent picker: measures again now, for a project made since the last measuring. It turns while
// any measuring runs, and its tooltip says how old the numbers on show are.
const rescan = byId("rescan");
let measuredAt = 0;

function ago(at) {
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

function markRescan(busy) {
  rescan.disabled = busy;
  rescan.classList.toggle("is-measuring", busy);
  rescan.setAttribute("aria-label", busy ? "Measuring" : "Rescan");
  rescan.dataset.tip = busy ? "Measuring your projects" : measuredAt ? `Rescan\nMeasured ${ago(measuredAt)}` : "Rescan";
}
// The tooltip is read when it shows, so "ago" is worked out again each time the pointer comes over.
rescan.addEventListener("pointerenter", () => markRescan(rescan.disabled));
rescan.addEventListener("click", () => { void measureNow(); });

function show(data) {
  ({ projects, caches, totals } = data);
  measuredAt = data.at;
  empty.hidden = true;
  full.hidden = false;
  buildViews();
  drawView();
}

// failed: why the last measuring did not run, shown under Allow; none when the person said Don't run.
function showEmpty(measuring, failed = "") {
  full.hidden = true;
  empty.hidden = false;
  empty.classList.toggle("is-measuring", measuring);
  const line = document.querySelector(".failed");
  line.textContent = failed;
  line.hidden = failed === "";
}

let shown = false;
// A saved measurement that looks whole.
const whole = (saved) => saved && Array.isArray(saved.projects) && Array.isArray(saved.caches) && saved.totals && typeof saved.at === "number";

async function measureNow() {
  markRescan(true);
  try {
    await measureOnce();
  } finally {
    markRescan(false);
  }
}

async function measureOnce() {
  if (!shown) showEmpty(true);
  // The widget is measuring: wait for it and show what it found, rather than asking a second time.
  if (await measuring()) {
    await settled();
    const saved = await window.lobby?.state?.get("measured").catch(() => undefined);
    if (whole(saved)) { show(saved); shown = true; }
    else if (!shown) showEmpty(false);
    return;
  }
  const result = await measureAndKeep();
  if (result.ok) {
    show(result.data);
    shown = true;
    showLoading(map, byId("detail"));
  } else if (!shown || result.off) {
    shown = false;
    showEmpty(false, result.off || result.declined ? "" : result.reason);
  }
}

document.querySelector(".allow").addEventListener("click", () => {
  window.lobby?.permissions?.request(["sessions", "commands"]).then((ok) => { if (ok) return measureNow(); }, () => undefined);
});

(async () => {
  const feed = await window.lobby?.sessions?.read().catch(() => undefined);
  if (!feed?.granted) {
    showEmpty(false);
    return;
  }
  const saved = await window.lobby?.state?.get("measured").catch(() => undefined);
  if (whole(saved)) {
    show(saved);
    shown = true;
  }
  await measureNow();
})();

// Put back the agent the person picked last time.
window.lobby?.state?.get("agent").then((savedAgent) => {
  if (typeof savedAgent !== "string" || !AGENTS[savedAgent] || savedAgent === agent) return;
  agent = savedAgent;
  agentPicker.value = agent;
  buildViews();
  drawView();
}, () => undefined);
