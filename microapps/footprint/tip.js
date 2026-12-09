// The hover tooltip Local servers uses, in plain script. Any element with data-tip gets one: the first line in bold,
// further lines (split on a newline) under it. It shows at the pointer after 500ms, or after 40ms when another tip
// was showing a moment ago, flips to stay on screen, and goes away on a click, a key, a scroll or leaving the window.
const SLOW_MS = 500;
const WARM_MS = 400;
const BELOW = 18;
const ABOVE = 10;
const EDGE = 8;

let tip = null;
let target = null;
let timer = 0;
let showing = false;
let hiddenAt = 0;
let x = 0;
let y = 0;

function hide() {
  clearTimeout(timer);
  if (showing) hiddenAt = Date.now();
  showing = false;
  tip?.remove();
  tip = null;
}

function show(el) {
  const lines = (el.dataset.tip ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0 || !el.isConnected) return;
  tip = document.createElement("div");
  tip.className = "tip";
  tip.setAttribute("role", "tooltip");
  const [first, ...rest] = lines;
  const bold = document.createElement("b");
  bold.textContent = first;
  tip.append(bold);
  for (const line of rest) {
    const span = document.createElement("span");
    span.textContent = line;
    tip.append(span);
  }
  tip.style.visibility = "hidden";
  document.body.append(tip);
  const { offsetWidth: w, offsetHeight: h } = tip;
  const left = x + w + EDGE <= window.innerWidth ? x : Math.max(EDGE, x - w);
  const top = y + BELOW + h + EDGE <= window.innerHeight ? y + BELOW : Math.max(EDGE, y - ABOVE - h);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
  tip.style.visibility = "visible";
  showing = true;
}

document.addEventListener("pointermove", (event) => { x = event.clientX; y = event.clientY; }, { passive: true });
document.addEventListener("pointerover", (event) => {
  x = event.clientX;
  y = event.clientY;
  const el = event.target.closest?.("[data-tip]") ?? null;
  if (el === target) return;
  target = el;
  clearTimeout(timer);
  if (!el) {
    hide();
    return;
  }
  const warm = showing || Date.now() - hiddenAt < WARM_MS;
  hide();
  timer = setTimeout(() => show(el), warm ? 40 : SLOW_MS);
});
const reset = () => { target = null; hide(); };
document.addEventListener("pointerdown", reset, true);
document.addEventListener("keydown", reset, true);
document.addEventListener("scroll", reset, true);
window.addEventListener("blur", reset);
