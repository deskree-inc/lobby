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

// A subframe may navigate only within the site it is on, and the window's own page not at all once it is
// on the board. A frame's first navigation, from its initial empty document, is the board placing it.
export function guardNavigation(contents: WebContents): void {
  let boardLoaded = false;
  contents.on("did-navigate", (_event, url) => {
    if (onBoard(url)) boardLoaded = true;
  });
  contents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) {
      if (boardLoaded) event.preventDefault();
      return;
    }
    let from: string | undefined;
    try {
      from = event.frame?.url;
    } catch {
      from = undefined;
    }
    if (from === undefined) {
      event.preventDefault();
      return;
    }
    if (from === "" || from === "about:blank") return;
    if (!sameSite(from, event.url)) event.preventDefault();
  });
}

function sameSite(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.protocol === y.protocol && x.host === y.host;
  } catch {
    return false;
  }
}
