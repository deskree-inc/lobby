// Local servers' widget: the five servers started most recently, each with ■ to stop it and its port, and a link to
// the full page. With nothing running, one line; before the switch is on, one line and Allow. The board is read when
// the widget opens, after each action, and every 20 s while it is in view.
import { actButton, allRows, el } from "./shared.js";

const REFRESH_MS = 20_000;
const SHOWN = 5;
const lobby = window.lobby;
const list = document.querySelector(".list");
const empty = document.querySelector(".empty");
const say = document.querySelector(".say");
const allow = document.querySelector(".allow");
const busy = new Set();

async function load() {
  let board;
  try {
    board = await lobby.servers.board();
  } catch {
    board = null;
  }
  draw(board);
}

function showEmpty(text, canAllow) {
  list.replaceChildren();
  list.hidden = true;
  empty.hidden = false;
  say.textContent = text;
  allow.hidden = !canAllow;
}

function draw(board) {
  if (board === null) {
    showEmpty("Starts and stops the dev servers in your projects.", true);
    return;
  }
  const running = allRows(board).filter((r) => r.run).sort((a, b) => a.run.age - b.run.age).slice(0, SHOWN);
  if (running.length === 0) {
    showEmpty("Nothing running.", false);
    return;
  }
  empty.hidden = true;
  list.hidden = false;
  list.replaceChildren(...running.map((r) => {
    const li = el("li");
    const line = el("div", "line");
    const kind = busy.has(r.run.pid) ? "busy" : r.run.self ? "self" : "stop";
    line.append(actButton(kind, () => stop(r.run.pid)));
    const name = el("span", "name", r.name);
    name.append(el("small", "", r.project.name));
    name.title = r.run.command;
    const port = r.run.ports[0];
    line.append(name, el("span", "port", port ? `:${port}` : ""));
    li.append(line);
    return li;
  }));
}

// Called straight from the click, so the preload sees the person's click.
function stop(pid) {
  const asked = lobby.servers.stop(pid);
  busy.add(pid);
  void load();
  void asked.catch(() => false).then(() => {
    busy.delete(pid);
    return load();
  });
}

allow.addEventListener("click", () => {
  void lobby.permissions.request(["servers"]).then((ok) => { if (ok) return load(); }).catch(() => undefined);
});
const all = document.querySelector(".all");
const open = () => { lobby.openPage().catch(() => undefined); };
all.addEventListener("click", open);
all.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } });

setInterval(() => { if (document.visibilityState === "visible" && busy.size === 0) void load(); }, REFRESH_MS);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void load(); });
void load();
