// Footprint's widget: the disk space every project takes, together, on one green block, from the last measurement.
// Before the permissions are on, a grey block says what it needs, and Allow asks for both in Lobby's dialog, then
// measures right here, through the Run dialog. While the page or the widget measures, the block says "Measuring".
// Allowed (a run got past the commands switch) but never measured: the grey block says so. A click anywhere else opens the full page.
import { commandsOn, measureAndKeep, measuring } from "./scan.js";

const size = (mb) => (mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
const $ = (s) => document.querySelector(s);
const total = $("#total");
let mine = false;                        // this widget's own measuring is under way
let waiting;                             // the next check while the page measures

// state: "need" (a permission is off), "measuring", "none" (allowed as far as the widget knows, never measured) or the
// total in MB. Both "need" and "none" have the button: Allow or Measure, which asks for any switch still off first.
function show(state) {
  const number = typeof state === "number";
  document.body.classList.toggle("is-grey", !number);
  total.hidden = !(number || state === "none");
  total.textContent = number ? size(state) : "Not measured";
  total.classList.toggle("is-none", !number);
  $(".need").hidden = state !== "need";
  $(".allow").hidden = state !== "need" && state !== "none";
  $(".allow").textContent = state === "need" ? "Allow" : "Measure";
  $(".measuring").hidden = state !== "measuring";
}

async function draw() {
  if (mine) return;
  clearTimeout(waiting);
  const saved = await window.lobby?.state?.get("measured").catch(() => undefined);
  const mb = saved?.totals?.total;
  // A new measuring over a saved total keeps the total, as the page does.
  if (typeof mb === "number") return show(mb);
  // The page is measuring the first time: show it, and look again in 2 seconds.
  if (await measuring()) {
    show("measuring");
    waiting = setTimeout(draw, 2000);
    return;
  }
  const feed = await window.lobby?.sessions?.read().catch(() => undefined);
  show(feed?.granted && (await commandsOn()) ? "none" : "need");
}

$(".allow").addEventListener("click", (event) => {
  event.stopPropagation();
  // Called straight from the click, so the preload sees it.
  void window.lobby?.permissions?.request(["sessions", "commands"]).then(async (ok) => {
    if (!ok) return;
    if (await measuring()) return draw();
    mine = true;
    show("measuring");
    const result = await measureAndKeep();
    mine = false;
    if (!result.ok && result.off) return show("need");
    return draw();
  }).catch(() => { mine = false; void draw(); });
});
document.addEventListener("click", () => { window.lobby?.openPage?.().catch?.(() => undefined); });
// A new measurement lands while the board is in view: read again whenever the widget comes back into sight.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void draw(); });
void draw();
