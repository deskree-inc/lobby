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
}

const windows: FakeWindow[] = [];

class FakeWindow extends EventEmitter {
  contentView = new FakeContentView();
  webContents = { setWindowOpenHandler: vi.fn() };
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
  protocol: {},
}));

const { createSurfaces } = await import("./surfaces");
const { FULL_PAGE_HEADER } = await import("./scheme");

const keepsState = { id: "keeps-state", name: "Keeps state", version: "1.0.0", description: "", page: "page.html", permissions: [], dir: "keeps-state" } as Microapp;
const registry: MicroappRegistry = { list: () => [keepsState], get: (id) => (id === keepsState.id ? keepsState : undefined) };

function setup(quiet = false) {
  const window = new FakeWindow();
  const run = vi.fn(async () => ({ ok: true as const, value: null }));
  const host = createSurfaces({ window: window as never, registry, headerHeight: 44, run, quiet });
  return { window, run, host };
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
  it("the menu of an inside microapp offers Open in its own window and Close, and each runs its command", async () => {
    const { window, run, host } = setup();
    host.popUpMenu();
    expect(built.some((m) => labels(m.template).includes("Close"))).toBe(false);

    await host.open("keeps-state", "inside");
    host.popUpMenu();
    const menu = built.at(-1)!;
    expect(menu.template.map((i) => i.label)).toEqual(["Open in its own window", "Close"]);
    expect(menu.popup).toHaveBeenCalledWith({ window });

    click(menu.template[0]);
    expect(run).toHaveBeenLastCalledWith("open_microapp", { id: "keeps-state", where: "outside" });
    click(menu.template[1]);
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

  it("a full page's view and its outside window are sandboxed with no Node, and both deny new windows", async () => {
    const { window, host } = setup();
    await host.open("keeps-state", "inside");
    const view = window.contentView.children[0]!;
    const prefs = view.options.webPreferences as Record<string, unknown>;
    expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(String(prefs.preload)).toMatch(/preload\/lobby\.js$/);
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
