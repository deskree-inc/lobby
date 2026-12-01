// Which microapp a frame is. A frame is known by its place in the tree and its document's token, recorded at
// its first document, never by the address it reports: a frame whose navigation was blocked reports the
// address it tried to reach (experiment 7).
import type { WebContents, WebFrameMain } from "electron";
import { idOfSite, type MicroappRegistry } from "../microapps/registry";

export interface FrameIdentity {
  record(frame: WebFrameMain): void;                       // a direct child of the board, first document only
  microappOf(frame: WebFrameMain | null): string | undefined;
  forget(frameTreeNodeId: number): void;
  processes(): Map<number, string>;                        // operating-system process id to microapp id, for Task 30
}

const BOARD_URL = "lobby-app://board/";

interface Place { token: string; id: string; pid: number }

const onBoard = (url: string) => url.startsWith(BOARD_URL);

export function createFrameIdentity(registry: MicroappRegistry): FrameIdentity {
  const places = new Map<number, Place>();

  return {
    record(frame) {
      try {
        const parent = frame.parent;
        if (parent === null || parent.parent !== null || !onBoard(parent.url)) return;
        if (places.has(frame.frameTreeNodeId)) return;
        const url = new URL(frame.url);
        const id = url.protocol === "lobby-app:" ? idOfSite(url.host) : undefined;
        if (id === undefined || registry.get(id) === undefined) return;
        places.set(frame.frameTreeNodeId, { token: frame.frameToken, id, pid: frame.osProcessId });
      } catch {
        // A frame that is gone, or an address that does not parse, records nothing.
      }
    },

    microappOf(frame) {
      if (frame === null) return undefined;
      try {
        const place = places.get(frame.frameTreeNodeId);
        return place !== undefined && place.token === frame.frameToken ? place.id : undefined;
      } catch {
        return undefined;
      }
    },

    forget(frameTreeNodeId) {
      places.delete(frameTreeNodeId);
    },

    processes() {
      return new Map([...places.values()].map((p) => [p.pid, p.id]));
    },
  };
}

// A subframe may navigate only within the site it was placed on, and the window's own page not at all once
// it is on the board. Never the address a frame reports: after a blocked navigation it may report the
// address it tried to reach (experiment 7). A direct child of the board gets one placing navigation, and its
// site is recorded from that navigation's own address; the commit of its first document records it too, for
// a frame whose placing navigation was not seen. Any other frame without a site, and a placed frame whose
// site is missing, is stopped.
export function guardNavigation(contents: WebContents): void {
  let boardLoaded = false;
  const sites = new Map<number, string>();                 // frameTreeNodeId to the site it was placed on
  const placed = new Set<number>();                        // frames that have had their one placing navigation

  contents.on("did-frame-navigate", (_event, url, _code, _status, isMainFrame, processId, routingId) => {
    if (isMainFrame) {
      if (onBoard(url)) boardLoaded = true;
      sites.clear();
      return;
    }
    try {
      const frame = contents.mainFrame.framesInSubtree.find((f) => f.processId === processId && f.routingId === routingId);
      // An initial empty document is not a first document: the board's placing navigation comes after it.
      if (frame !== undefined && url !== "about:blank" && !sites.has(frame.frameTreeNodeId)) {
        sites.set(frame.frameTreeNodeId, siteOfUrl(url) ?? NO_SITE);
      }
    } catch {
      // A frame that is gone records nothing, so its next navigation counts as having no site and is stopped.
    }
  });

  contents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) {
      if (boardLoaded) event.preventDefault();
      return;
    }
    try {
      const frame = event.frame;
      if (frame === null) {
        event.preventDefault();
        return;
      }
      const node = frame.frameTreeNodeId;
      const site = sites.get(node);
      if (site === undefined) {
        const parent = frame.parent;
        const placing = !placed.has(node) && parent !== null && parent.parent === null && onBoard(parent.url);
        if (!placing) {
          event.preventDefault();
          return;
        }
        placed.add(node);
        const target = siteOfUrl(event.url);
        if (target !== null) sites.set(node, target);
        return;
      }
      const target = siteOfUrl(event.url);
      if (target === null || target !== site) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
}

// A first document with no site of its own, such as a srcdoc frame's, which no target matches.
const NO_SITE = "none";

// The scheme and host of an address, or null for one that has no host or does not parse.
function siteOfUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.host === "" ? null : `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}
