import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn((channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    }),
  },
}));

const { callerCheck, handleFor, handleFrameFor } = await import("./callers");

// Stand-in frames, told apart by object identity only.
const boardFrame = { name: "board" } as unknown as WebFrameMain;
const widgetFrame = { name: "widget" } as unknown as WebFrameMain;
const hostPageFrame = { name: "host page" } as unknown as WebFrameMain;
const strayFrame = { name: "stray" } as unknown as WebFrameMain;

const check = callerCheck({
  isBoard: (f) => f === boardFrame,
  microappOf: (f) => (f === widgetFrame ? "sessions-probe" : f === hostPageFrame ? "session-probe" : undefined),
  isSettings: () => false,
  isTasks: () => false,
  isTransport: () => false,
});

const call = (channel: string, senderFrame: WebFrameMain | null, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!({ senderFrame } as IpcMainInvokeEvent, ...args));

beforeEach(() => {
  handlers.clear();
});

describe("callers", () => {
  it("a board channel called from a microapp's frame is refused and its function never runs", async () => {
    const fn = vi.fn(() => "ran");
    handleFor("board", "test:board", check, fn);
    await expect(call("test:board", widgetFrame)).rejects.toThrow();
    await expect(call("test:board", strayFrame)).rejects.toThrow();
    expect(fn).not.toHaveBeenCalled();
    await expect(call("test:board", boardFrame)).resolves.toBe("ran");
  });

  it("a microapp channel called from the board's frame is refused", async () => {
    const fn = vi.fn(() => "ran");
    handleFor("microapp", "test:microapp", check, fn);
    await expect(call("test:microapp", boardFrame)).rejects.toThrow();
    expect(fn).not.toHaveBeenCalled();
  });

  it("a call with no sending frame is refused", async () => {
    const board = vi.fn(() => "ran");
    const microapp = vi.fn(() => "ran");
    handleFor("board", "test:board", check, board);
    handleFor("microapp", "test:microapp", check, microapp);
    await expect(call("test:board", null)).rejects.toThrow();
    await expect(call("test:microapp", null)).rejects.toThrow();
    expect(board).not.toHaveBeenCalled();
    expect(microapp).not.toHaveBeenCalled();
  });

  it("a host page's frame is its microapp's caller, like any frame of the microapp", async () => {
    expect(check.of(hostPageFrame)).toEqual({ kind: "microapp", id: "session-probe" });
    handleFor("microapp", "test:microapp", check, (caller) => caller.id);
    await expect(call("test:microapp", hostPageFrame)).resolves.toBe("session-probe");
    const board = vi.fn(() => "ran");
    handleFor("board", "test:board", check, board);
    await expect(call("test:board", hostPageFrame)).rejects.toThrow("This call is not allowed from this page.");
    expect(board).not.toHaveBeenCalled();
  });

  it("a microapp caller is handed the id the check gave, never one from the arguments", async () => {
    const seen: unknown[] = [];
    handleFor("microapp", "test:microapp", check, (caller, ...args) => {
      seen.push(caller, args);
      return caller.id;
    });
    await expect(call("test:microapp", widgetFrame, { id: "intruder" }, "intruder")).resolves.toBe("sessions-probe");
    expect(seen).toEqual([{ kind: "microapp", id: "sessions-probe" }, [{ id: "intruder" }, "intruder"]]);
  });

  it("a transport frame is named { kind: \"transport\" }, and only that frame", () => {
    const transportFrame = { name: "transport" } as unknown as WebFrameMain;
    const withTransport = callerCheck({
      isBoard: (f) => f === boardFrame,
      microappOf: (f) => (f === widgetFrame ? "sessions-probe" : undefined),
      isSettings: () => false,
      isTasks: () => false,
      isTransport: (f) => f === transportFrame,
    });
    expect(withTransport.of(transportFrame)).toEqual({ kind: "transport" });
    expect(withTransport.of(boardFrame)).toEqual({ kind: "board" });
    expect(withTransport.of(strayFrame)).toBeNull();
    expect(check.of(transportFrame)).toBeNull();
  });

  it("a frame-passing call hands its function the frame that passed the check, and a refused caller never runs it", async () => {
    const seen: unknown[] = [];
    handleFrameFor("microapp", "test:frame", check, (caller, frame, ...args) => {
      seen.push(caller, frame, args);
      return "ran";
    });
    await expect(call("test:frame", widgetFrame, "a")).resolves.toBe("ran");
    expect(seen).toEqual([{ kind: "microapp", id: "sessions-probe" }, widgetFrame, ["a"]]);
    expect(seen[1]).toBe(widgetFrame);

    const refused = vi.fn(() => "ran");
    handleFrameFor("microapp", "test:frame-refused", check, refused);
    await expect(call("test:frame-refused", boardFrame)).rejects.toThrow("This call is not allowed from this page.");
    await expect(call("test:frame-refused", strayFrame)).rejects.toThrow("This call is not allowed from this page.");
    await expect(call("test:frame-refused", null)).rejects.toThrow("This call is not allowed from this page.");
    expect(refused).not.toHaveBeenCalled();
  });
});
