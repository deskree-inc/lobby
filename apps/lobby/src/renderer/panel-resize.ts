// The side panels' edge (ADR 0072): Home's list of installed apps and settings' sidebar are one width, set on the root
// as --lobby-panel-width, and dragging the line between a panel and its page changes it. The width is kept by the main
// process, so both pages open at it; it is saved when a drag ends, not on every move, and a click that moves nothing
// saves nothing. The handle is a thin strip over the line, wider than the line so it is easy to catch; the arrow keys
// move it 8 px at a time, and a double-click puts it back to the width Lobby opens at.
import { PANEL_DEFAULT, PANEL_MAX, PANEL_MIN } from "../shared/panel";

const KEY_STEP = 8;

// `max` is the page's own limit, below PANEL_MAX when the window is too narrow for both the panel and the page.
const clamp = (width: number, max = PANEL_MAX) => Math.round(Math.max(PANEL_MIN, Math.min(width, max, PANEL_MAX)));

// Draws the panels at `width`, within the limits; gives the width drawn.
export function setPanelWidth(width: number, max = PANEL_MAX): number {
  const drawn = clamp(width, max);
  document.documentElement.style.setProperty("--lobby-panel-width", `${drawn}px`);
  return drawn;
}

export interface PanelEdge {
  edge: HTMLElement;
  sync(width: number): void;   // the width drawn changed from elsewhere: the handle tells assistive technology
}

// `side` is where the panel is: on the left, dragging right widens it; on the right, dragging left does. `onChange`
// hears every width drawn by the handle, as it is drawn.
export function panelHandle(panel: HTMLElement, side: "left" | "right", options: {
  save(width: number): void; onChange?(width: number): void; max?(): number;
}): PanelEdge {
  const max = options.max ?? (() => PANEL_MAX);
  const edge = document.createElement("div");
  edge.className = `x-panel-edge is-${side}`;
  edge.setAttribute("role", "separator");
  edge.setAttribute("aria-orientation", "vertical");
  edge.setAttribute("aria-label", "Resize panel");
  edge.setAttribute("aria-valuemin", String(PANEL_MIN));
  edge.tabIndex = 0;
  const sync = (width: number) => {
    edge.setAttribute("aria-valuemax", String(clamp(PANEL_MAX, max())));
    edge.setAttribute("aria-valuenow", String(width));
  };
  const draw = (width: number) => {
    const drawn = setPanelWidth(width, max());
    sync(drawn);
    options.onChange?.(drawn);
    return drawn;
  };
  const sign = side === "left" ? 1 : -1;

  edge.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    edge.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = panel.getBoundingClientRect().width;
    let drawn: number | undefined;
    document.documentElement.classList.add("is-panel-resizing");
    edge.classList.add("is-dragging");
    const move = (e: PointerEvent) => {
      drawn = draw(startWidth + sign * (e.clientX - startX));
    };
    // Also when the capture is lost without a pointerup, as when the page hides the handle mid-drag.
    const end = () => {
      edge.removeEventListener("pointermove", move);
      edge.removeEventListener("lostpointercapture", end);
      document.documentElement.classList.remove("is-panel-resizing");
      edge.classList.remove("is-dragging");
      if (drawn !== undefined) options.save(drawn);
    };
    edge.addEventListener("pointermove", move);
    edge.addEventListener("lostpointercapture", end);
  });
  edge.addEventListener("dblclick", () => {
    draw(PANEL_DEFAULT);
    options.save(PANEL_DEFAULT);
  });
  edge.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const now = panel.getBoundingClientRect().width;
    options.save(draw(now + (event.key === "ArrowRight" ? 1 : -1) * sign * KEY_STEP));
  });
  return { edge, sync };
}
