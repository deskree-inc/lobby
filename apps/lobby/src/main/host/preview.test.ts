import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";
import { createPreviews, PREVIEW_MAX } from "./preview";

class FakeWindow extends EventEmitter {
  destroyed = false;
  contents = Object.assign(new EventEmitter(), {
    loadURL: vi.fn(async (_url: string) => undefined),
    setWindowOpenHandler: vi.fn(),
    session: { setPermissionRequestHandler: vi.fn() },
  });
  get webContents() { return this.contents; }
  isDestroyed() { return this.destroyed; }
  close() {
    this.destroyed = true;
    this.emit("closed");
  }
}

function setup() {
  const made: { window: FakeWindow; title: string; partition: string }[] = [];
  const previews = createPreviews({
    allowed: (id, port) => id === "bake-off" && (port === 5173 || port === 5174),
    nameOf: (id) => `Made-up ${id}`,
    makeWindow: ({ title, partition }) => {
      const window = new FakeWindow();
      made.push({ window, title, partition });
      return window as unknown as BrowserWindow;
    },
  });
  return { previews, made };
}

describe("preview windows (ADR 0068)", () => {
  it("opens the declared port's address in a window of its own session, titled with the microapp's name", () => {
    const { previews, made } = setup();
    expect(previews.open("bake-off", 5173, "/about?x=1")).toEqual({ ok: true });
    expect(made[0]!.title).toBe("Made-up bake-off · preview of port 5173");
    expect(made[0]!.partition).toBe("preview-bake-off");
    expect(made[0]!.window.contents.loadURL).toHaveBeenCalledWith("http://127.0.0.1:5173/about?x=1");
    expect(made[0]!.window.contents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });
    // Navigation stays on that address; the page's own title never replaces Lobby's.
    const leave = { url: "https://example.com/", preventDefault: vi.fn() };
    made[0]!.window.contents.emit("will-frame-navigate", leave);
    expect(leave.preventDefault).toHaveBeenCalled();
    const stay = { url: "http://127.0.0.1:5173/next", preventDefault: vi.fn() };
    made[0]!.window.contents.emit("will-frame-navigate", stay);
    expect(stay.preventDefault).not.toHaveBeenCalled();
    const other = { url: "http://127.0.0.1:5174/", preventDefault: vi.fn() };
    made[0]!.window.contents.emit("will-frame-navigate", other);
    expect(other.preventDefault).toHaveBeenCalled();
    const title = { preventDefault: vi.fn() };
    made[0]!.window.emit("page-title-updated", title);
    expect(title.preventDefault).toHaveBeenCalled();
  });

  it("refuses a port not declared or switched off, a bad path, and a fifth window; closeAll closes them", () => {
    const { previews, made } = setup();
    expect(previews.open("bake-off", 3000, "/").ok).toBe(false);
    expect(previews.open("other", 5173, "/").ok).toBe(false);
    expect(previews.open("bake-off", "5173", "/").ok).toBe(false);
    for (const path of ["about", "//evil.example.com/", "/\\x", 7]) expect(previews.open("bake-off", 5173, path).ok, String(path)).toBe(false);
    expect(made).toHaveLength(0);
    for (let i = 0; i < PREVIEW_MAX; i++) expect(previews.open("bake-off", 5174, undefined).ok).toBe(true);
    expect(previews.open("bake-off", 5174, undefined).ok).toBe(false);
    made[0]!.window.close();
    expect(previews.open("bake-off", 5174, undefined).ok).toBe(true);
    previews.closeAll("bake-off");
    expect(made.every((m) => m.window.destroyed)).toBe(true);
  });
});
