import { EventEmitter } from "node:events";
import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newSessionKey, sealer } from "../sessions/seal";
import type { Signal } from "./transport";

// Stand-ins for the parts of Electron the transport uses, as background.test.ts makes them. A view records every one
// made, and every handler registered is kept by channel.
let nextId = 1;
const views: FakeView[] = [];
const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
// Every call made to the page, by the contents or by its main frame.
const sent: { channel: string; args: unknown[] }[] = [];

class FakeContents extends EventEmitter {
  id = nextId++;
  destroyed = false;
  mainFrame = {
    frameTreeNodeId: 100 + this.id,
    frameToken: "first",
    send: vi.fn((channel: string, ...args: unknown[]) => { sent.push({ channel, args }); }),
  };
  send = vi.fn((channel: string, ...args: unknown[]) => { sent.push({ channel, args }); });
  loadURL = vi.fn(async () => undefined);
  setWindowOpenHandler = vi.fn();
  close(): void {
    this.destroyed = true;
    this.emit("destroyed");
  }
  isDestroyed(): boolean { return this.destroyed; }
  // A commit of the main frame, as Electron reports it.
  commit(token: string, url = "lobby-app://transport/"): void {
    this.mainFrame.frameToken = token;
    this.emit("did-frame-navigate", {}, url, 200, "OK", true, 1, 1);
  }
}

class FakeView {
  constructor(public options: Record<string, unknown> = {}) {
    views.push(this);
  }
  webContents = new FakeContents();
}

vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn((channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    }),
  },
  WebContentsView: FakeView,
}));

const { CLOSE_BOUND_MS, createTransport } = await import("./transport");
const { callerCheck, handleFor } = await import("./callers");

const PRELOAD = "/app/out/preload/transport.js";
const SESSION = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";
const OFFER: Signal = { t: "offer", sdp: "v=0 offer" };
const ANSWER: Signal = { t: "answer", sdp: "v=0 answer" };
const CANDIDATE: Signal = { t: "candidate", candidate: "candidate:1 1 udp 1 192.0.2.1 9 typ host", mid: "0", index: 0 };
const TRANSPORT_CHANNELS = ["transport:ready", "transport:on-signal", "transport:on-data", "transport:on-state"];

const frame = (frameTreeNodeId: number, frameToken: string) => ({ frameTreeNodeId, frameToken }) as unknown as WebFrameMain;
const call = (channel: string, senderFrame: WebFrameMain | null, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!({ senderFrame } as IpcMainInvokeEvent, ...args));

function setup(discovery: () => string | undefined = () => "") {
  const transport = createTransport({ preload: PRELOAD, discovery });
  const events = { signal: vi.fn(), data: vi.fn(), state: vi.fn() };
  transport.on(events);
  return { transport, events };
}

// The page loaded and committed: its recorded frame, which then says it is ready.
async function load(view: FakeView): Promise<WebFrameMain> {
  view.webContents.commit("first");
  const page = frame(view.webContents.mainFrame.frameTreeNodeId, "first");
  await call("transport:ready", page);
  return page;
}

beforeEach(() => {
  vi.useRealTimers();
  views.length = 0;
  handlers.clear();
  sent.length = 0;
});

describe("transport", () => {
  it("no page exists before the first connect, and none after the last close", async () => {
    const { transport, events } = setup();
    expect(views).toHaveLength(0);
    // Nothing that is not a connect makes a page.
    transport.signal(SESSION, 1, OFFER);
    expect(transport.send(SESSION, 1, "reliable", new Uint8Array([1]))).toBe(false);
    transport.close(SESSION);
    expect(views).toHaveLength(0);

    transport.connect(SESSION, 1, "caller");
    expect(views).toHaveLength(1);
    const view = views[0]!;
    expect(view.options.webPreferences).toEqual({ preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(view.webContents.loadURL).toHaveBeenCalledWith("lobby-app://transport/");
    expect(view.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });

    // One page holds every peer of every session.
    transport.connect(SESSION, 2, "caller");
    transport.connect(OTHER, 0, "callee");
    expect(views).toHaveLength(1);
    const page = await load(view);
    transport.close(SESSION, 1);
    transport.close(SESSION);
    expect(view.webContents.isDestroyed()).toBe(false);
    // A peer the page reports gone is the last: the page goes with it, and nothing is reported for the closes.
    await call("transport:on-state", page, OTHER, 0, "failed");
    expect(view.webContents.isDestroyed()).toBe(true);
    expect(events.state.mock.calls).toEqual([[OTHER, 0, "failed"]]);

    // A later connect makes a new one, and a local close of its last peer ends it once the page has had its bound.
    vi.useFakeTimers();
    transport.connect(SESSION, 1, "callee");
    expect(views).toHaveLength(2);
    transport.close(SESSION, 1);
    vi.advanceTimersByTime(CLOSE_BOUND_MS);
    expect(views[1]!.webContents.isDestroyed()).toBe(true);
    vi.useRealTimers();

    // A page whose process goes away fails every peer it held, and the next connect makes a fresh one.
    transport.connect(SESSION, 1, "caller");
    transport.connect(OTHER, 3, "callee");
    views[2]!.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    expect(views[2]!.webContents.isDestroyed()).toBe(true);
    expect(events.state.mock.calls.slice(1)).toEqual([[SESSION, 1, "failed"], [OTHER, 3, "failed"]]);
    expect(transport.send(SESSION, 1, "reliable", new Uint8Array([1]))).toBe(false);
    transport.connect(SESSION, 1, "caller");
    expect(views).toHaveLength(4);
  });

  it("a page whose process dies after its view is torn down fails every peer it held and throws nothing", async () => {
    const { transport, events } = setup();
    transport.connect(SESSION, 1, "caller");
    transport.connect(OTHER, 2, "callee");
    const view = views[0]!;
    await load(view);
    const contents = view.webContents;
    // The view no longer has its contents, as Electron leaves it once the view is gone, and then the process goes.
    (view as unknown as { webContents: FakeContents | undefined }).webContents = undefined;
    expect(() => contents.emit("render-process-gone", {}, { reason: "crashed" })).not.toThrow();
    expect(events.state.mock.calls).toEqual([[SESSION, 1, "failed"], [OTHER, 2, "failed"]]);
    // So does its destroyed event, which comes after, and reports nothing again.
    expect(() => contents.close()).not.toThrow();
    expect(events.state).toHaveBeenCalledTimes(2);
    expect(transport.send(SESSION, 1, "reliable", new Uint8Array([1]))).toBe(false);
    // Nothing more is handed to it, and the next connect makes a fresh page.
    expect(() => transport.signal(SESSION, 1, OFFER)).not.toThrow();
    transport.connect(SESSION, 1, "caller");
    expect(views).toHaveLength(2);
  });

  it("the last close gives the old page a bound to tell the other end, and it is no page of this transport's meanwhile", async () => {
    vi.useFakeTimers();
    const { transport, events } = setup();
    transport.connect(SESSION, 1, "caller");
    const old = views[0]!;
    const page = await load(old);
    await call("transport:on-state", page, SESSION, 1, "direct");
    sent.length = 0;

    // The close is delivered, and the old contents stay open so the page can send it on.
    transport.close(SESSION);
    expect(sent).toEqual([{ channel: "transport:close", args: [SESSION] }]);
    expect(old.webContents.isDestroyed()).toBe(false);
    // Nothing more is handed to it, and its own calls are refused, so nothing it says is reported.
    expect(transport.send(SESSION, 1, "reliable", new Uint8Array([1]))).toBe(false);
    transport.signal(SESSION, 1, CANDIDATE);
    await expect(call("transport:on-state", page, SESSION, 1, "closed")).rejects.toThrow("This call is not allowed from this page.");
    expect(sent).toHaveLength(1);

    // A connect while it waits makes a new page and never reuses the old one.
    transport.connect(SESSION, 2, "callee");
    expect(views).toHaveLength(2);
    const fresh = views[1]!;
    // The old page's process going while it waits reports nothing and leaves the new page alone.
    old.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    old.webContents.emit("destroyed");
    expect(fresh.webContents.isDestroyed()).toBe(false);

    // The page never answers, and its contents are closed when the bound runs out, not before.
    vi.advanceTimersByTime(CLOSE_BOUND_MS - 1);
    expect(old.webContents.isDestroyed()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(old.webContents.isDestroyed()).toBe(true);
    expect(fresh.webContents.isDestroyed()).toBe(false);
    // The end that closed reported nothing for its close.
    expect(events.state.mock.calls).toEqual([[SESSION, 1, "direct"]]);
    vi.useRealTimers();
  });

  it("the page is a transport caller and every other channel refuses it", async () => {
    const { transport, events } = setup();
    transport.connect(SESSION, 1, "caller");
    const view = views[0]!;
    const page = await load(view);
    const recorded = (f: WebFrameMain) => f.frameTreeNodeId === view.webContents.mainFrame.frameTreeNodeId && f.frameToken === "first";
    const check = callerCheck({ isBoard: () => false, microappOf: () => undefined, isSettings: () => false, isTasks: () => false,
      isTransport: recorded });
    expect(check.of(page)).toEqual({ kind: "transport" });

    const ran = vi.fn(() => "ran");
    handleFor("board", "test:board", check, ran);
    handleFor("microapp", "test:microapp", check, ran);
    handleFor("settings", "test:settings", check, ran);
    for (const channel of ["test:board", "test:microapp", "test:settings"]) {
      await expect(call(channel, page), channel).rejects.toThrow("This call is not allowed from this page.");
    }
    expect(ran).not.toHaveBeenCalled();

    // Its own channels answer it.
    await call("transport:on-signal", page, SESSION, 1, OFFER);
    expect(events.signal.mock.calls).toEqual([[SESSION, 1, OFFER]]);
  });

  it("a microapp's page calling a transport channel is refused", async () => {
    const { transport, events } = setup();
    transport.connect(SESSION, 1, "caller");
    const view = views[0]!;
    const node = view.webContents.mainFrame.frameTreeNodeId;
    // Before the page has committed, not even its own frame is a caller.
    await expect(call("transport:ready", frame(node, "first"))).rejects.toThrow("This call is not allowed from this page.");
    view.webContents.commit("first");

    const registered = [...handlers.keys()].filter((c) => c.startsWith("transport:")).sort();
    expect(registered).toEqual([...TRANSPORT_CHANNELS].sort());
    const args: Record<string, unknown[]> = {
      "transport:ready": [],
      "transport:on-signal": [SESSION, 1, OFFER],
      "transport:on-data": [SESSION, 1, "reliable", new Uint8Array([1, 2])],
      "transport:on-state": [SESSION, 1, "failed"],
    };
    // A microapp's widget, the page's own place with a later document, and no frame at all.
    for (const stranger of [frame(node + 1, "first"), frame(node, "second"), null]) {
      for (const channel of registered) {
        await expect(call(channel, stranger, ...args[channel]!), channel).rejects.toThrow("This call is not allowed from this page.");
      }
    }
    for (const fn of [events.signal, events.data, events.state]) expect(fn).not.toHaveBeenCalled();
    // The refused ready released nothing held.
    expect(sent).toEqual([]);
    expect(view.webContents.isDestroyed()).toBe(false);
  });

  it("the transport page never receives the key or plain text", async () => {
    const key = newSessionKey();
    const plain = new TextEncoder().encode("a plain message of the session that no page of Lobby's may ever see");
    const seal = await sealer(key, { session: SESSION, kind: "reliable", from: 0, to: 1, fresh: new Uint8Array(16).fill(7) });
    const sealed = await seal.seal(plain);
    const back = await seal.seal(plain);

    const { transport, events } = setup(() => "the discovery address");
    transport.connect(SESSION, 1, "caller");
    // Held until the page is ready, then delivered in order.
    transport.signal(SESSION, 1, ANSWER);
    expect(sent).toEqual([]);
    const page = await load(views[0]!);
    expect(sent.map((s) => s.channel)).toEqual(["transport:connect", "transport:signal"]);

    await call("transport:on-signal", page, SESSION, 1, OFFER);
    await call("transport:on-signal", page, SESSION, 1, CANDIDATE);
    transport.signal(SESSION, 1, CANDIDATE);
    expect(transport.send(SESSION, 1, "reliable", sealed)).toBe(false);
    await call("transport:on-state", page, SESSION, 1, "direct");
    expect(transport.send(SESSION, 1, "reliable", sealed)).toBe(true);
    expect(transport.send(SESSION, 1, "fast", sealed)).toBe(true);
    await call("transport:on-data", page, SESSION, 1, "reliable", back);
    transport.close(SESSION);

    expect(events.signal.mock.calls).toEqual([[SESSION, 1, OFFER], [SESSION, 1, CANDIDATE]]);
    expect(events.data.mock.calls).toEqual([[SESSION, 1, "reliable", back]]);
    expect(events.state.mock.calls).toEqual([[SESSION, 1, "direct"]]);
    expect(sent.map((s) => s.channel)).toEqual(["transport:connect", "transport:signal", "transport:signal", "transport:send",
      "transport:send", "transport:close"]);
    expect(views[0]!.webContents.send).not.toHaveBeenCalled();

    // Each value is one of the few that may cross: a session id, a participant, which end, a kind, a signal, the
    // discovery address, or the sealed bytes given to send.
    const allowed = (v: unknown) => v === SESSION || v === 1 || v === "caller" || v === "reliable" || v === "fast"
      || v === "the discovery address" || [OFFER, ANSWER, CANDIDATE].includes(v as Signal) || v === sealed;
    const values = sent.flatMap((s) => s.args);
    for (const v of values) expect(allowed(v), JSON.stringify(v)).toBe(true);

    // And none holds the key's bytes or the plain message's as a run of bytes, however it is read.
    const bytesOf = (v: unknown): Uint8Array => (v instanceof Uint8Array ? v : new TextEncoder().encode(JSON.stringify(v)));
    const holds = (hay: Uint8Array, needle: Uint8Array) => Buffer.from(hay).includes(Buffer.from(needle));
    for (const v of values) {
      expect(holds(bytesOf(v), key.bytes)).toBe(false);
      expect(holds(bytesOf(v), plain)).toBe(false);
      expect(holds(bytesOf(v), new TextEncoder().encode(Buffer.from(key.bytes).toString("hex")))).toBe(false);
    }
  });

  it("send crosses nothing unless that peer is direct", async () => {
    const { transport } = setup();
    transport.connect(SESSION, 1, "caller");
    const page = await load(views[0]!);
    sent.length = 0;
    const bytes = new Uint8Array([1, 2, 3]);
    expect(transport.send(SESSION, 1, "reliable", bytes)).toBe(false);
    expect(transport.send(SESSION, 2, "reliable", bytes)).toBe(false);
    await call("transport:on-state", page, SESSION, 1, "direct");
    expect(transport.send(OTHER, 1, "reliable", bytes)).toBe(false);
    expect(transport.send(SESSION, 1, "other" as "fast", bytes)).toBe(false);
    expect(transport.send(SESSION, 1, "fast", [1, 2] as unknown as Uint8Array)).toBe(false);
    expect(sent).toEqual([]);
    expect(transport.send(SESSION, 1, "fast", bytes)).toBe(true);
    expect(sent).toEqual([{ channel: "transport:send", args: [SESSION, 1, "fast", bytes] }]);
  });

  it("what the page sends is checked, and anything malformed never reaches on()", async () => {
    const { transport, events } = setup();
    transport.connect(SESSION, 1, "caller");
    const page = await load(views[0]!);
    const long = "x".repeat(65_537);
    const badSignals: unknown[] = [
      null, "offer", [], { t: "offer" }, { t: "offer", sdp: 1 }, { t: "offer", sdp: "v=0", extra: 1 }, { t: "rollback", sdp: "" },
      { t: "offer", sdp: long }, { t: "candidate", candidate: "c", mid: "0" }, { t: "candidate", candidate: "c", mid: 0, index: 0 },
      { t: "candidate", candidate: "c", mid: null, index: -1 }, { t: "candidate", candidate: "c", mid: null, index: 1.5 },
      { t: "candidate", candidate: 7, mid: null, index: null },
    ];
    for (const s of badSignals) await call("transport:on-signal", page, SESSION, 1, s);
    // A peer this transport is not connecting to, in this session or another, and a session that is not a string.
    for (const [session, peer] of [[SESSION, 2], [OTHER, 1], [1, 1], [SESSION, "1"]] as const) {
      await call("transport:on-signal", page, session, peer, OFFER);
      await call("transport:on-data", page, session, peer, "reliable", new Uint8Array([1]));
      await call("transport:on-state", page, session, peer, "direct");
    }
    for (const [kind, bytes] of [["other", new Uint8Array([1])], ["fast", [1]], ["fast", "bytes"], ["reliable", new Uint8Array(65_537)]] as const) {
      await call("transport:on-data", page, SESSION, 1, kind, bytes);
    }
    await call("transport:on-state", page, SESSION, 1, "open");
    for (const fn of [events.signal, events.data, events.state]) expect(fn).not.toHaveBeenCalled();

    // A shape the other end sends that is not a signal is not passed to the page either.
    sent.length = 0;
    transport.signal(SESSION, 1, { t: "offer", sdp: "v=0", extra: 1 } as unknown as Signal);
    transport.signal(SESSION, 2, OFFER);
    expect(sent).toEqual([]);

    // A candidate with no place given is a signal.
    await call("transport:on-signal", page, SESSION, 1, { t: "candidate", candidate: "c", mid: null, index: null });
    expect(events.signal).toHaveBeenCalledTimes(1);
    // direct is reported once, however often the page says it.
    await call("transport:on-state", page, SESSION, 1, "direct");
    await call("transport:on-state", page, SESSION, 1, "direct");
    expect(events.state.mock.calls).toEqual([[SESSION, 1, "direct"]]);
  });

  it("signals held for a page that has not loaded are bounded for each peer", async () => {
    const { transport } = setup();
    transport.connect(SESSION, 1, "callee");
    transport.connect(SESSION, 2, "callee");
    // The other end keeps sending while the page loads: past 64 for one peer, the rest are dropped.
    for (let i = 0; i < 1_000; i += 1) transport.signal(SESSION, 1, CANDIDATE);
    transport.signal(SESSION, 2, OFFER);
    await load(views[0]!);
    const signals = sent.filter((s) => s.channel === "transport:signal");
    expect(signals.filter((s) => s.args[1] === 1)).toHaveLength(64);
    expect(signals.filter((s) => s.args[1] === 2)).toHaveLength(1);
    // Once the page is ready, nothing is held, so nothing is counted.
    for (let i = 0; i < 100; i += 1) transport.signal(SESSION, 1, CANDIDATE);
    expect(sent.filter((s) => s.channel === "transport:signal")).toHaveLength(165);
  });

  it("the page stays on its first transport document", () => {
    const { transport } = setup();
    transport.connect(SESSION, 1, "caller");
    const contents = views[0]!.webContents;
    const navigate = (isMainFrame: boolean) => {
      const event = { isMainFrame, preventDefault: vi.fn() };
      contents.emit("will-frame-navigate", event);
      return event.preventDefault.mock.calls.length > 0;
    };
    // A subframe never navigates; the main frame does only for its first load.
    expect(navigate(false)).toBe(true);
    expect(navigate(true)).toBe(false);
    // A document at another address is never recorded as the page.
    contents.commit("elsewhere", "lobby-app://m-other/page.html");
    expect(navigate(true)).toBe(false);
    contents.commit("first");
    expect(navigate(true)).toBe(true);
    for (const name of ["will-navigate", "will-redirect"]) expect(contents.listenerCount(name), name).toBe(1);
  });
});
