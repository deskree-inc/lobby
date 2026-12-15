// The tabs of the apps open inside, put in another order by dragging, as a browser's are and as the IDE's tab strips
// do (its shell/tabDrag.ts, here without React). A tab pressed and moved 4 px comes away under the pointer, leaving
// its place empty; once its leading edge crosses the middle of the tab beside it, that tab
// slides over (180 ms) and the empty place moves to where it is going. Let go, the new place is said (onMove), and
// once the tabs are drawn again in the new order the tab eases into its place from where it was let go; the others
// are already where the new order puts them, so nothing jumps. Esc while dragging undoes it: every tab eases back
// (260 ms, longer from past the ends). A press on a tab's close button, or with any button but the first, is left alone.
//
// Past the first or the last place the tab still follows the pointer, less and less the farther it goes, with no end
// (stretch); let go there, it eases back in a time that grows with how far it has to come. While it is dragged the
// strip lets it show past its own edge (is-free), unless the tabs already scroll.
//
// A split pair is one entry and moves whole. A tab dragged down below the tabs goes over the page instead: the tabs go
// back to their places and the main process lays the pages out as letting go would leave them (hover): a single tab
// splits with the page in front, one half of a pair leaves it (drop). Dragged back up, it is put in order again. The
// board's own Community and Docs tabs move among the others but are never split.

const SLIDE = "transform 180ms cubic-bezier(0.2, 0, 0, 1)";
const BACK = "transform 260ms cubic-bezier(0.2, 0, 0, 1)";
const TABS = ":scope > .x-apptab, :scope > .x-pair, :scope > .x-commtab, :scope > .x-docstab";
const BELOW = 16;   // how far under the tabs the pointer goes before the page takes the drag
const GIVE = 7.5;  // px: the smaller, the stiffer the stretch past the ends

// How far the tab goes for a pointer `over` px past the end: one for one at first, then less and less, never stopping.
function stretch(over: number): number {
  return Math.sign(over) * GIVE * Math.log1p(Math.abs(over) / GIVE);
}

// Easing back from `px` away: 180 ms (or `least`) from close by, up to 360 ms from far.
function back(px: number, least = 180): { how: string; ms: number } {
  const ms = Math.max(least, Math.round(180 + Math.min(180, Math.abs(px) * 1.2)));
  return { how: `transform ${ms}ms cubic-bezier(0.2, 0, 0, 1)`, ms };
}

// The strip lets a dragged tab show past its edge while it is dragged or settling. After, unless another drag has
// started, it clips again and its tabs drop the transition the drag gave them, so their colour eases as before.
let freed = 0;
function free(strip: HTMLElement): void {
  freed++;
  if (strip.scrollWidth <= strip.clientWidth) strip.classList.add("is-free");
}
function unfree(strip: HTMLElement, after: number): void {
  const mine = freed;
  setTimeout(() => {
    if (freed !== mine) return;
    strip.classList.remove("is-free");
    for (const t of strip.querySelectorAll<HTMLElement>(TABS)) if (!t.classList.contains("is-dragged")) t.style.transition = "";
  }, after);
}

export interface TabDrag {
  move(id: string, to: number): void;
  hover(id: string, x: number | null, y: number): void;
  drop(id: string): void;
}

// A tab let go in a new place: which, and where its left edge was, until the tabs are drawn again.
let settling: { id: string; left: number } | undefined;

// A tab's own clean-up after easing, held so a press on it before then can call it off.
const easing = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

// The strip is passed in: the tab may no longer be in it, if the tabs were drawn again while it was dragged.
function ease(tab: HTMLElement, strip: HTMLElement, how = SLIDE, ms = 180): void {
  void tab.offsetWidth;
  tab.style.transition = how;
  tab.style.transform = "";
  clearTimeout(easing.get(tab));
  easing.set(tab, setTimeout(() => {
    tab.style.transition = "";
    tab.classList.remove("is-dragged");
  }, ms + 40));
  unfree(strip, ms + 40);
}

// Called once the tabs are drawn again: the tab just let go eases from where it was let go into its new place.
export function settleDraggedTab(strip: HTMLElement): void {
  const s = settling;
  if (s === undefined) return;
  settling = undefined;
  const tabs = [...strip.querySelectorAll<HTMLElement>(TABS)];
  const tab = tabs.find((t) => t.dataset.id === s.id);
  if (tab === undefined) return;
  tab.classList.add("is-dragged");
  // Measured with no transform: the tab may be the one dragged, moved in place and still shifted by the drag, and its
  // shift counted twice would put it back where it came from before it eased forward.
  tab.style.transition = "none";
  tab.style.transform = "";
  const dx = s.left - tab.getBoundingClientRect().left;
  tab.style.transform = `translateX(${dx}px)`;
  const b = back(dx);
  ease(tab, strip, b.how, b.ms);
}

export function dragTab(event: PointerEvent, said: TabDrag): void {
  if (event.button !== 0 || (event.target as HTMLElement).closest(".x, .x-unsplit")) return;
  const me = event.currentTarget as HTMLElement;
  const strip = me.parentElement;
  if (strip === null) return;
  const tabs = [...strip.querySelectorAll<HTMLElement>(TABS)];
  const i = tabs.indexOf(me);
  if (i < 0) return;
  const rects = tabs.map((t) => t.getBoundingClientRect());
  // With one entry there is nothing to reorder, but it can still be dragged down.
  const gap = rects.length > 1 ? rects[1]!.left - rects[0]!.right : 0;
  const step = rects[i]!.width + gap;
  const lo = rects[0]!.left - rects[i]!.left;
  const hi = rects[rects.length - 1]!.right - rects[i]!.right;
  const x0 = event.clientX;
  const y0 = event.clientY;
  const pointer = event.pointerId;
  const id = me.dataset.id ?? "";
  // Dragged down: a single tab, to split with the page in front; one half of a pair (the one pressed), to leave it.
  const half = me.classList.contains("x-pair") ? (event.target as HTMLElement).closest<HTMLElement>(".x-apptab")?.dataset.id
    : me.classList.contains("x-apptab") ? id : undefined;
  const canSplit = half !== undefined;
  const floor = strip.getBoundingClientRect().bottom + BELOW;
  let dragging = false;
  let splitting = false;
  let to = i;
  let dx = 0;

  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== pointer) return;
    const raw = ev.clientX - x0;
    dx = raw > hi ? hi + stretch(raw - hi) : raw < lo ? lo + stretch(raw - lo) : raw;
    if (!dragging) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      dragging = true;
      // A tab grabbed again while it eases from the last drag keeps its lit fill.
      clearTimeout(easing.get(me));
      try {
        me.setPointerCapture(pointer);
      } catch {
        // not a live pointer
      }
      // Over the tabs still: the main process gets the tint's page ready before the pointer reaches a page.
      if (canSplit) said.hover(half!, ev.clientX, ev.clientY);
      me.classList.add("is-dragged");
      free(strip);
      for (const t of tabs) if (t !== me) t.style.transition = SLIDE;
    }
    if (canSplit && ev.clientY > floor) {
      if (!splitting) {
        splitting = true;
        to = i;
        // Its own tab slides back with the others, not in one jump.
        me.style.transition = SLIDE;
        for (const t of tabs) t.style.transform = "";
      }
      said.hover(half!, ev.clientX, ev.clientY);
      return;
    }
    if (splitting) {
      splitting = false;
      said.hover(half!, null, 0);
    }
    me.style.transition = "none";
    me.style.transform = `translateX(${dx}px)`;
    // Where it is going: past each tab whose middle its leading edge has crossed.
    const right = rects[i]!.right + dx;
    const left = rects[i]!.left + dx;
    to = i;
    for (let j = i + 1; j < rects.length; j++) if (right > rects[j]!.left + rects[j]!.width / 2) to = j;
    for (let j = i - 1; j >= 0; j--) if (left < rects[j]!.left + rects[j]!.width / 2) to = j;
    tabs.forEach((t, j) => {
      if (j === i) return;
      t.style.transform = i < j && j <= to ? `translateX(${-step}px)` : to <= j && j < i ? `translateX(${step}px)` : "";
    });
  };
  const done = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    removeEventListener("pointercancel", up);
    removeEventListener("keydown", key, true);
  };
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || !dragging) return;
    ev.preventDefault();
    ev.stopPropagation();
    done();
    if (splitting) said.hover(half!, null, 0);
    try {
      me.releasePointerCapture(pointer);
    } catch {
      // not held
    }
    for (const t of tabs) {
      if (t === me) continue;
      t.style.transition = BACK;
      t.style.transform = "";
    }
    const b = back(dx, 260);
    ease(me, strip, b.how, b.ms);
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== pointer) return;
    done();
    if (!dragging) return;
    if (splitting) {
      if (ev.type === "pointercancel") said.hover(half!, null, 0);
      else said.drop(half!);
      ease(me, strip);
      return;
    }
    // Its click, after, brings it to the front, as a browser's dragged tab comes to the front.
    if (to === i || ev.type === "pointercancel") {
      for (const t of tabs) if (t !== me) t.style.transform = "";
      const b = back(dx);
      ease(me, strip, b.how, b.ms);
      return;
    }
    settling = { id, left: rects[i]!.left + dx };
    said.move(id, to);
    // Should the tabs not be drawn again, the strip goes back to clipping anyway.
    unfree(strip, 1000);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
  addEventListener("pointercancel", up);
  addEventListener("keydown", key, true);
}
