import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebFrameMain } from "electron";
import { beforeEach, describe, expect, it } from "vitest";
import { folderRegistry } from "../microapps/registry";
import { createFrameIdentity, type FrameIdentity } from "./frames";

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
