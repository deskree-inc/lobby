import type { WebFrameMain } from "electron";
import { describe, expect, it } from "vitest";
import type { Microapp } from "../microapps/manifest";
import { createEventBus, EVENT_RATE_PER_SECOND, type EventMessage } from "./events";
import { isJson } from "./library";

const app = (id: string, extra: Partial<Microapp> = {}): Microapp => ({
  id, name: id, version: "1.0.0", description: "", page: "index.html", permissions: [], dir: `microapps/${id}`, ...extra,
});

function setup() {
  const apps = [
    app("notes", { events: ["note-added", "note-closed"] }),
    app("desk", { uses: [{ microapp: "notes", tools: [], events: ["note-added"] }] }),
    app("radio", { uses: [{ microapp: "notes", tools: ["list_notes"] }] }),           // tools only: hears nothing
    app("off", { uses: [{ microapp: "notes", tools: [], events: ["note-added"] }] }),  // its switch is off
  ];
  const granted = new Set(["desk:notes", "radio:notes"]);
  const frames = ["notes", "notes", "desk", "radio", "off", undefined].map((id, n) => ({ id, n, sent: [] as EventMessage[] }));
  let now = 1_000;
  const bus = createEventBus({
    manifests: () => apps,
    manifestOf: (id) => apps.find((a) => a.id === id),
    grantedUse: (id, other) => granted.has(`${id}:${other}`),
    frames: () => frames as unknown as WebFrameMain[],
    microappOf: (frame) => (frame as unknown as { id?: string }).id,
    send: (frame, message) => (frame as unknown as { sent: EventMessage[] }).sent.push(message),
    isJson,
    now: () => now,
  });
  const heard = () => frames.map((f) => f.sent.length);
  return { bus, frames, granted, heard, tick: (ms: number) => { now += ms; } };
}

describe("events between microapps", () => {
  it("an event reaches the publisher's own frames and each app that names it under uses with its switch on", () => {
    const { bus, frames, heard } = setup();
    expect(bus.publish("notes", "note-added", { id: 1 })).toEqual({ ok: true });
    expect(heard()).toEqual([1, 1, 1, 0, 0, 0]);
    expect(frames[2]!.sent[0]).toEqual({ from: "notes", event: "note-added", data: { id: 1 } });
  });

  it("an event the listener does not name is not sent to it, and a switch turned off stops it at once", () => {
    const { bus, granted, heard } = setup();
    bus.publish("notes", "note-closed", null);
    expect(heard()).toEqual([1, 1, 0, 0, 0, 0]);
    granted.delete("desk:notes");
    bus.publish("notes", "note-added", null);
    expect(heard()).toEqual([2, 2, 0, 0, 0, 0]);
  });

  it("an event the publisher's manifest does not list, a value that is not JSON, or one over 64 KB is refused and sent nowhere", () => {
    const { bus, heard } = setup();
    expect(bus.publish("desk", "note-added", 1)).toEqual({ ok: false, reason: expect.stringContaining("events") });
    expect(bus.publish("notes", "other", 1).ok).toBe(false);
    expect(bus.publish("notes", 7, 1).ok).toBe(false);
    expect(bus.publish("notes", "note-added", () => 1).ok).toBe(false);
    expect(bus.publish("notes", "note-added", "x".repeat(64 * 1024)).ok).toBe(false);
    expect(heard()).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("at most 20 a second from one microapp", () => {
    const { bus, tick } = setup();
    for (let i = 0; i < EVENT_RATE_PER_SECOND; i++) expect(bus.publish("notes", "note-added", i).ok).toBe(true);
    expect(bus.publish("notes", "note-added", "late")).toEqual({ ok: false, reason: expect.stringContaining("too many") });
    tick(1_000);
    expect(bus.publish("notes", "note-added", "again").ok).toBe(true);
  });

  it("a frame that throws on send stops none of the others", () => {
    const { bus, frames, heard } = setup();
    (frames[0] as unknown as { id: string }).id = "notes";
    Object.defineProperty(frames[0], "sent", { get: () => { throw new Error("gone"); } });
    expect(bus.publish("notes", "note-added", 1).ok).toBe(true);
    expect(frames[1]!.sent.length).toBe(1);
    expect(frames[2]!.sent.length).toBe(1);
    void heard;
  });
});
