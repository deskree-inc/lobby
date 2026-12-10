// Local servers' widget, the sample's three sizes on the real servers. One cell: how many servers run. Two cells wide:
// that count beside the icon. Four cells: the count, then under "Recent" the 5 most recent servers: the running ones
// first, the latest started on top, then the stopped ones dimmed, each with a stop or play that acts right here.
// Lobby's own process is left out. A click on a button only acts; anywhere else it opens the page. Before the servers
// switch is on, one line says what it needs, and Allow asks for it: under the line in one cell, with no icon; beside the
// icon, in its own place, in the other two sizes. Read on open, after each stop or start, and every 20 s while in view.
import { allRows, el, keyOf } from "./shared.js";

const RECENT = 5;
const REFRESH_MS = 20_000;
const NS = "http://www.w3.org/2000/svg";
const lobby = window.lobby;
const running = document.getElementById("running");
const list = document.getElementById("list");
const allow = document.querySelector(".allow");
const need = document.querySelector(".need");
let board;
let busy = false;
let failedKey = "";                              // the row whose start just failed: "Couldn't start" in its place

function glyph(kind) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", "10");
  svg.setAttribute("height", kind === "stop" ? "10" : "11");
  svg.setAttribute("viewBox", kind === "stop" ? "0 0 10 10" : "0 0 10 11");
  svg.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(NS, kind === "stop" ? "rect" : "path");
  if (kind === "stop") { shape.setAttribute("width", "10"); shape.setAttribute("height", "10"); shape.setAttribute("rx", "2"); }
  else shape.setAttribute("d", "M1.5 1.2v8.6c0 .6.6 1 1.1.7l7-4.3c.5-.3.5-1 0-1.3l-7-4.3c-.5-.3-1.1.1-1.1.6z");
  shape.setAttribute("fill", "currentColor");
  svg.append(shape);
  return svg;
}

// Running first, the latest started on top, then the stopped entries; never Lobby's own process.
function rows() {
  const all = allRows(board).filter((r) => !r.run?.self);
  const on = all.filter((r) => r.run).sort((a, b) => a.run.age - b.run.age);
  const off = all.filter((r) => !r.run && r.entry);
  return { on, list: [...on, ...off] };
}

async function load() {
  try {
    board = await lobby.servers.board();
  } catch {
    return;                                    // a read that fails keeps what is shown (null is the switch being off)
  }
  draw();
}

function draw() {
  if (board === undefined) return;
  const off = board === null;
  document.body.classList.toggle("is-off", off);
  allow.hidden = !off;
  need.hidden = !off;
  running.hidden = off;
  if (off) {
    list.replaceChildren();
    return;
  }
  const { on, list: all } = rows();
  // A row that failed and runs now (started from the page) has nothing left to say.
  if (on.some((r) => r.entry && keyOf(r.place.folder, r.entry.name) === failedKey)) failedKey = "";
  running.replaceChildren(el("b", "", String(on.length)), " running");
  running.classList.toggle("is-zero", on.length === 0);
  // None at one or two cells, where the list isn't shown.
  const fit = getComputedStyle(list).display === "none" ? 0 : RECENT;
  list.replaceChildren(...all.slice(0, fit).map(rowOf));
  document.body.classList.toggle("is-none", all.length === 0);
}

function rowOf(r) {
  const li = el("li");
  li.classList.toggle("is-stopped", !r.run);
  const kind = r.run ? "stop" : "play";
  const btn = el("button", `act ${kind}`);
  btn.type = "button";
  btn.disabled = busy;
  btn.setAttribute("aria-label", `${r.run ? "Stop" : "Start"} ${r.name}`);
  btn.append(glyph(kind));
  btn.addEventListener("click", (event) => {
    event.stopPropagation();                   // a button acts; it doesn't open the page
    // Called straight from the click, so the preload sees it.
    const asked = r.run ? lobby.servers.stop(r.run.pid) : lobby.servers.start(r.place.folder, r.entry.name);
    busy = true;
    draw();
    const key = r.entry ? keyOf(r.place.folder, r.entry.name) : "";
    void asked.catch(() => false).then(async (answer) => {
      busy = false;
      // A start that needs the person (a taken port, a failure): the row says so, and the page, which tells why and
      // asks about a taken port, gets the answer from state; it opens now if the click is still fresh enough. Don't
      // start in Lobby's dialog is the person's own answer, not a failure.
      if (key && answer && typeof answer === "object" && !answer.ok && answer.reason !== "off" && answer.reason !== "declined") {
        failedKey = key;
        await lobby.state?.set("failed", { folder: r.place.folder, name: r.entry.name, answer, at: Date.now() }).catch(() => undefined);
        lobby.openPage().catch(() => undefined);
      } else if (key) failedKey = "";
      return load();
    });
  });
  const name = el("span", "name", r.name);
  if (r.run) name.title = r.run.command ?? r.run.program;
  const failedHere = !r.run && r.entry && keyOf(r.place.folder, r.entry.name) === failedKey;
  li.append(btn, name, failedHere ? el("span", "project fail", "Couldn't start") : el("span", "project", r.project.name));
  return li;
}

allow.addEventListener("click", (event) => {
  event.stopPropagation();
  void lobby.permissions.request(["servers"]).then((ok) => { if (ok) return load(); }).catch(() => undefined);
});
document.addEventListener("click", () => { lobby.openPage().catch(() => undefined); });

setInterval(() => { if (document.visibilityState === "visible" && !busy) void load(); }, REFRESH_MS);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void load(); });
new ResizeObserver(draw).observe(document.body);
void load();
