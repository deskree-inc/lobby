import { EventEmitter } from "node:events";
import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Microapp } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";

// Stand-ins for the parts of Electron a host page uses, as background.test.ts makes them. A view records every one
// made, and each registered channel's handler is kept so a test can send a call from a chosen frame.
let nextId = 1;
const views: FakeView[] = [];
const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();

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
  commit(token: string, code = 200): void {
    this.mainFrame.frameToken = token;
    this.emit("did-frame-navigate", {}, "lobby-app://m-session-probe/_lobby/host.html", code, "OK", true, 1, 1);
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
  ipcMain: {
    handle: vi.fn((channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    }),
  },
}));

const { createHostPages, handleHostCalls } = await import("./host-page");
const { callerCheck } = await import("./callers");

const sessionProbe = { id: "session-probe", name: "Session probe", version: "1.0.0", description: "", page: "page.html", permissions: [],
  declared: ["shared-sessions"], dir: "session-probe" } as Microapp;
const pageOnly = { id: "page-only", name: "Page only", version: "1.0.0", description: "", page: "page.html", permissions: [],
  dir: "page-only" } as Microapp;
const registry: MicroappRegistry = { list: () => [sessionProbe, pageOnly], get: (id) => [sessionProbe, pageOnly].find((m) => m.id === id) };

const PRELOAD = "/app/out/preload/lobby.js";
const SESSION = "a".repeat(32);
const OTHER = "b".repeat(32);
const NOT_STARTED = { ok: false, reason: "This microapp's host.js could not start." };
const CRASHED = "This microapp's host.js stopped unexpectedly, so the session ended.";
const REMOVED = "This microapp was removed, so the session ended.";
const NOT_ALLOWED = "This call is not allowed from this page.";
const frame = (frameTreeNodeId: number, frameToken: string) => ({ frameTreeNodeId, frameToken }) as unknown as WebFrameMain;

// The host pages, with the host-only calls registered behind a caller check that knows only them.
function setup() {
  const pages = createHostPages({ registry, preload: PRELOAD, loadTimeoutMs: 10_000 });
  const check = callerCheck({ isBoard: () => false, microappOf: (f) => pages.microappOf(f), isSettings: () => false, isTasks: () => false,
    isTransport: () => false });
  handleHostCalls(check, pages);
  const gone: [string, string][] = [];
  pages.onGone((session, reason) => gone.push([session, reason]));
  return { pages, gone };
}

// The host page's start signal, sent from a frame.
const signal = (from: WebFrameMain, ok: unknown) =>
  Promise.resolve().then(() => handlers.get("lobby:host-started")!({ senderFrame: from } as IpcMainInvokeEvent, ok));

// What a promise has settled to so far, read after the pending callbacks have run.
async function settled<T>(promise: Promise<T>): Promise<{ value: T } | "pending"> {
  let out: { value: T } | "pending" = "pending";
  void promise.then((value) => { out = { value }; });
  await vi.advanceTimersByTimeAsync(0);
  return out;
}

// A page started for a session, committed and signalled as having run.
async function running(pages: ReturnType<typeof setup>["pages"], session = SESSION) {
  const started = pages.start("session-probe", session);
  const contents = views.at(-1)!.webContents;
  contents.commit("first");
  const main = frame(contents.mainFrame.frameTreeNodeId, "first");
  await signal(main, true);
  expect(await settled(started)).toEqual({ value: { ok: true } });
  return { contents, main };
}

beforeEach(() => {
  vi.useFakeTimers();
  views.length = 0;
  handlers.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("host pages", () => {
  it("start loads the fixed host document for the microapp and resolves when host.js has run", async () => {
    const { pages } = setup();
    const started = pages.start("session-probe", SESSION);
    expect(views).toHaveLength(1);
    const contents = views[0]!.webContents;
    expect(contents.loadURL).toHaveBeenCalledWith("lobby-app://m-session-probe/_lobby/host.html");
    contents.commit("first");
    expect(await settled(started)).toBe("pending");

    // The signal counts only from the page's own recorded frame.
    const node = contents.mainFrame.frameTreeNodeId;
    await expect(signal(frame(node + 1, "first"), true)).rejects.toThrow(NOT_ALLOWED);
    await expect(signal(frame(node, "second"), true)).rejects.toThrow(NOT_ALLOWED);
    expect(await settled(started)).toBe("pending");

    await signal(frame(node, "first"), true);
    expect(await settled(started)).toEqual({ value: { ok: true } });
    expect(vi.getTimerCount()).toBe(0);
    expect(contents.isDestroyed()).toBe(false);
    expect(pages.processes()).toEqual(new Map([[contents.getOSProcessId(), "session-probe"]]));
    expect(pages.frames()).toEqual([frame(node, "first")]);

    // Once it has started, a second signal changes nothing.
    await signal(frame(node, "first"), false);
    expect(contents.isDestroyed()).toBe(false);

    // A second page for the same session is refused and makes no view.
    expect(await settled(pages.start("session-probe", SESSION))).toEqual({ value: NOT_STARTED });
    expect(views).toHaveLength(1);
  });

  it("a host.js that throws refuses the start and leaves no view", async () => {
    const { pages, gone } = setup();
    const started = pages.start("session-probe", SESSION);
    const contents = views[0]!.webContents;
    contents.commit("first");
    const main = frame(contents.mainFrame.frameTreeNodeId, "first");
    await signal(main, false);
    expect(await settled(started)).toEqual({ value: NOT_STARTED });
    expect(contents.isDestroyed()).toBe(true);
    expect(pages.microappOf(main)).toBeUndefined();
    expect(pages.sessionOf(main)).toBeUndefined();
    expect(pages.processes()).toEqual(new Map());
    expect(vi.getTimerCount()).toBe(0);
    expect(gone).toEqual([]);

    // A host.js that is missing is reported the same way by the page. A page that fails to load, or whose document
    // is not served whole, never signals at all, and is refused as well.
    const failed = pages.start("session-probe", OTHER);
    views[1]!.webContents.emit("did-fail-load", {}, -6, "ERR_FILE_NOT_FOUND", "lobby-app://m-session-probe/_lobby/host.html", true);
    expect(await settled(failed)).toEqual({ value: NOT_STARTED });
    expect(views[1]!.webContents.isDestroyed()).toBe(true);
    const notFound = pages.start("session-probe", OTHER);
    views[2]!.webContents.commit("first", 404);
    expect(await settled(notFound)).toEqual({ value: NOT_STARTED });
    expect(views[2]!.webContents.isDestroyed()).toBe(true);
    expect(pages.processes()).toEqual(new Map());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a host.js that never finishes loading is refused after loadTimeoutMs", async () => {
    const { pages, gone } = setup();
    const started = pages.start("session-probe", SESSION);
    const contents = views[0]!.webContents;
    contents.commit("first");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(await settled(started)).toBe("pending");
    expect(contents.isDestroyed()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(started)).toEqual({ value: NOT_STARTED });
    expect(contents.isDestroyed()).toBe(true);
    expect(pages.processes()).toEqual(new Map());
    expect(vi.getTimerCount()).toBe(0);
    // A signal that comes after it changes nothing.
    await expect(signal(frame(contents.mainFrame.frameTreeNodeId, "first"), true)).rejects.toThrow(NOT_ALLOWED);
    expect(gone).toEqual([]);
  });

  it("stop destroys the view, and a second stop does nothing", async () => {
    const { pages, gone } = setup();
    const { contents, main } = await running(pages);
    pages.stop(SESSION);
    expect(contents.isDestroyed()).toBe(true);
    expect(pages.microappOf(main)).toBeUndefined();
    expect(pages.processes()).toEqual(new Map());
    expect(pages.frames()).toEqual([]);
    expect(() => pages.stop(SESSION)).not.toThrow();
    expect(() => pages.stop(OTHER)).not.toThrow();
    expect(gone).toEqual([]);

    // A stop while the start still waits refuses it.
    const waiting = pages.start("session-probe", OTHER);
    pages.stop(OTHER);
    expect(await settled(waiting)).toEqual({ value: NOT_STARTED });
    expect(views[1]!.webContents.isDestroyed()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(gone).toEqual([]);
  });

  it("a crash ends the session", async () => {
    const { pages, gone } = setup();
    const { contents, main } = await running(pages);
    contents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
    expect(contents.isDestroyed()).toBe(true);
    expect(gone).toEqual([[SESSION, CRASHED]]);
    expect(pages.sessionOf(main)).toBeUndefined();
    expect(pages.processes()).toEqual(new Map());
    // A stop for it afterwards does nothing.
    pages.stop(SESSION);
    expect(gone).toEqual([[SESSION, CRASHED]]);

    // A crash before host.js has run refuses the start instead.
    const waiting = pages.start("session-probe", OTHER);
    views[1]!.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
    expect(await settled(waiting)).toEqual({ value: NOT_STARTED });
    expect(gone).toEqual([[SESSION, CRASHED]]);
  });

  it("a host.js that tries to leave its site has stopped, and its session ends", async () => {
    const { pages, gone } = setup();
    const { contents } = await running(pages);
    contents.emit("did-fail-load", {}, -33, "ERR_NETWORK_ACCESS_REVOKED", "https://outside.example.com/", false);
    contents.emit("did-fail-load", {}, -3, "ERR_ABORTED", "https://outside.example.com/", true);
    expect(gone).toEqual([]);
    contents.emit("did-fail-load", {}, -33, "ERR_NETWORK_ACCESS_REVOKED", "https://outside.example.com/", true);
    expect(contents.isDestroyed()).toBe(true);
    expect(gone).toEqual([[SESSION, CRASHED]]);
  });

  it("the web preferences are a background page's, with the host argument and timers not slowed while hidden", () => {
    const { pages } = setup();
    void pages.start("session-probe", SESSION);
    const view = views[0]!;
    const prefs = view.options.webPreferences as Record<string, unknown>;
    expect(prefs).toEqual({ preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false, additionalArguments: ["--lobby-surface=host"], backgroundThrottling: false });
    expect(prefs).not.toHaveProperty("nodeIntegrationInSubFrames");
    expect(prefs).not.toHaveProperty("partition");
    expect(view.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });
    // The guard holds every frame to the page's own site.
    expect(view.webContents.listenerCount("will-frame-navigate")).toBe(1);
  });

  it("a host page's frame is its microapp's caller, and sessionOf knows only that frame", async () => {
    const { pages } = setup();
    const { contents, main } = await running(pages);
    const node = main.frameTreeNodeId;
    expect(pages.microappOf(main)).toBe("session-probe");
    expect(pages.sessionOf(main)).toBe(SESSION);
    const check = callerCheck({ isBoard: () => false, microappOf: (f) => pages.microappOf(f), isSettings: () => false, isTasks: () => false,
      isTransport: () => false });
    expect(check.of(main)).toEqual({ kind: "microapp", id: "session-probe" });

    // Any other frame, a later document in the same one, no frame, and a frame that is gone.
    for (const other of [frame(node + 1, "first"), frame(node, "second"), null]) {
      expect(pages.microappOf(other)).toBeUndefined();
      expect(pages.sessionOf(other)).toBeUndefined();
    }
    const vanished = { get frameTreeNodeId(): number { throw new Error("gone"); }, frameToken: "first" } as unknown as WebFrameMain;
    expect(pages.microappOf(vanished)).toBeUndefined();
    expect(pages.sessionOf(vanished)).toBeUndefined();

    // A later document is never recorded over the first.
    contents.commit("second");
    expect(pages.microappOf(frame(node, "second"))).toBeUndefined();
    expect(pages.microappOf(main)).toBe("session-probe");
  });

  it("removing a microapp destroys its host page and reports the session gone", async () => {
    const { pages, gone } = setup();
    const { contents, main } = await running(pages);
    pages.removed("page-only");
    expect(contents.isDestroyed()).toBe(false);
    expect(gone).toEqual([]);
    pages.removed("session-probe");
    expect(contents.isDestroyed()).toBe(true);
    expect(gone).toEqual([[SESSION, REMOVED]]);
    expect(pages.microappOf(main)).toBeUndefined();
    expect(pages.processes()).toEqual(new Map());
  });

  it("a microapp that does not declare shared sessions is refused and leaves no view", async () => {
    const { pages } = setup();
    expect(await settled(pages.start("page-only", SESSION))).toEqual({ value: NOT_STARTED });
    expect(await settled(pages.start("not-installed", SESSION))).toEqual({ value: NOT_STARTED });
    expect(views).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(pages.processes()).toEqual(new Map());
  });
});
