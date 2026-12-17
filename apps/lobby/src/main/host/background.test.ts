import { EventEmitter } from "node:events";
import type { WebFrameMain } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Microapp } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";

// Stand-ins for the parts of Electron a background page uses. A view records every one made.
let nextId = 1;
const views: FakeView[] = [];

class FakeContents extends EventEmitter {
  id = nextId++;
  destroyed = false;
  mainFrame = { frameTreeNodeId: 100 + this.id, frameToken: "first" };
  loadURL = vi.fn(async () => undefined);
  setWindowOpenHandler = vi.fn();
  close(): void {
    this.destroyed = true;
    this.emit("destroyed");
  }
  isDestroyed(): boolean { return this.destroyed; }
  getOSProcessId(): number { return 1000 + this.id; }
  // A commit of the main frame, as Electron reports it.
  commit(token: string): void {
    this.mainFrame.frameToken = token;
    this.emit("did-frame-navigate", {}, "lobby-app://m-tool-probe/widget.html", 200, "OK", true, 1, 1);
  }
}

class FakeView {
  constructor(public options: Record<string, unknown> = {}) {
    views.push(this);
  }
  webContents = new FakeContents();
}

vi.mock("electron", () => ({
  Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
  BrowserWindow: class {},
  WebContentsView: FakeView,
  protocol: {},
}));

const { createBackgroundPages } = await import("./background");

const toolProbe = { id: "tool-probe", name: "Tool probe", version: "1.0.0", description: "", widget: { file: "widget.html", sizes: ["small"] }, permissions: [], dir: "tool-probe" } as Microapp;
const bare = { id: "bare", name: "Bare", version: "1.0.0", description: "", permissions: [], dir: "bare" } as Microapp;
const registry: MicroappRegistry = { list: () => [toolProbe, bare], get: (id) => [toolProbe, bare].find((m) => m.id === id) };

const PRELOAD = "/app/out/preload/lobby.js";
const frame = (frameTreeNodeId: number, frameToken: string) => ({ frameTreeNodeId, frameToken }) as unknown as WebFrameMain;
const setup = () => createBackgroundPages({ registry, preload: PRELOAD, registerTimeoutMs: 10_000 });

// What a promise has settled to so far, read after the pending callbacks have run.
async function settled<T>(promise: Promise<T>): Promise<{ value: T } | "pending"> {
  let out: { value: T } | "pending" = "pending";
  void promise.then((value) => { out = { value }; });
  await vi.advanceTimersByTimeAsync(0);
  return out;
}

beforeEach(() => {
  vi.useFakeTimers();
  views.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("background pages", () => {
  it("a background page's view is sandboxed with no Node and the preload it was given, and denies new windows", () => {
    const pages = setup();
    void pages.frame("tool-probe");
    expect(views).toHaveLength(1);
    const view = views[0]!;
    const prefs = view.options.webPreferences as Record<string, unknown>;
    expect(prefs).toEqual({ preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(prefs).not.toHaveProperty("nodeIntegrationInSubFrames");
    expect(prefs).not.toHaveProperty("partition");
    expect(view.webContents.loadURL).toHaveBeenCalledWith("lobby-app://m-tool-probe/widget.html");
    expect(view.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });
    // The guard holds every frame to the page's own site.
    expect(view.webContents.listenerCount("will-frame-navigate")).toBe(1);
  });

  it("frame waits for a registration from its own page, and after registerTimeoutMs gives undefined and destroys it", async () => {
    const pages = setup();
    const first = pages.frame("tool-probe");
    const contents = views[0]!.webContents;
    contents.commit("first");
    const node = contents.mainFrame.frameTreeNodeId;
    expect(pages.microappOf(frame(node, "first"))).toBe("tool-probe");
    expect(pages.processes()).toEqual(new Map([[contents.getOSProcessId(), "tool-probe"]]));

    // A registration from any other frame, or from a later document of the same one, ends no wait.
    pages.registered(frame(node + 1, "first"));
    pages.registered(frame(node, "second"));
    expect(await settled(first)).toBe("pending");

    pages.registered(frame(node, "first"));
    expect(await settled(first)).toEqual({ value: frame(node, "first") });
    pages.done("tool-probe");
    expect(contents.isDestroyed()).toBe(true);
    expect(pages.microappOf(frame(node, "first"))).toBeUndefined();

    // A page that never registers is given up at the timeout, not a moment before.
    const second = pages.frame("tool-probe");
    const late = views[1]!.webContents;
    late.commit("first");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(await settled(second)).toBe("pending");
    expect(late.isDestroyed()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(second)).toEqual({ value: undefined });
    expect(late.isDestroyed()).toBe(true);
    expect(pages.processes()).toEqual(new Map());
    expect(vi.getTimerCount()).toBe(0);
    // Its count went with it: a done now does nothing.
    pages.done("tool-probe");
    expect(views).toHaveLength(2);
  });

  it("two frame calls before a registration share one view, and done destroys it only after the second", async () => {
    const pages = setup();
    const one = pages.frame("tool-probe");
    const two = pages.frame("tool-probe");
    expect(views).toHaveLength(1);
    const contents = views[0]!.webContents;
    contents.commit("first");
    const main = frame(contents.mainFrame.frameTreeNodeId, "first");
    pages.registered(main);
    expect(await settled(one)).toEqual({ value: main });
    expect(await settled(two)).toEqual({ value: main });
    expect(vi.getTimerCount()).toBe(0);

    // A registered page is reused too.
    expect(await settled(pages.frame("tool-probe"))).toEqual({ value: main });
    expect(views).toHaveLength(1);

    pages.done("tool-probe");
    pages.done("tool-probe");
    expect(contents.isDestroyed()).toBe(false);
    pages.done("tool-probe");
    expect(contents.isDestroyed()).toBe(true);
    expect(pages.processes()).toEqual(new Map());
  });

  it("a kept page stays loaded with no call and no registration, and goes once released and no call waits (ADR 0068)", async () => {
    const pages = setup();
    pages.keep("tool-probe");
    expect(views).toHaveLength(1);
    const contents = views[0]!.webContents;
    contents.commit("first");
    const main = frame(contents.mainFrame.frameTreeNodeId, "first");
    expect(pages.frames()).toEqual([contents.mainFrame]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(contents.isDestroyed()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    // A call to a kept page that never registers is refused at the timeout, and the page stays; a later one still works.
    const first = pages.frame("tool-probe");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await settled(first)).toEqual({ value: undefined });
    expect(contents.isDestroyed()).toBe(false);
    const second = pages.frame("tool-probe");
    pages.registered(main);
    expect(await settled(second)).toEqual({ value: main });
    expect(views).toHaveLength(1);

    // Released while a call waits: it ends with the call.
    pages.release("tool-probe");
    expect(contents.isDestroyed()).toBe(false);
    pages.done("tool-probe");
    expect(contents.isDestroyed()).toBe(true);
    expect(pages.frames()).toEqual([]);
    pages.keep("bare");
    expect(views).toHaveLength(1);
  });

  it("a microapp with neither page nor widget loads nothing", async () => {
    const pages = setup();
    expect(await settled(pages.frame("bare"))).toEqual({ value: undefined });
    expect(await settled(pages.frame("not-installed"))).toEqual({ value: undefined });
    expect(views).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    pages.done("bare");
    expect(pages.processes()).toEqual(new Map());
  });
});
