// The glance's full page: every session, newest first, with its status, its harness, where it runs and its folder.
// It draws once from the sessions read and again on every feed pushed after it, with no timer. Every piece of session
// text goes on the page as text, never as markup.
import { allRows } from "./rows.js";

const HARNESSES = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor" };
const ORIGINS = { outside: "Outside Lobby", lobby: "Started in Lobby" };

const feedBox = document.querySelector(".feed");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const named = (names, value) => (typeof value === "string" && Object.hasOwn(names, value) ? names[value] : "");
const text = (value) => (typeof value === "string" ? value : "");

// A row carries no harness, origin or folder: those come from the record with the row's key.
function rowOf(row, record) {
  const item = el("div", "x-session");
  const main = el("div", "grow");
  const top = el("div", "top");
  top.append(el("span", "title", row.title), el("span", "c-tag", named(HARNESSES, record?.harness)));
  const sub = el("div", "sub");
  sub.append(el("span", "origin", named(ORIGINS, record?.origin)), el("span", "faint", " · "), el("span", "mono", text(record?.cwd)));
  main.append(top, sub);
  const slot = el("span", "slot");
  slot.append(el("span", `c-pill ${row.status}`, row.label));
  item.append(main, slot);
  return item;
}

function connected(feed) {
  return Array.isArray(feed.harnesses) &&
    feed.harnesses.some((h) => typeof h === "object" && h !== null && (h.state === "installed-silent" || h.state === "receiving"));
}

function draw(feed) {
  const granted = typeof feed === "object" && feed !== null && feed.granted === true;
  const records = granted && Array.isArray(feed.records) ? feed.records.filter((r) => typeof r === "object" && r !== null) : [];
  const rows = allRows(records);
  if (rows.length > 0) {
    const byKey = new Map(records.map((r) => [r.key, r]));
    const list = el("div", "x-list");
    list.append(...rows.map((row) => rowOf(row, byKey.get(row.key))));
    feedBox.replaceChildren(list);
    return;
  }
  const empty = el("div", "empty");
  if (!granted) {
    empty.append(el("p", "muted", "Lobby's access to your sessions is switched off for this microapp"));
  } else if (!connected(feed)) {
    const open = el("button", "c-btn", "Open settings");
    open.type = "button";
    open.addEventListener("click", () => {
      window.lobby.openSettings().catch(() => undefined);
    });
    empty.append(el("p", "muted", "No harness is connected"), open);
  } else {
    empty.append(el("p", "muted", "No sessions"));
  }
  feedBox.replaceChildren(empty);
}

// Subscribed before the first read, so no change is missed; a read that answers after a pushed feed is older than it.
let pushed = false;
window.lobby.sessions.onChange((feed) => {
  pushed = true;
  draw(feed);
});
window.lobby.sessions.read().then((feed) => {
  if (!pushed) draw(feed);
}, () => undefined);
