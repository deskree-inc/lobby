// Prints the sessions feed, one line per record, and what its own files did. Text only, never markup.
import { dep } from "./dep.js";

const line = (list, text) => {
  const li = document.createElement("li");
  li.textContent = text;
  list.append(li);
};

function draw(feed) {
  const list = document.querySelector(".feed");
  list.replaceChildren();
  const harnesses = feed.harnesses.map((h) => h.id + "=" + h.state).join(" ");
  line(list, "granted: " + feed.granted + "; harnesses: " + (harnesses || "none"));
  for (const r of feed.records) line(list, r.key + " " + r.status);
}

window.lobby.sessions.onChange(draw);
window.lobby.sessions.read().then(draw, (e) => line(document.querySelector(".feed"), "read refused: " + e.name));

async function own() {
  const img = document.querySelector(".pic");
  if (!img.complete) await new Promise((r) => { img.onload = r; img.onerror = r; });
  let fetched;
  try {
    fetched = (await (await fetch("data.json")).json()).own === "file" ? "ok" : "wrong";
  } catch (e) {
    fetched = "failed " + e.name;
  }
  const css = getComputedStyle(document.body).getPropertyValue("--probe").trim() || "not applied";
  const list = document.querySelector(".own");
  line(list, "own: module=" + dep + " css=" + css + " image=" + (img.naturalWidth > 0 ? "loaded" : "not loaded") + " fetch=" + fetched);
  setTimeout(() => line(list, "violations: " + (window.probeViolations.join(", ") || "none")), 300);
}
own();
