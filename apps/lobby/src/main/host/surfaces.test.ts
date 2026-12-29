import { EventEmitter } from "node:events";
import type { MenuItemConstructorOptions, WebFrameMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Microapp } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";

// Stand-ins for the parts of Electron the surfaces use. A menu keeps the template it was built from.
interface FakeMenu { template: MenuItemConstructorOptions[]; popup: ReturnType<typeof vi.fn> }
const built: FakeMenu[] = [];
const applied: FakeMenu[] = [];
let nextId = 1;

class FakeContents extends EventEmitter {
  id = nextId++;
  destroyed = false;
  mainFrame = { frameTreeNodeId: 100 + this.id, frameToken: "first" };
  loadURL = vi.fn(async (_url?: string) => undefined);
  executeJavaScript = vi.fn(async (_code?: string) => undefined);
  getURL = vi.fn(() => "");
  setWindowOpenHandler = vi.fn();
  focus = vi.fn();
  send = vi.fn();
  close(): void {
    this.destroyed = true;
    this.emit("destroyed");
  }
  isDestroyed(): boolean { return this.destroyed; }
  getOSProcessId(): number { return 1000 + this.id; }
  // A commit of the main frame, as Electron reports it.
  commit(token: string): void {
    this.mainFrame.frameToken = token;
    this.emit("did-frame-navigate", {}, "lobby-app://m-keeps-state/page.html", 200, "OK", true, 1, 1);
  }
}

class FakeContentView {
  children: FakeView[] = [];
  addChildView(view: FakeView, index?: number): void {
    this.children = this.children.filter((v) => v !== view);
    this.children.splice(index ?? this.children.length, 0, view);
  }
  removeChildView(view: FakeView): void { this.children = this.children.filter((v) => v !== view); }
}

class FakeView {
  constructor(public options: Record<string, unknown> = {}) {}
  webContents = new FakeContents();
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  setBounds(b: { x: number; y: number; width: number; height: number }): void { this.bounds = b; }
  getBounds(): { x: number; y: number; width: number; height: number } { return this.bounds; }
  visible = true;
  setVisible(on: boolean): void { this.visible = on; }
  setBackgroundColor = vi.fn();
}

const windows: FakeWindow[] = [];

class FakeWindow extends EventEmitter {
  contentView = new FakeContentView();
  webContents = { setWindowOpenHandler: vi.fn(), focus: vi.fn() };
  destroyed = false;
  focused = false;
  constructor(public options: Record<string, unknown> = {}) {
    super();
    windows.push(this);
  }
  getContentSize(): number[] { return [900, 670]; }
  isDestroyed(): boolean { return this.destroyed; }
  isFocused(): boolean { return this.focused; }
  visible = true;
  isVisible(): boolean { return this.visible; }
  isMinimized(): boolean { return false; }
  show = vi.fn();
  showInactive = vi.fn();
  restore(): void {}
  focus = vi.fn();
  close(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("closed");
  }
}

vi.mock("electron", () => ({
  Menu: {
    buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => {
      const menu = { template, popup: vi.fn() };
      built.push(menu);
      return menu;
    }),
    setApplicationMenu: vi.fn((menu: FakeMenu) => { applied.push(menu); }),
  },
  BrowserWindow: FakeWindow,
  WebContentsView: FakeView,
  // Which contents take keys: none here are made outside these fakes.
  app: { on: vi.fn() },
  webContents: { getAllWebContents: () => [] },
  protocol: {},
}));

const { app } = await import("electron");
const { createSurfaces } = await import("./surfaces");
const { FULL_PAGE_HEADER } = await import("./scheme");

const keepsState = { id: "keeps-state", name: "Keeps state", version: "1.0.0", description: "", page: "page.html", permissions: [], dir: "keeps-state" } as Microapp;
const other = { ...keepsState, id: "other", name: "Other", dir: "other" } as Microapp;
const registry: MicroappRegistry = { list: () => [keepsState, other], get: (id) => [keepsState, other].find((m) => m.id === id) };

function setup(quiet = false) {
  const window = new FakeWindow();
  const run = vi.fn(async () => ({ ok: true as const, value: null }));
  let phase: (phase: string) => void = () => undefined;
  const host = createSurfaces({ window: window as never, registry, headerHeight: 44, run, quiet, animate: false, scrollPhases: (cb) => { phase = cb; } });
  return { window, run, host, phase: (p: string) => phase(p) };
}

const labels = (items: MenuItemConstructorOptions[]): string[] =>
  items.flatMap((i) => [...(i.label ? [i.label] : []), ...(Array.isArray(i.submenu) ? labels(i.submenu) : [])]);

const find = (items: MenuItemConstructorOptions[], label: string): MenuItemConstructorOptions | undefined => {
  for (const i of items) {
    if (i.label === label) return i;
    const inner = Array.isArray(i.submenu) ? find(i.submenu, label) : undefined;
    if (inner) return inner;
  }
  return undefined;
};

const click = (item: MenuItemConstructorOptions | undefined) => item!.click!({} as never, undefined, {} as never);
const appMenu = () => applied.at(-1)!.template;

beforeEach(() => {
  built.length = 0;
  applied.length = 0;
  windows.length = 0;
});

describe("surfaces", () => {
  it("a page follows the window's resize at once, without the glide a rearranging drag gets", async () => {
    const window = new FakeWindow();
    const host = createSurfaces({ window: window as never, registry, headerHeight: 44, run: vi.fn(async () => ({ ok: true as const, value: null })), quiet: false, animate: true, scrollPhases: () => undefined });
    await host.open("keeps-state", "inside");
    const page = window.contentView.children.find((v) => v.bounds.y === 44)!;
    expect(page.bounds).toEqual({ x: 0, y: 44, width: 900, height: 626 });
    window.getContentSize = () => [1200, 800];
    // Electron hands the listener an event; it must not be taken for "glide".
    window.emit("resize", {});
    expect(page.bounds).toEqual({ x: 0, y: 44, width: 1200, height: 756 });
  });

  it("each microapp opened inside keeps its tab; only the one in front is visible, Home hides them all, and closing the one in front brings its neighbour", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    await host.open("other", "inside");
    expect(host.where("keeps-state")).toBe("inside");
    expect(host.where("other")).toBe("inside");
    expect(host.current()).toEqual({ tabs: [{ id: "keeps-state", name: "Keeps state" }, { id: "other", name: "Other" }], front: "other" });
    const [b, a] = window.contentView.children;     // each new page goes in lowest, just above the board
    expect([a!.visible, b!.visible]).toEqual([false, true]);

    await host.open("keeps-state", "inside");
    expect(host.current().front).toBe("keeps-state");
    expect([a!.visible, b!.visible]).toEqual([true, false]);
    expect(window.contentView.children).toHaveLength(2);

    host.showHome();
    expect(host.current().front).toBeNull();
    expect([a!.visible, b!.visible]).toEqual([false, false]);
    expect(host.where("keeps-state")).toBe("inside");

    await host.open("other", "inside");
    await host.close("other");
    expect(host.current()).toEqual({ tabs: [{ id: "keeps-state", name: "Keeps state" }], front: "keeps-state" });
    expect(a!.visible).toBe(true);
    await host.close("keeps-state");
    expect(host.current()).toEqual({ tabs: [], front: null });
  });

  it("a tab dragged over the page in front tints the half it would take, the pages staying put, and let go there shares the window with it", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    await host.open("other", "inside");
    const [b, a] = window.contentView.children as FakeView[];   // a: keeps-state, b: other (in front)
    // The tint: a clear page of its own over the pages, told where to draw its box.
    const isTint = (v: FakeView) => v.webContents.loadURL.mock.calls.some(([url]) => decodeURIComponent(String(url)).includes("window.place"));
    const zone = () => (window.contentView.children as FakeView[]).find(isTint);
    const told = () => String(zone()!.webContents.executeJavaScript.mock.calls.at(-1)?.[0]);

    expect(host.splitHover("keeps-state", 700, 30)).toBeNull();   // above the pages: nothing
    expect(host.splitHover("other", 700, 300)).toBeNull();        // the page in front itself: nothing
    expect(zone()).toBeUndefined();
    // Over the right half of a 900 px window: that half tinted, inset 8, over the pages, which have not moved.
    expect(host.splitHover("keeps-state", 700, 300)).toEqual({ x: 459, y: 52, width: 433, height: 610 });
    expect(zone()?.bounds).toEqual({ x: 0, y: 44, width: 900, height: 626 });
    expect(window.contentView.children.at(-1)).toBe(zone());
    await Promise.resolve();
    await Promise.resolve();
    expect(told()).toBe("place(459, 8, 433, 610, true)");
    expect(b!.bounds.width).toBe(900);
    host.splitDrop("keeps-state");
    expect(zone()).toBeUndefined();
    expect(host.current()).toEqual({
      tabs: [{ id: "other", name: "Other", split: "left", ratio: 0.5 }, { id: "keeps-state", name: "Keeps state", split: "right", ratio: 0.5 }],
      front: "keeps-state",
    });
    expect(b!.bounds).toEqual({ x: 0, y: 44, width: 450, height: 626 });
    expect(a!.bounds).toEqual({ x: 451, y: 44, width: 449, height: 626 });
    expect([a!.visible, b!.visible]).toEqual([true, true]);

    // The divider: each half at least 320 px.
    host.setSplitRatio(0.1);
    expect(host.current().tabs[0]!.ratio).toBeCloseTo(320.5 / 900);
    expect(b!.bounds.width).toBeGreaterThanOrEqual(320);

    host.swapSides("other");
    expect(host.current().tabs.map((t) => `${t.id}:${t.split}`)).toEqual(["keeps-state:left", "other:right"]);
    host.popUpMenu("other");
    expect(built.at(-1)!.template.map((item) => item.label).filter(Boolean)).toEqual(["Swap sides", "Separate", "Close"]);

    host.separate("other");
    expect(host.current()).toEqual({ tabs: [{ id: "keeps-state", name: "Keeps state" }, { id: "other", name: "Other" }], front: "other" });
    expect(a!.visible).toBe(false);
    expect(b!.bounds.width).toBe(900);
  });

  it("a full page is told when a pinch over it ends, and of a two-finger scroll's touch, lift and glide only when that scroll's wheel events reached it", async () => {
    const { window, host, phase } = setup();
    await host.open("keeps-state", "inside");
    await host.open("other", "inside");
    const [a, b] = window.contentView.children as FakeView[];
    const sent = (v: FakeView) => v.webContents.send.mock.calls.splice(0);
    a!.webContents.emit("input-event", {}, { type: "gesturePinchBegin" });
    a!.webContents.emit("input-event", {}, { type: "gesturePinchUpdate" });
    expect(sent(a!)).toEqual([]);
    a!.webContents.emit("input-event", {}, { type: "gesturePinchEnd" });
    expect(sent(a!)).toEqual([["lobby:trackpad", "pinch-end"]]);

    // a scroll over the first page: the touch is told with its first wheel event, the rest as they come
    phase("touch");
    expect(sent(a!)).toEqual([]);
    a!.webContents.emit("input-event", {}, { type: "mouseWheel" });
    a!.webContents.emit("input-event", {}, { type: "mouseWheel" });
    phase("lift");
    phase("glide");
    phase("glide-end");
    expect(sent(a!)).toEqual([["lobby:trackpad", "touch"], ["lobby:trackpad", "lift"], ["lobby:trackpad", "glide"], ["lobby:trackpad", "glide-end"]]);

    // a scroll that reaches no full page (the board, settings) is told to none; one over the other page, to it alone
    phase("touch");
    phase("lift");
    phase("something else");
    expect(sent(a!)).toEqual([]);
    phase("touch");
    b!.webContents.emit("input-event", {}, { type: "mouseWheel" });
    phase("lift");
    expect(sent(a!)).toEqual([]);
    expect(sent(b!)).toEqual([["lobby:trackpad", "touch"], ["lobby:trackpad", "lift"]]);
  });

  it("a split in front has an 8 px grab strip over its divider, just above the pages; dragging in it moves the divider, a double-click puts it back, and it goes with the split", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    await host.open("other", "inside");
    const isGrip = (v: FakeView) => v.webContents.loadURL.mock.calls.some(([url]) => decodeURIComponent(String(url)).includes("col-resize"));
    const grip = () => (window.contentView.children as FakeView[]).find(isGrip);
    expect(grip()).toBeUndefined();
    host.splitHover("keeps-state", 700, 300);
    host.splitDrop("keeps-state");
    const g = grip()!;
    expect(g.bounds).toEqual({ x: 447, y: 44, width: 8, height: 626 });
    expect(window.contentView.children.indexOf(g)).toBe(2);
    const [b] = window.contentView.children as FakeView[];

    g.webContents.emit("input-event", {}, { type: "mouseDown", x: 3, clickCount: 1 });
    g.webContents.emit("input-event", {}, { type: "mouseMove", x: 103 });   // the pointer 100 px to the right
    expect(host.current().tabs[0]!.ratio).toBeCloseTo(550 / 900);
    expect(b!.bounds.width).toBe(550);
    expect(g.bounds.x).toBe(547);
    g.webContents.emit("input-event", {}, { type: "mouseUp", x: 3 });
    g.webContents.emit("input-event", {}, { type: "mouseMove", x: 50 });    // not pressed: nothing
    expect(b!.bounds.width).toBe(550);
    g.webContents.emit("input-event", {}, { type: "mouseDown", x: 3, clickCount: 2 });
    expect(b!.bounds.width).toBe(450);

    host.separate("keeps-state");
    expect(grip()).toBeUndefined();
    expect(g.webContents.destroyed).toBe(true);
  });

  it("a half of the split in front dragged down tints the whole window, and let go leaves the split; dragged back up, nothing changes", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    await host.open("other", "inside");
    const [b, a] = window.contentView.children as FakeView[];
    host.splitHover("keeps-state", 700, 300);
    host.splitDrop("keeps-state");                            // other | keeps-state, keeps-state in front

    expect(host.splitHover("keeps-state", 700, 300)).toEqual({ x: 8, y: 52, width: 884, height: 610 });   // all of it tinted
    expect(b!.bounds.width).toBe(450);
    host.splitHover("keeps-state", null, 0);                  // back up over the tabs
    expect((window.contentView.children as FakeView[]).some((v) => v.webContents.loadURL.mock.calls.some(([url]) => decodeURIComponent(String(url)).includes("window.place")))).toBe(false);
    expect(a!.visible).toBe(true);

    host.splitHover("keeps-state", 700, 300);
    host.splitDrop("keeps-state");
    expect(host.current()).toEqual({ tabs: [{ id: "other", name: "Other" }, { id: "keeps-state", name: "Keeps state" }], front: "other" });
    expect(b!.bounds.width).toBe(900);
    expect(a!.visible).toBe(false);
  });

  it("closing one half of a split leaves the other as a tab of its own, in front, full width; nothing splits with Home", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    await host.open("other", "inside");
    host.splitHover("keeps-state", 100, 300);
    host.splitDrop("keeps-state");
    expect(host.current().tabs.map((t) => `${t.id}:${t.split}`)).toEqual(["keeps-state:left", "other:right"]);
    await host.close("keeps-state");
    expect(host.current()).toEqual({ tabs: [{ id: "other", name: "Other" }], front: "other" });
    expect((window.contentView.children[0] as FakeView).bounds.width).toBe(900);

    host.showHome();
    await host.openBehind("keeps-state");
    host.splitHover("keeps-state", 100, 300);
    host.splitDrop("keeps-state");
    expect(host.current().tabs.every((t) => t.split === undefined)).toBe(true);
  });

  it("an app opened behind gets a tab after the others, hidden, and whatever was in front stays in front", async () => {
    const { window, host } = setup();
    await host.openBehind("keeps-state");
    expect(host.current()).toEqual({ tabs: [{ id: "keeps-state", name: "Keeps state" }], front: null });
    expect(window.contentView.children[0]!.visible).toBe(false);
    await host.open("other", "inside");
    await host.openBehind("keeps-state");
    expect(host.current().front).toBe("other");
    expect(window.contentView.children).toHaveLength(2);
  });

  it("a tab dragged to another place moves only the order: the one in front stays in front, and a stray id or place changes nothing", async () => {
    const { host } = setup();
    await host.open("keeps-state", "inside");
    await host.open("other", "inside");
    const heard = vi.fn();
    host.onChange(heard);
    host.moveTab("other", 0);
    expect(host.current()).toEqual({ tabs: [{ id: "other", name: "Other" }, { id: "keeps-state", name: "Keeps state" }], front: "other" });
    expect(heard).toHaveBeenCalledTimes(1);
    host.moveTab("other", 99);
    expect(host.current().tabs.map((t) => t.id)).toEqual(["keeps-state", "other"]);
    host.moveTab("not-open", 0);
    host.moveTab("other", 1.5);
    host.moveTab("other", 1);
    expect(host.current().tabs.map((t) => t.id)).toEqual(["keeps-state", "other"]);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("the menu of an inside microapp offers only Close, and it runs its command", async () => {
    const { window, run, host } = setup();
    host.popUpMenu("keeps-state");
    expect(built.some((m) => labels(m.template).includes("Close"))).toBe(false);

    await host.open("keeps-state", "inside");
    host.popUpMenu("keeps-state");
    const menu = built.at(-1)!;
    expect(menu.template.map((i) => i.label)).toEqual(["Close"]);
    expect(menu.popup).toHaveBeenCalledWith({ window });

    click(menu.template[0]);
    expect(run).toHaveBeenLastCalledWith("close_microapp", { id: "keeps-state" });
    // The menu only asks for the commands; the page stays where it was.
    expect(host.where("keeps-state")).toBe("inside");
  });

  it("the application menu offers Bring back into Lobby only while a microapp is outside", async () => {
    const { run, host } = setup();
    expect(labels(appMenu())).not.toContain("Bring back into Lobby");
    expect(appMenu().slice(0, 5).map((i) => i.role)).toEqual(["appMenu", "fileMenu", "editMenu", "viewMenu", "windowMenu"]);

    await host.open("keeps-state", "inside");
    expect(labels(appMenu())).not.toContain("Bring back into Lobby");

    await host.open("keeps-state", "outside");
    expect(host.where("keeps-state")).toBe("outside");
    expect(labels(appMenu())).toContain("Bring back into Lobby");
    click(find(appMenu(), "Bring back into Lobby"));
    expect(run).toHaveBeenLastCalledWith("open_microapp", { id: "keeps-state", where: "inside" });

    await host.close("keeps-state");
    expect(host.where("keeps-state")).toBe("no");
    expect(labels(appMenu())).not.toContain("Bring back into Lobby");
  });

  it("outside lists the pages open outside in the order they moved out, and drops one that comes back inside or is closed", async () => {
    const { host } = setup();
    expect(host.outside()).toEqual([]);
    await host.open("keeps-state", "outside");
    await host.open("other", "outside");
    expect(host.outside()).toEqual(["keeps-state", "other"]);
    // A copy: changing it changes nothing in the host.
    host.outside().pop();
    expect(host.outside()).toEqual(["keeps-state", "other"]);

    await host.open("keeps-state", "inside");
    expect(host.outside()).toEqual(["other"]);
    // Moved out again, it goes to the end.
    await host.open("keeps-state", "outside");
    expect(host.outside()).toEqual(["other", "keeps-state"]);

    await host.close("other");
    expect(host.outside()).toEqual(["keeps-state"]);

    // The outside window's own close button.
    const told = vi.fn();
    host.onChange(told);
    windows.find((w) => w.options.title === "Keeps state" && !w.destroyed)!.close();
    expect(host.outside()).toEqual([]);
    expect(told).toHaveBeenCalled();
  });

  it("a page's main frame with its recorded token names its microapp, and a subframe, a later document's token or a closed page's frame names none", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    const contents = window.contentView.children[0]!.webContents;
    contents.commit("first");
    const node = contents.mainFrame.frameTreeNodeId;
    const frame = (frameTreeNodeId: number, frameToken: string) => ({ frameTreeNodeId, frameToken }) as unknown as WebFrameMain;

    expect(host.microappOf(frame(node, "first"))).toBe("keeps-state");
    expect(host.microappOf(frame(node + 1, "first"))).toBeUndefined();
    expect(host.microappOf(null)).toBeUndefined();

    // A later document of the same page is never recorded over the first.
    contents.commit("second");
    expect(host.microappOf(frame(node, "second"))).toBeUndefined();
    expect(host.microappOf(frame(node, "first"))).toBe("keeps-state");

    await host.close("keeps-state");
    expect(contents.isDestroyed()).toBe(true);
    expect(host.microappOf(frame(node, "first"))).toBeUndefined();
  });

  it("a full page that tries to leave its site is loaded again as Lobby opened it; one that leaves again at once keeps the engine's page", async () => {
    vi.useFakeTimers();
    try {
      const { window, host } = setup();
      await host.open("keeps-state", "inside");
      const contents = window.contentView.children[0]!.webContents;
      contents.commit("first");
      const fail = (code: number, isMainFrame: boolean) => contents.emit("did-fail-load", {}, code, "", "https://outside.example.com/", isMainFrame);
      // A frame inside it, or a load that failed for another reason, changes nothing.
      fail(-33, false);
      fail(-3, true);
      expect(contents.loadURL).toHaveBeenCalledTimes(1);
      fail(-33, true);
      expect(contents.loadURL).toHaveBeenCalledTimes(2);
      expect(contents.loadURL.mock.calls[1]).toEqual(["lobby-app://m-keeps-state/page.html", { extraHeaders: expect.stringMatching(new RegExp(`^${FULL_PAGE_HEADER}: [0-9a-f]{64}$`)) }]);
      // Its new document is its microapp's.
      contents.commit("second");
      expect(host.microappOf(contents.mainFrame as unknown as WebFrameMain)).toBe("keeps-state");
      fail(-33, true);
      expect(contents.loadURL).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(10_000);
      fail(-33, true);
      expect(contents.loadURL).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("coming back to Lobby gives the keyboard to the page that had it, unless another is in front by then", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    const first = window.contentView.children[0]!.webContents;
    await host.open("other", "inside");
    const second = window.contentView.children.map((v) => v.webContents).find((c) => c !== first)!;
    // Contents made while Lobby runs are reported by the app; the page in front then takes the keyboard.
    for (const [, heard] of vi.mocked(app.on).mock.calls as unknown as [string, (e: unknown, c: unknown) => void][]) { heard({}, first); heard({}, second); }
    window.focused = true;
    second.emit("focus");
    const back = () => { first.focus.mockClear(); second.focus.mockClear(); window.emit("focus"); };

    window.emit("blur");
    back();
    expect(second.focus).toHaveBeenCalledOnce();

    // An agent brings another page to the front while Lobby is behind.
    window.emit("blur");
    await host.open("keeps-state", "inside");
    back();
    expect(first.focus).toHaveBeenCalledOnce();
    expect(second.focus).not.toHaveBeenCalled();

    // The page that had it is gone.
    window.emit("blur");
    await host.close("other");
    back();
    expect(first.focus).toHaveBeenCalledOnce();
  });

  it("a closing page runs its unload handlers and is still its microapp's until it is gone; it cannot hold the close open, and after a second it is closed outright", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    const contents = window.contentView.children[0]!.webContents;
    contents.commit("first");
    const frame = { frameTreeNodeId: contents.mainFrame.frameTreeNodeId, frameToken: "first" } as unknown as WebFrameMain;
    // A page whose handlers are still running: asked to close as a tab is, it is not gone yet.
    const asked: unknown[] = [];
    const gone = contents.close.bind(contents);
    contents.close = ((opts?: { waitForBeforeUnload?: boolean }) => { asked.push(opts); if (!opts?.waitForBeforeUnload) gone(); }) as never;

    vi.useFakeTimers();
    try {
      await host.close("keeps-state");
      expect(asked).toEqual([{ waitForBeforeUnload: true }]);
      expect(contents.isDestroyed()).toBe(false);
      expect(host.where("keeps-state")).toBe("no");
      expect(window.contentView.children).toHaveLength(0);
      // What it sends while it closes still counts as its microapp's.
      expect(host.microappOf(frame)).toBe("keeps-state");
      expect(host.isClosing(frame)).toBe(true);

      // A handler that asks to stay is refused.
      const stay = { preventDefault: vi.fn() };
      contents.emit("will-prevent-unload", stay);
      expect(stay.preventDefault).toHaveBeenCalledOnce();

      vi.advanceTimersByTime(999);
      expect(contents.isDestroyed()).toBe(false);
      vi.advanceTimersByTime(1);
      expect(asked).toEqual([{ waitForBeforeUnload: true }, undefined]);
      expect(contents.isDestroyed()).toBe(true);
      expect(host.microappOf(frame)).toBeUndefined();

      // A page that closes in time is forgotten then, and is not closed a second time.
      await host.open("other", "inside");
      const quick = window.contentView.children[0]!.webContents;
      quick.commit("first");
      const quickFrame = { frameTreeNodeId: quick.mainFrame.frameTreeNodeId, frameToken: "first" } as unknown as WebFrameMain;
      const quickAsked: unknown[] = [];
      const quickGone = quick.close.bind(quick);
      quick.close = ((opts?: unknown) => { quickAsked.push(opts); }) as never;
      await host.close("other");
      expect(host.microappOf(quickFrame)).toBe("other");
      quickGone();
      expect(host.microappOf(quickFrame)).toBeUndefined();
      vi.advanceTimersByTime(1000);
      expect(quickAsked).toEqual([{ waitForBeforeUnload: true }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a full page's view and its outside window are sandboxed with no Node, and both deny new windows", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    const view = window.contentView.children[0]!;
    const prefs = view.options.webPreferences as Record<string, unknown>;
    expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(String(prefs.preload)).toMatch(/preload[\\/]lobby\.js$/);
    expect(prefs).not.toHaveProperty("nodeIntegrationInSubFrames");
    expect(prefs).not.toHaveProperty("partition");
    // The load carries a full-page mark, which only the host's own load of a full page has (decision 16).
    expect(view.webContents.loadURL).toHaveBeenCalledWith("lobby-app://m-keeps-state/page.html",
      { extraHeaders: expect.stringMatching(new RegExp(`^${FULL_PAGE_HEADER}: [0-9a-f]{64}$`)) });
    expect(view.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });

    await host.open("keeps-state", "outside");
    const outside = windows.at(-1)!;
    expect(outside).not.toBe(window);
    expect(outside.contentView.children).toEqual([view]);
    expect(outside.options).toMatchObject({ width: 900, height: 670, useContentSize: true, title: "Keeps state" });
    expect(outside.options.webPreferences).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(outside.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });
  });

  it("in quiet mode a hidden window is shown inactive and never focused, and an outside window shows itself inactive once", async () => {
    const { window, host } = setup(true);
    window.visible = false;
    host.bringForward();
    expect(window.showInactive).toHaveBeenCalledTimes(1);
    expect(window.show).not.toHaveBeenCalled();
    expect(window.focus).not.toHaveBeenCalled();

    await host.open("keeps-state", "outside");
    const outside = windows.at(-1)!;
    expect(outside).not.toBe(window);
    expect(outside.options).toMatchObject({ show: false });
    expect(outside.showInactive).toHaveBeenCalledTimes(1);
    expect(outside.show).not.toHaveBeenCalled();
    expect(outside.focus).not.toHaveBeenCalled();
  });

  it("in quiet mode the page in front and Home are never focused; out of it they are", async () => {
    for (const quiet of [true, false]) {
      const { window, host } = setup(quiet);
      await host.open("keeps-state", "inside");
      const page = window.contentView.children[0]!;
      host.showHome();
      expect(page.webContents.focus).toHaveBeenCalledTimes(quiet ? 0 : 1);
      expect(window.webContents.focus).toHaveBeenCalledTimes(quiet ? 0 : 1);
    }
  });

  it("out of quiet mode a hidden window is shown and focused, and an outside window keeps its options", async () => {
    const { window, host } = setup();
    window.visible = false;
    host.bringForward();
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(window.showInactive).not.toHaveBeenCalled();

    await host.open("keeps-state", "outside");
    const outside = windows.at(-1)!;
    expect(outside).not.toBe(window);
    expect(outside.options).not.toHaveProperty("show");
    expect(outside.showInactive).not.toHaveBeenCalled();
  });
});
