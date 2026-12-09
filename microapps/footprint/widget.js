// Footprint's widget: the disk space every project takes, together, on one green block, from the last measurement the
// page kept. Before the first one it says what it waits for. A click opens the full page.
const size = (mb) => (mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
const total = document.getElementById("total");

async function draw() {
  const saved = await window.lobby?.state?.get("measured").catch(() => undefined);
  const mb = saved?.totals?.total;
  // Before the first measurement: what it waits for, the permissions or the page's first run.
  const feed = typeof mb === "number" ? undefined : await window.lobby?.sessions?.read().catch(() => undefined);
  total.textContent = typeof mb === "number" ? size(mb) : feed?.granted ? "Not measured" : "Need permission";
  total.classList.toggle("is-none", typeof mb !== "number");
}

document.getElementById("open").addEventListener("click", () => {
  window.lobby?.openPage?.();
});
// A new measurement lands while the board is in view: read again whenever the widget comes back into sight.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void draw(); });
void draw();
