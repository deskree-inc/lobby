// Footprint's widget: the disk space every project takes, together, on one green block, from the last measurement.
// Before the permissions are on, a grey block says what it needs, and Allow asks for both in Lobby's dialog, then
// measures right here, through the Run dialog; the page opens on the result. Allowed but never measured: the grey
// block says so. A click anywhere else opens the full page.
import { measure } from "./scan.js";

const size = (mb) => (mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
const $ = (s) => document.querySelector(s);
const total = $("#total");
let measuring = false;

// state: "need" (a permission is off), "measuring", "none" (allowed, never measured) or the total in MB.
function show(state) {
  const number = typeof state === "number";
  document.body.classList.toggle("is-grey", !number);
  total.hidden = !(number || state === "none");
  total.textContent = number ? size(state) : "Not measured";
  total.classList.toggle("is-none", !number);
  $(".need").hidden = $(".allow").hidden = state !== "need";
  $(".measuring").hidden = state !== "measuring";
}

async function draw() {
  if (measuring) return;
  const saved = await window.lobby?.state?.get("measured").catch(() => undefined);
  const mb = saved?.totals?.total;
  if (typeof mb === "number") return show(mb);
  const feed = await window.lobby?.sessions?.read().catch(() => undefined);
  show(feed?.granted ? "none" : "need");
}

$(".allow").addEventListener("click", (event) => {
  event.stopPropagation();
  // Called straight from the click, so the preload sees it.
  void window.lobby?.permissions?.request(["sessions", "commands"]).then(async (ok) => {
    if (!ok) return;
    measuring = true;
    show("measuring");
    const result = await measure();
    measuring = false;
    if (result.ok) await window.lobby?.state?.set("measured", result.data).catch(() => undefined);
    if (!result.ok && result.off) return show("need");
    return draw();
  }).catch(() => { measuring = false; void draw(); });
});
document.addEventListener("click", () => { window.lobby?.openPage?.().catch?.(() => undefined); });
// A new measurement lands while the board is in view: read again whenever the widget comes back into sight.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void draw(); });
void draw();
