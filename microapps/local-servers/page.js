// Local servers' full page: the four numbers, every project with a server or something running, each place's servers
// with ▶ or ■ first, and Stop all. Before the servers switch is on, one line and Allow, which asks in Lobby's own
// dialog. The board is read when the page opens, after each action, and every 20 s while the page is in view.
import { actButton, age, allRows, bytes, bytesText, CLOCK, el, failText, keyOf, looseName, mainPort } from "./shared.js";

const REFRESH_MS = 20_000;
const lobby = window.lobby;
const $ = (selector) => document.querySelector(selector);

const full = $(".page-full");
const empty = $(".page-empty");
const projectsBox = $(".projects");
const quiet = $(".quiet");
const stopAll = $(".stop-all");
const search = $(".search input");
const scrim = $(".scrim");

let board;                   // undefined until first read; null while the switch is off
let query = "";
// The projects the person has open, kept in state as the sample kept them. Until they open or close one, the projects
// with something running are open.
let opened = null;
const openIds = () => opened ?? board.projects.filter((p) => p.running > 0).map((p) => p.id);
const busy = new Set();      // the rows being started or stopped
const failed = new Map();    // a row's key → why its start failed

const runKey = (pid) => `pid:${pid}`;

async function load() {
  try {
    board = await lobby.servers.board();
  } catch {
    // A read that fails keeps what is shown; with nothing shown yet, it says so (null is the switch being off).
    if (board === undefined) showEmpty("Local servers couldn't read your servers.", "It tries again in 20 seconds.", false);
    return;
  }
  if (opened === null) {
    const kept = await lobby.state?.get("open").catch(() => undefined);
    if (Array.isArray(kept)) opened = kept.filter((id) => typeof id === "string");
  }
  await fromWidget();
  draw();
}

// A start the widget asked for that needs the person: the widget keeps its answer in state and opens this page.
async function fromWidget() {
  const kept = await lobby.state?.get("failed").catch(() => undefined);
  if (!kept || !board) return;
  await lobby.state.remove("failed").catch(() => undefined);
  // (one older than 2 minutes is from a page that never opened, and its free port may be gone)
  if (!(Date.now() - kept.at < 2 * 60 * 1000)) return;
  const place = board.projects.flatMap((p) => p.places).find((pl) => pl.folder === kept.folder);
  const s = place?.servers.find((x) => x.name === kept.name);
  if (!place || !s || s.running) return;
  if (kept.answer?.reason === "taken") askTaken(place, s, kept.answer);
  else failed.set(keyOf(place.folder, s.name), { text: failText(kept.answer?.reason, s.port), log: kept.answer?.log ?? "" });
}

function draw() {
  if (board === undefined) return;
  if (board === null) {
    showEmpty("Local servers starts and stops the dev servers in your projects.", "Requires: Permission to start and stop local servers", true);
    return;
  }
  if (board.projects.length === 0) {
    showEmpty("None of your projects has a server yet.", "Lobby reads each project's .claude/launch.json and what it has running.", false);
    return;
  }
  empty.hidden = true;
  full.hidden = false;
  drawStats();
  drawProjects();
}

function showEmpty(lead, notes, allow) {
  full.hidden = true;
  empty.hidden = false;
  $(".lead").textContent = lead;
  $(".notes").textContent = notes;
  $(".allow").hidden = !allow;
}

// What Stop all stops: everything running but Lobby's own process.
const stoppable = () => allRows(board).filter((r) => r.run && !r.run.self);

function drawStats() {
  const t = board.totals;
  $(".s-running").textContent = String(t.running);
  $(".s-day").textContent = String(t.over24h);
  const [ram, unit] = bytes(t.rss);
  $(".s-ram").replaceChildren(ram, el("small", "", unit));
  $(".s-cpu").replaceChildren(String(Math.round(t.cpu)), el("small", "", "%"));
  stopAll.hidden = stoppable().length === 0;
}

// The search, as the sample had it: a project by its name, with all its servers; else only the servers whose name,
// port or command match, under their project. What it finds is shown open.
function found(p) {
  if (query === "") return p;
  const q = query.toLowerCase();
  const hit = (x) => x !== null && x !== undefined && String(x).toLowerCase().includes(q);
  if (hit(p.name)) return p;
  const places = p.places.map((pl) => ({
    ...pl,
    servers: pl.servers.filter((s) => hit(s.name) || hit(s.port) || s.running?.ports.some(hit)),
    loose: pl.loose.filter((r) => hit(r.entry ?? looseName(r.command)) || hit(r.command) || r.ports.some(hit)),
  })).filter((pl) => pl.servers.length > 0 || pl.loose.length > 0);
  return places.length > 0 ? { ...p, places } : null;
}

function drawProjects() {
  const shown = board.projects.map(found).filter((p) => p !== null);
  projectsBox.replaceChildren(...shown.map(projectOf));
  const more = board.quiet;
  if (query !== "") {
    quiet.hidden = shown.length > 0;
    quiet.textContent = `No project or server matches “${query}”.`;
    return;
  }
  quiet.hidden = more === 0;
  quiet.textContent = more === 1 ? "1 more project has no servers yet." : `${more} more projects have no servers yet.`;
}

function projectOf(p) {
  const isOpen = query !== "" || openIds().includes(p.id);
  const li = el("li", isOpen ? "project is-open" : "project");
  const head = el("button", "project-head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(isOpen));
  head.append(el("b", "", p.name));
  if (p.rss > 0) head.append(el("span", "mem", bytesText(p.rss)));
  if (p.running > 0) head.append(el("span", "c-pill count", String(p.running)));
  head.addEventListener("click", () => {
    if (query !== "") return;                  // (a search shows what it finds open)
    opened = isOpen ? openIds().filter((id) => id !== p.id) : [...openIds(), p.id];
    void lobby.state?.set("open", opened).catch(() => undefined);
    drawProjects();
  });
  const body = el("div", "project-body");
  const labelled = p.places.length > 1 || p.places.some((pl) => pl.worktree || pl.missing);
  for (const place of p.places) body.append(placeOf(place, labelled));
  li.append(head, body);
  return li;
}

function placeOf(place, labelled) {
  const section = el("section", "place");
  if (labelled) {
    const folder = place.folder.split("/").filter(Boolean).at(-1) ?? place.folder;
    // A deleted folder is named by its own folder name: nothing else is left to read.
    const name = place.missing ? `${folder} · Folder deleted` : place.worktree ? `Worktree · ${place.branch ?? folder}` : "Main folder";
    section.append(el("h3", "place-name", name));
  }
  if (place.error !== null) section.append(el("p", "place-error", place.error));
  const list = el("ul");
  for (const s of place.servers) list.append(rowOf({ name: s.name, port: s.port, run: s.running, key: keyOf(place.folder, s.name), start: () => start(place, s) }));
  for (const r of place.loose) list.append(rowOf({ name: r.entry ?? looseName(r.command), loose: !r.entry, port: mainPort(r.ports), run: r, key: runKey(r.pid) }));
  section.append(list);
  return section;
}

function rowOf(row) {
  const li = el("li", "server");
  const line = el("div", "line");
  const kind = busy.has(row.key) ? "busy" : row.run?.self ? "self" : row.run ? "stop" : "start";
  line.append(actButton(kind, () => (row.run ? stop(row.run, row.key) : row.start?.())));
  const name = el("span", "name", row.name);
  if (row.loose) name.append(el("small", "", "not in launch.json"));
  if (row.run) name.title = row.run.command;
  const port = row.run ? (row.port !== null && row.run.ports.includes(row.port) ? row.port : mainPort(row.run.ports)) : row.port;
  const up = el("span", "up");
  if (row.run) up.append(CLOCK(), age(row.run.age));
  line.append(name, el("span", "ram", row.run ? bytesText(row.run.rss) : ""), up, el("span", "port", port ? `:${port}` : ""));
  li.append(line);
  const why = failed.get(row.key);
  if (why && !row.run) {
    const under = el("div", "under");
    under.append(el("p", "fail", why.text));
    if (why.log) under.append(el("pre", "fail-log", why.log));
    li.append(under);
  }
  return li;
}

// Called straight from the click, so the preload sees the person's click; the dialog's buttons are clicks too.
function start(place, s, opts) {
  const key = keyOf(place.folder, s.name);
  const asked = lobby.servers.start(place.folder, s.name, opts);
  busy.add(key);
  failed.delete(key);
  drawProjects();
  void asked.catch(() => ({ ok: false, reason: "quit" })).then(async (r) => {
    busy.delete(key);
    if (r !== false && !r.ok) {
      if (r.reason === "taken") askTaken(place, s, r);
      else if (r.reason !== "off" && r.reason !== "declined") failed.set(key, { text: failText(r.reason, opts?.port ?? s.port), log: r.log ?? "" });
    }
    await load();
  });
}

function stop(run, key) {
  const asked = lobby.servers.stop(run.pid);
  busy.add(key);
  drawProjects();
  void asked.catch(() => false).then(async () => {
    busy.delete(key);
    await load();
  });
}

// A taken port: what holds it, and the next free one this time. Stopping the holder is offered only when Lobby lists it.
function askTaken(place, s, r) {
  $("#taken-title").textContent = `Port ${r.port} is taken`;
  const holder = r.holder ? r.holder.name || looseName(r.holder.command) : "";
  const who = r.holder ? `${holder} in ${r.holder.project} is using it right now.` : "Something else is using it right now.";
  $(".taken-text").textContent = r.next ? `${who} Run ${s.name} on ${r.next} this time?` : who;
  const replace = $(".replace");
  const elsewhere = $(".elsewhere");
  replace.hidden = r.holder === null;
  replace.textContent = r.holder ? `Stop ${holder} and start this` : "";
  replace.onclick = () => { closeTaken(); start(place, s, { replace: true }); };
  elsewhere.hidden = r.next === null;
  elsewhere.textContent = r.next ? `Run on ${r.next}` : "";
  elsewhere.onclick = () => { closeTaken(); start(place, s, { port: r.next }); };
  scrim.hidden = false;
  (r.next ? elsewhere : $(".cancel")).focus();
}

function closeTaken() {
  scrim.hidden = true;
}

$(".cancel").addEventListener("click", closeTaken);
scrim.addEventListener("click", (event) => { if (event.target === scrim) closeTaken(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !scrim.hidden) closeTaken(); });

$(".allow").addEventListener("click", () => {
  void lobby.permissions.request(["servers"]).then((ok) => { if (ok) return load(); }).catch(() => undefined);
});

// Stop all asks first, as the sample did: it reaches every server listed, in every project.
stopAll.addEventListener("click", () => {
  const n = stoppable().length;
  $("#taken-title").textContent = n === 1 ? "Stop the one running server?" : `Stop all ${n} running servers?`;
  $(".taken-text").textContent = "Everything Local servers lists as running stops, in every project.";
  const replace = $(".replace");
  replace.hidden = false;
  replace.textContent = "Stop all";
  replace.onclick = () => {
    closeTaken();
    // (the dialog's button is the person's click, so the preload lets it through)
    const asked = lobby.servers.stopAll();
    stopAll.disabled = true;
    void asked.catch(() => false).then(async () => {
      stopAll.disabled = false;
      await load();
    });
  };
  $(".elsewhere").hidden = true;
  scrim.hidden = false;
  $(".cancel").focus();
});

search.addEventListener("input", () => {
  query = search.value.trim();
  if (board) drawProjects();
});

setInterval(() => { if (document.visibilityState === "visible" && scrim.hidden && busy.size === 0) void load(); }, REFRESH_MS);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void load(); });
void load();
