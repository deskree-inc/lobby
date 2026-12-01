import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebContents, WebFrameMain } from "electron";
import { beforeEach, describe, expect, it } from "vitest";
import { folderRegistry } from "../microapps/registry";
import { createFrameIdentity, guardNavigation, type FrameIdentity } from "./frames";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");

// Stand-in frames: only the fields frames.ts reads.
interface Stand { frameTreeNodeId: number; frameToken: string; url: string; parent: Stand | null; osProcessId: number }
const board: Stand = { frameTreeNodeId: 1, frameToken: "board-token", url: "lobby-app://board/", parent: null, osProcessId: 100 };
const frame = (node: number, token: string, url: string, parent: Stand | null = board): WebFrameMain =>
  ({ frameTreeNodeId: node, frameToken: token, url, parent, osProcessId: 200 + node }) as unknown as WebFrameMain;

let identity: FrameIdentity;

beforeEach(async () => {
  identity = createFrameIdentity(await folderRegistry(fixtures));
});

describe("frame identity", () => {
  it("a recorded place with its recorded token names its microapp", () => {
    identity.record(frame(5, "t1", "lobby-app://m-sessions-probe/widget.html"));
    expect(identity.microappOf(frame(5, "t1", "lobby-app://m-sessions-probe/widget.html"))).toBe("sessions-probe");
    expect(identity.processes()).toEqual(new Map([[205, "sessions-probe"]]));
  });

  it("a recorded place whose token has changed names none", () => {
    identity.record(frame(5, "t1", "lobby-app://m-intruder/widget.html"));
    // The replaced document reports the address it tried to reach; neither that nor anything else names it.
    expect(identity.microappOf(frame(5, "t2", "lobby-app://m-sessions-probe/widget.html"))).toBeUndefined();
    expect(identity.microappOf(frame(5, "t2", "lobby-app://m-intruder/widget.html"))).toBeUndefined();
  });

  it("a place that was never recorded names none", () => {
    const widget = frame(5, "t1", "lobby-app://m-intruder/widget.html");
    identity.record(widget);
    // A nested frame inside the widget, with a place and a token of its own.
    expect(identity.microappOf(frame(9, "t9", "about:srcdoc", widget as unknown as Stand))).toBeUndefined();
    expect(identity.microappOf(frame(6, "t1", "lobby-app://m-intruder/widget.html"))).toBeUndefined();
    expect(identity.microappOf(null)).toBeUndefined();
  });

  it("a second document at a recorded place is not recorded over the first", () => {
    identity.record(frame(5, "t1", "lobby-app://m-intruder/widget.html"));
    identity.record(frame(5, "t2", "lobby-app://m-sessions-probe/widget.html"));
    expect(identity.microappOf(frame(5, "t1", "lobby-app://m-intruder/widget.html"))).toBe("intruder");
    expect(identity.microappOf(frame(5, "t2", "lobby-app://m-sessions-probe/widget.html"))).toBeUndefined();
  });

  it("a frame that is not a direct child of the board is not recorded", () => {
    const widget = frame(5, "t1", "lobby-app://m-intruder/widget.html");
    const nested = frame(9, "t9", "lobby-app://m-sessions-probe/widget.html", widget as unknown as Stand);
    identity.record(nested);
    expect(identity.microappOf(nested)).toBeUndefined();
    // Nor a child of a main frame that is not on the board, nor a main frame itself.
    const elsewhere: Stand = { ...board, url: "lobby-app://m-intruder/page.html" };
    const child = frame(7, "t7", "lobby-app://m-sessions-probe/widget.html", elsewhere);
    identity.record(child);
    expect(identity.microappOf(child)).toBeUndefined();
    const top = frame(1, "t0", "lobby-app://m-sessions-probe/widget.html", null);
    identity.record(top);
    expect(identity.microappOf(top)).toBeUndefined();
    // Nor a site that is no installed microapp's.
    const unknown = frame(8, "t8", "lobby-app://m-not-installed/widget.html");
    identity.record(unknown);
    expect(identity.microappOf(unknown)).toBeUndefined();
  });

  it("a forgotten place names none", () => {
    const widget = frame(5, "t1", "lobby-app://m-sessions-probe/widget.html");
    identity.record(widget);
    identity.forget(5);
    expect(identity.microappOf(widget)).toBeUndefined();
    expect(identity.processes().size).toBe(0);
  });
});

describe("navigation guard", () => {
  // A stand-in window: its main frame on the board, with one widget frame whose reported address the test sets.
  function setup() {
    const contents = new EventEmitter() as EventEmitter & { mainFrame: unknown };
    const main = { frameTreeNodeId: 1, url: "lobby-app://board/", parent: null, framesInSubtree: [] as unknown[] };
    const widget = { frameTreeNodeId: 5, processId: 7, routingId: 9, url: "", parent: main };
    main.framesInSubtree = [main, widget];
    contents.mainFrame = main;
    guardNavigation(contents as unknown as WebContents);
    const navigate = (url: string, frame: unknown = widget, isMainFrame = false) => {
      let stopped = false;
      contents.emit("will-frame-navigate", { url, frame, isMainFrame, preventDefault: () => { stopped = true; } });
      return stopped;
    };
    const commit = (url: string, isMainFrame = false) =>
      contents.emit("did-frame-navigate", {}, url, -1, "", isMainFrame, isMainFrame ? 1 : 7, isMainFrame ? 1 : 9);
    commit("lobby-app://board/", true);
    return { widget, navigate, commit };
  }

  it("the guard stops a second and a third attempt to leave, though the frame reports the address it tried", () => {
    const { widget, navigate, commit } = setup();
    // The board places the widget, and its first document commits on the intruder's site.
    expect(navigate("lobby-app://m-intruder/widget.html")).toBe(false);
    widget.url = "lobby-app://m-intruder/widget.html";
    commit(widget.url);
    expect(navigate("lobby-app://m-intruder/other.html")).toBe(false);
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(navigate("lobby-app://m-sessions-probe/widget.html"), `attempt ${attempt}`).toBe(true);
      // After a blocked attempt the frame may report the address it tried to reach.
      widget.url = "lobby-app://m-sessions-probe/widget.html";
    }
    // A later document at the same place does not move the site it is held to.
    commit("lobby-app://m-sessions-probe/widget.html");
    expect(navigate("lobby-app://m-sessions-probe/widget.html")).toBe(true);
    expect(navigate("lobby-app://m-intruder/widget.html")).toBe(false);
  });

  it("a frame whose first-document record was missed is still held to the site it was placed on", () => {
    const { navigate } = setup();
    // Placed, and its document's commit never recorded (the lookup missed): no did-frame-navigate for it.
    expect(navigate("lobby-app://m-intruder/widget.html")).toBe(false);
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(navigate("lobby-app://m-sessions-probe/widget.html"), `attempt ${attempt}`).toBe(true);
    }
    expect(navigate("http://outside.invalid/")).toBe(true);
    expect(navigate("lobby-app://m-intruder/other.html")).toBe(false);
  });

  it("a placed frame with no site on record is stopped", () => {
    const { navigate } = setup();
    // Its placing address has no site to record, and no commit recorded one either.
    expect(navigate("about:srcdoc")).toBe(false);
    expect(navigate("lobby-app://m-sessions-probe/widget.html")).toBe(true);
    expect(navigate("lobby-app://m-intruder/widget.html")).toBe(true);
    expect(navigate("about:srcdoc")).toBe(true);
  });

  it("a second placing navigation of the same frame to another installed site is stopped", () => {
    const { navigate, commit } = setup();
    expect(navigate("lobby-app://m-intruder/widget.html")).toBe(false);
    expect(navigate("lobby-app://m-sessions-probe/widget.html")).toBe(true);
    // Nor after its first document commits.
    commit("lobby-app://m-intruder/widget.html");
    expect(navigate("lobby-app://m-sessions-probe/widget.html")).toBe(true);
  });

  it("a frame with no document yet may be placed only by the board, and the board's own page never moves", () => {
    const { widget, navigate } = setup();
    const nested = { frameTreeNodeId: 8, url: "about:blank", parent: widget };
    expect(navigate("lobby-app://m-sessions-probe/widget.html", nested)).toBe(true);
    expect(navigate("lobby-app://m-sessions-probe/widget.html", null)).toBe(true);
    expect(navigate("lobby-app://board/other", { frameTreeNodeId: 1 }, true)).toBe(true);
  });
});
