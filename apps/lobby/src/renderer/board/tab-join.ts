// The tabs after they are drawn again (board.ts): each eases from where it was to where it is now, and a split's two
// tabs come apart or together as two drops of one liquid do.
//
// Coming apart, the pair's fill pinches at the seam: a neck that holds, thins slowly, then gives. Only then does
// anything travel: the right tab opens the 2 px between tabs, the pill's end (where the Separate button was) draws back
// into it, and the tabs after it follow that end, all on one curve that slows into its place and never passes it.
// Coming together runs the other way: the two travel to each other and, once they touch, the neck fills.
//
// No filter and no frame loop. A few plain boxes under the tabs (the two fills, the pill's end, a band across the seam
// and two ovals in the bar's colour that bite into the band) are moved and scaled by animations of transform and
// opacity only, which the compositor runs without laying out or painting again. The tabs' own fills and the pair's
// outline are off while it shows; what it draws first and last is what the tabs draw themselves, so nothing jumps at
// either end.

const ENTRIES = ":scope > .x-apptab, :scope > .x-pair";

// Where each tab and each pair was, before the tabs are drawn again.
export interface TabPlace { left: number; lit: boolean }
export interface TabPlaces { tabs: Map<string, TabPlace>; pairs: Map<string, { rect: DOMRect; right: string; lit: boolean }> }

export function tabPlaces(strip: HTMLElement): TabPlaces {
  const tabs = new Map<string, TabPlace>();
  for (const tab of strip.querySelectorAll<HTMLElement>(".x-apptab")) {
    const pair = tab.parentElement?.classList.contains("x-pair") ? tab.parentElement : null;
    tabs.set(tab.dataset.id ?? "", { left: tab.getBoundingClientRect().left, lit: (pair ?? tab).classList.contains("on") });
  }
  const pairs = new Map<string, { rect: DOMRect; right: string; lit: boolean }>();
  for (const pair of strip.querySelectorAll<HTMLElement>(".x-pair")) {
    const halves = pair.querySelectorAll<HTMLElement>(":scope > .x-apptab");
    pairs.set(pair.dataset.id ?? "", { rect: pair.getBoundingClientRect(), right: halves[1]?.dataset.id ?? "", lit: pair.classList.contains("on") });
  }
  return { tabs, pairs };
}

interface Timing { duration: number; easing: string; delay?: number; fill?: FillMode }

// A tab closed or opened: the others close up or make room.
const EASE: Timing = { duration: 280, easing: "cubic-bezier(.16, 1, .3, 1)" };
// The outline of a pair that is not in front, fading where it was or in where it is.
const SOFT: Timing = { duration: 360, easing: "cubic-bezier(.4, 0, .2, 1)" };
// Everything that travels when a pair comes apart or together: slow to leave, long to settle, never past its place.
const GLIDE = [0.45, 0, 0.1, 1] as const;
const GLIDE_CSS = `cubic-bezier(${GLIDE.join(", ")})`;
const PINCH = "cubic-bezier(.55, 0, .85, .45)";   // the neck thinning: it holds, then gives
const FUSE = "cubic-bezier(.2, .6, .2, 1)";       // the neck filling: quick at the touch, then at rest
const HOLD = 70;      // ms the neck thins before anything travels
const APART = 380;    // ms the travel takes once a pair lets go
const PINCHED = 230;  // ms until the neck has snapped
const TOUCH = 3;      // px between two tabs coming together when the neck starts to fill

// How far along its way the glide is at a share of its time, and the share of its time at which it is that far.
function glideAt(time: number): number {
  const [x1, y1, x2, y2] = GLIDE;
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 24; k++) {
    const s = (lo + hi) / 2;
    if (at(x1, x2, s) < time) lo = s; else hi = s;
  }
  return at(y1, y2, (lo + hi) / 2);
}
function glideTime(way: number): number {
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 24; k++) {
    const t = (lo + hi) / 2;
    if (glideAt(t) < way) lo = t; else hi = t;
  }
  return (lo + hi) / 2;
}

function slide(node: Element, from: number, timing: Timing): void {
  if (Math.abs(from) >= 0.5) node.animate([{ transform: `translateX(${from}px)` }, { transform: "none" }], timing);
}

// The liquid layer: one at a time, over the other tabs and under the labels of the tabs it is drawing (is-joining),
// so a fill that travels passes over the names in its way. Drawing the tabs again takes it away (clear), and so does
// the end of its own animations (done), which hands the fills back to the tabs without their colour easing in a
// second time.
interface Liquid { layer: HTMLElement; x(clientX: number): number; y(clientY: number): number; done(): void }
let showing: HTMLElement | undefined;

function clear(strip: HTMLElement): void {
  showing?.remove();
  showing = undefined;
  strip.classList.remove("is-liquid");
}

function box(parent: HTMLElement, tag: "span" | "i" | "b", className: string, left: number, top: number, width: number, height: number): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  Object.assign(node.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  parent.append(node);
  return node;
}

function liquid(strip: HTMLElement, joining: HTMLElement[]): Liquid {
  clear(strip);
  for (const node of joining) node.classList.add("is-joining");
  const base = strip.getBoundingClientRect();
  const scrolled = strip.scrollLeft;
  const layer = document.createElement("span");
  layer.className = "x-goo";
  strip.prepend(layer);
  strip.classList.add("is-liquid");
  showing = layer;
  return {
    layer,
    x: (clientX) => clientX - base.left + scrolled,
    y: (clientY) => clientY - base.top,
    done() {
      void Promise.allSettled(layer.getAnimations({ subtree: true }).map((a) => a.finished)).then(() => {
        if (showing !== layer) return;
        layer.remove();
        showing = undefined;
        strip.classList.replace("is-liquid", "is-still");
        void strip.offsetWidth;
        strip.classList.remove("is-still");
        for (const node of joining) node.classList.remove("is-joining");
      });
    },
  };
}

// A tab's fill: a group at the tab's place holding its rounded body and, for a pair's right tab, the pill's end under
// it, which reaches `reach` px past the body (the room the Separate button takes) or is drawn back under it.
function drop(goo: Liquid, rect: DOMRect, radius: number, end?: { reach: number; out: boolean }): { group: HTMLElement; end?: HTMLElement } {
  const group = box(goo.layer, "span", "", goo.x(rect.left), goo.y(rect.top), rect.width, rect.height);
  let tail: HTMLElement | undefined;
  if (end !== undefined && end.reach > 0) {
    const width = Math.min(rect.width, end.reach + 3 * radius);
    tail = box(group, "i", "", rect.width - width + (end.out ? end.reach : 0), 0, width, rect.height);
  }
  box(group, "i", "", 0, 0, rect.width, rect.height);
  return tail === undefined ? { group } : { group, end: tail };
}

// The seam: a band of fill from one tab's last corner to the other's first, and two ovals in the bar's colour, one on
// its top edge and one on its bottom. Scaled from nothing they bite into the band from both sides and meet in the
// middle, which is the neck thinning until it snaps; scaled back to nothing, the neck fills.
function neck(goo: Liquid, left: number, top: number, width: number, height: number): { group: HTMLElement; bites: HTMLElement[] } {
  const group = box(goo.layer, "span", "neck", goo.x(left), goo.y(top), width, height);
  box(group, "i", "", 0, 0, width, height);
  const a = width / 2 + 1;
  const b = height / 2 + 1;
  const bites = [0, height].map((edge) => box(group, "b", "", width / 2 - a, edge - b, 2 * a, 2 * b));
  return { group, bites };
}

// A pair's outline and the hairline at its seam, as the pair draws them.
function ring(goo: Liquid, pill: DOMRect, seam: number): HTMLElement {
  const node = box(goo.layer, "span", "ring", goo.x(pill.left), goo.y(pill.top), pill.width, pill.height);
  node.style.setProperty("--seam", `${seam - pill.left}px`);
  return node;
}

// A pair in front come apart. Its two tabs are in their new places already; the layer starts as the whole pill.
function comeApart(strip: HTMLElement, at: Places, left: HTMLElement, right: HTMLElement, leftWas: number, rightWas: number, pill: DOMRect): Timing {
  const l = at.rect(left);
  const r = at.rect(right);
  const radius = at.radius;
  const dl = leftWas - l.left;
  const dr = rightWas - r.left;
  const reach = Math.max(0, pill.right - (rightWas + r.width));
  const travel: Timing = { duration: APART, easing: GLIDE_CSS, delay: HOLD, fill: "backwards" };
  const total = HOLD + APART;

  const goo = liquid(strip, [left, right]);
  const seam = neck(goo, l.right - radius, l.top, r.left - l.right + 2 * radius, l.height);
  const a = drop(goo, l, radius);
  const b = drop(goo, r, radius, { reach, out: false });
  const outline = ring(goo, pill, rightWas);

  for (const bite of seam.bites) bite.animate([{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], { duration: PINCHED, easing: PINCH, fill: "forwards" });
  // Snapped, the band is wholly bitten away where it shows; it goes, so it cannot show through a fill that fades.
  seam.group.animate([{ opacity: 1 }, { opacity: 0 }], { duration: PINCHED, easing: "steps(1, end)", fill: "forwards" });
  outline.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-out", fill: "forwards" });
  for (const node of [left, a.group, seam.group]) slide(node, dl, travel);
  for (const node of [right, b.group]) slide(node, dr, travel);
  if (b.end) slide(b.end, reach, travel);
  // The tab that is not in front lets its fill go once they have parted.
  for (const [tab, fill] of [[left, a.group], [right, b.group]] as const) {
    if (!tab.classList.contains("on")) fill.animate([{ opacity: 1 }, { opacity: 0 }], { delay: PINCHED, duration: total - PINCHED, easing: "ease-out", fill: "both" });
  }
  // The layer stays until the last of the travel, whether or not anything had to move.
  goo.layer.animate([{ opacity: 1 }, { opacity: 1 }], { duration: total });
  goo.done();
  return travel;
}

// A new pair. Its two tabs, neighbours or far apart, are in their places in it already; each fill starts where its tab
// was and the neck fills once they touch.
function comeTogether(strip: HTMLElement, at: Places, pair: HTMLElement, left: HTMLElement, right: HTMLElement, leftWas: TabPlace, rightWas: TabPlace): Timing {
  const l = at.rect(left);
  const r = at.rect(right);
  const p = at.rect(pair);
  const radius = at.radius;
  const dl = leftWas.left - l.left;
  const dr = rightWas.left - r.left;
  const reach = Math.max(0, p.right - r.right);
  // The farther they come, the longer they take.
  const duration = Math.min(520, 340 + Math.max(Math.abs(dl), Math.abs(dr)) * 0.3);
  const travel: Timing = { duration, easing: GLIDE_CSS };
  // A tab that was not lit fills in first, so the neck never shows through it.
  const filled = leftWas.lit && rightWas.lit ? 0 : duration * 0.35;
  // The neck starts to fill when the two are TOUCH px apart, and takes at least 180 ms over it.
  const gap = Math.abs(r.left + dr - (l.right + dl));
  const touch = Math.max(filled, gap <= TOUCH ? 0 : glideTime(1 - TOUCH / gap) * duration);
  const total = Math.max(duration, touch + 180);

  const goo = liquid(strip, [pair]);
  const seam = neck(goo, l.right - radius, l.top, r.left - l.right + 2 * radius, l.height);
  const a = drop(goo, l, radius);
  const b = drop(goo, r, radius, { reach, out: true });
  const outline = ring(goo, p, r.left);

  for (const bite of seam.bites) bite.animate([{ transform: "scaleY(1)" }, { transform: "scaleY(0)" }], { delay: touch, duration: total - touch, easing: FUSE, fill: "both" });
  if (touch > 0) seam.group.animate([{ opacity: 0 }, { opacity: 1 }], { duration: touch, easing: "steps(1, end)" });
  for (const node of [left, a.group, seam.group]) slide(node, dl, travel);
  for (const node of [right, b.group]) slide(node, dr, travel);
  if (b.end) slide(b.end, -reach, travel);
  for (const [was, fill] of [[leftWas, a.group], [rightWas, b.group]] as const) {
    if (!was.lit) fill.animate([{ opacity: 0 }, { opacity: 1 }], { duration: filled, easing: "ease-out" });
  }
  // A tab that has to pass its partner to reach its side lets its name go while it crosses, so the two names never
  // run over each other; its fill still carries it across.
  if (leftWas.left > rightWas.left) {
    const crossing = Math.abs(dl) > Math.abs(dr) ? left : right;
    crossing.querySelector<HTMLElement>(".t")?.animate([{ opacity: 1 }, { opacity: 0, offset: 0.2 }, { opacity: 0, offset: 0.75 }, { opacity: 1 }], { duration });
  }
  // The outline and the Separate button come last, over the pill once it is whole.
  const last = { delay: total - 140, duration: 140, easing: "ease-out", fill: "backwards" as const };
  outline.animate([{ opacity: 0 }, { opacity: 1 }], last);
  pair.querySelector(".x-unsplit")?.animate([{ opacity: 0 }, { opacity: 1 }], last);
  goo.layer.animate([{ opacity: 1 }, { opacity: 1 }], { duration: total });
  goo.done();
  return travel;
}

// Where every tab and pair is now, and the tabs' corner radius, read once before anything is drawn over them: drawing
// the liquid layer changes the strip, and reading after that would lay it out again.
interface Places { rect(node: Element): DOMRect; radius: number }
function measure(strip: HTMLElement): Places {
  const rects = new Map<Element, DOMRect>();
  for (const node of strip.querySelectorAll(".x-apptab, .x-pair")) rects.set(node, node.getBoundingClientRect());
  const any = strip.querySelector(".x-apptab");
  return {
    rect: (node) => rects.get(node) ?? node.getBoundingClientRect(),
    radius: any === null ? 0 : parseFloat(getComputedStyle(any).borderTopLeftRadius) || 0,
  };
}

// Called once the tabs are drawn again. A tab settling after a drag eases on its own (tab-drag.ts).
export function easeTabs(strip: HTMLElement, before: TabPlaces): void {
  clear(strip);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const at = measure(strip);
  const tab = (id: string) => strip.querySelector<HTMLElement>(`:scope > .x-apptab[data-id="${CSS.escape(id)}"]`);
  const joined = new Set<HTMLElement>();
  // The tabs round a pair coming apart or together move with it, in its time and on its curve.
  let timing = EASE;
  for (const [id, was] of before.pairs) {
    if (strip.querySelector(`.x-pair[data-id="${CSS.escape(id)}"]`)) continue;
    const left = tab(id);
    const right = tab(was.right);
    const a = before.tabs.get(id);
    const b = before.tabs.get(was.right);
    if (left && right && a && b && was.lit) {
      timing = comeApart(strip, at, left, right, a.left, b.left, was.rect);
      joined.add(left).add(right);
    } else {
      // Not in front, or one half closed: only the outline to let go of.
      const outline = document.createElement("span");
      outline.className = "x-pair-gone";
      Object.assign(outline.style, { left: `${was.rect.left}px`, top: `${was.rect.top}px`, width: `${was.rect.width}px`, height: `${was.rect.height}px` });
      document.body.append(outline);
      outline.animate([{ opacity: 1 }, { opacity: 0 }], SOFT).finished.then(() => outline.remove(), () => outline.remove());
    }
  }
  for (const pair of strip.querySelectorAll<HTMLElement>(":scope > .x-pair")) {
    if (before.pairs.has(pair.dataset.id ?? "")) continue;
    const [left, right] = pair.querySelectorAll<HTMLElement>(":scope > .x-apptab");
    const a = left && before.tabs.get(left.dataset.id ?? "");
    const b = right && before.tabs.get(right.dataset.id ?? "");
    if (left && right && a && b && pair.classList.contains("on")) {
      timing = comeTogether(strip, at, pair, left, right, a, b);
    } else {
      // Not in front, or a half new to the strip: its outline fades in round its tabs as they slide to their places.
      const look = getComputedStyle(pair);
      pair.animate([{ boxShadow: "inset 0 0 0 1px transparent", backgroundColor: "transparent" }, { boxShadow: look.boxShadow, backgroundColor: look.backgroundColor }], SOFT);
      if (left && a) slide(left, a.left - at.rect(left).left, EASE);
      if (right && b) slide(right, b.left - at.rect(right).left, EASE);
    }
    joined.add(pair);
  }
  // Every other tab, and every pair as one piece, eases from where it was to where it is now; one new to the strip
  // fades in.
  for (const entry of strip.querySelectorAll<HTMLElement>(ENTRIES)) {
    if (entry.classList.contains("is-dragged") || joined.has(entry)) continue;
    const id = entry.dataset.id ?? "";
    const was = entry.classList.contains("x-pair") ? before.pairs.get(id)?.rect.left : before.tabs.get(id)?.left;
    const dx = was === undefined ? undefined : was - at.rect(entry).left;
    if (dx === undefined) entry.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
    else slide(entry, dx, timing);
  }
}
