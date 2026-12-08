// The glance's widget, "Needs you": the sessions waiting on the person, then idle, then finished, each with its pill.
// It draws once from the sessions read and again on every feed pushed after it, with no timer. Every piece of session
// text goes on the page as text, never as markup.
import { emptyMessage, needsYouRows } from "./rows.js";

const feedBox = document.querySelector(".feed");
const all = document.querySelector(".all");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// The label sits in a span of its own, so a button wider than a small widget ends in an ellipsis.
function button(text, className, onClick) {
  const b = el("button", className);
  b.append(el("span", "", text));
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function rowOf(row) {
  const item = el("div", "x-session");
  const main = el("div", "grow");
  const top = el("div", "top");
  top.append(el("span", "title", row.title));
  main.append(top);
  if (row.detail !== "") main.append(el("div", "sub", row.detail));
  const slot = el("span", "slot");
  slot.append(el("span", `c-pill ${row.status}`, row.label));
  item.append(main, slot);
  // The button takes a line of its own below the title and the pill, as wide as the row.
  if (row.canCopy) {
    const acts = el("div", "acts");
    acts.append(button("Copy resume command", "c-btn ghost", () => {
      window.lobby.sessions.copyResumeCommand(row.key).catch(() => undefined);
    }));
    item.append(acts);
  }
  return item;
}

function draw(feed) {
  const message = emptyMessage(feed);
  if (message === null) {
    const list = el("div", "rows");
    list.append(...needsYouRows(feed.records).map(rowOf));
    feedBox.replaceChildren(list);
    return;
  }
  const empty = el("div", "empty");
  empty.append(el("p", "muted", message));
  if (message === "No harness is connected") {
    empty.append(button("Open settings", "c-btn", () => {
      window.lobby.openSettings().catch(() => undefined);
    }));
  }
  feedBox.replaceChildren(empty);
}

function open(event) {
  if (event.type === "keydown") {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
  }
  window.lobby.openPage().catch(() => undefined);
}
all.addEventListener("click", open);
all.addEventListener("keydown", open);

// Subscribed before the first read, so no change is missed; a read that answers after a pushed feed is older than it.
let pushed = false;
window.lobby.sessions.onChange((feed) => {
  pushed = true;
  draw(feed);
});
window.lobby.sessions.read().then((feed) => {
  if (!pushed) draw(feed);
}, () => undefined);
