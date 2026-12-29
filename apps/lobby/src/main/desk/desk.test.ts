// Two whole desks on this computer, over the real encrypted connection, each with a stand-in for its input program.
import { connect as tcpConnect, createServer, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeskStatus } from "../../shared/library";
import type { Clip } from "./clip";
import { createDesk, type Desk, type DeskDeps } from "./desk";
import type { InputEvent } from "./input";
import { connect } from "./net";
import type { Os } from "./wire";

type Ready = Extract<DeskStatus, { state: "ready" }>;
interface Computer {
  desk: Desk; told: string[]; say(e: InputEvent): void; fall(): void; saved(): string; clip: { now?: Clip }; code: { shown?: string };
  answer: { with: { text: string; name: string } | "cancel"; errors: string[] }; may: { on: boolean }; ready(): Ready; mode(): string | undefined; token(): string;
}
const all: Desk[] = [];
afterEach(() => { for (const d of all.splice(0)) d.stop(); });

const freePort = () => new Promise<number>((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => { const at = s.address(); s.close(() => resolve(typeof at === "object" && at ? at.port : 0)); });
});

function computer(name: string, os: Os, port: number, more: Partial<DeskDeps> = {}): Computer {
  let saved = "";
  let say: (e: InputEvent) => void = () => undefined;
  let fall = () => {};
  let mode: string | undefined;
  let token = "";
  const told: string[] = [];
  const clip: { now?: Clip } = {}, code: { shown?: string } = {}, may = { on: true };
  const answer: Computer["answer"] = { with: "cancel", errors: [] };
  const desk = createDesk({
    name: () => name, os, saved: undefined, save: (c) => { saved = c; }, why: "", allowed: () => may.on, port, retryMs: 50,
    addresses: () => ["192.168.1.20"], findTo: () => ["127.0.0.1"],
    input: (m, kept, onEvent, onExit) => {
      mode = m; token = kept; say = onEvent;
      let over = false;
      fall = () => { if (!over) { over = true; mode = undefined; onExit(); } };
      queueMicrotask(() => { if (!over) onEvent({ t: "ready" }); });
      return { write: (line) => told.push(line), stop: () => { over = true; mode = undefined; } };
    },
    clipboard: { read: async () => clip.now, write: async (c) => { clip.now = c; } },
    showCode: async (d, paired) => { code.shown = d.code; await paired; code.shown = undefined; },
    askJoin: async (d) => { if (d.error) { answer.errors.push(d.error); return "cancel"; } return answer.with; },
    ...more,
  });
  all.push(desk);
  return { desk, told, clip, code, answer, may, say: (e) => say(e), fall: () => fall(), saved: () => saved, mode: () => mode, token: () => token,
    ready: () => { const s = desk.status(); if (s.state !== "ready") throw new Error(s.state); return s; } };
}

async function pair(main: Computer, other: Computer, name = "127.0.0.1"): Promise<void> {
  const adding = main.desk.add("Desk");
  await vi.waitFor(() => expect(main.code.shown).toBeDefined());
  other.answer.with = { text: main.code.shown!, name };
  expect(await other.desk.join("Desk")).toEqual({ ok: true });
  expect(await adding).toEqual({ ok: true });
  await vi.waitFor(() => expect(main.ready().computers.at(-1)?.able).toBe(true), 5000);
}
const text = (s: string): Clip => ({ kind: "text", data: Buffer.from(s) });

describe("a desk", () => {
  it("pairs with the code, moves over, types, copies and comes back", async () => {
    const port = await freePort();
    const mac = computer("Mac", "mac", port), pc = computer("PC", "windows", port);
    await pair(mac, pc);
    expect(mac.ready()).toMatchObject({ on: true, computers: [{ name: "PC", os: "windows", at: { x: 1, y: 0 }, swap: true, connected: true, active: false }] });
    expect(pc.ready()).toMatchObject({ on: true, main: { name: "Mac", os: "mac", connected: true, moving: false } });
    expect(mac.told.at(-1)).toBe("open right");
    expect(pc.mode()).toBe("play");

    mac.clip.now = text("from the mac");
    mac.say({ t: "hit", side: "right", at: 0.25 });
    expect(mac.told.at(-1)).toBe("grab");
    expect(mac.ready().computers[0].active).toBe(true);
    mac.say({ t: "m", x: 5, y: -2 });
    mac.say({ t: "b", n: 1, d: true });
    mac.say({ t: "k", c: 0xe3, s: 1 });
    mac.say({ t: "k", c: 0x06, s: 1 });
    await vi.waitFor(() => expect(pc.told).toEqual(["enter left 0.2500", "m 5 -2", "b 1 1", "k 224 1", "k 6 1"]));
    await vi.waitFor(() => expect(pc.clip.now?.data.toString()).toBe("from the mac"));
    expect(pc.ready().main?.moving).toBe(true);

    // Not while a button is held: that is a drag.
    pc.say({ t: "hit", side: "left", at: 0.75 });
    await new Promise((r) => setTimeout(r, 50));
    expect(mac.ready().computers[0].active).toBe(true);
    mac.say({ t: "b", n: 1, d: false });
    pc.clip.now = text("from the pc");
    await vi.waitFor(() => expect(pc.told.at(-1)).toBe("b 1 0"));
    pc.say({ t: "hit", side: "left", at: 0.75 });
    await vi.waitFor(() => expect(mac.told.at(-1)).toBe("release right 0.7500"));
    await vi.waitFor(() => expect(pc.told.at(-1)).toBe("leave"));
    await vi.waitFor(() => expect(mac.clip.now?.data.toString()).toBe("from the pc"));
    expect(pc.ready().main?.moving).toBe(false);
  });

  it("comes home on Ctrl, Alt and Escape, and when the other computer goes away", async () => {
    const port = await freePort();
    const mac = computer("Mac", "mac", port), pc = computer("PC", "windows", port);
    await pair(mac, pc);
    mac.say({ t: "hit", side: "right", at: 0.5 });
    for (const c of [0xe0, 0xe2, 0x29]) mac.say({ t: "k", c, s: 1 });
    expect(mac.told.at(-1)).toBe("release");
    mac.say({ t: "hit", side: "right", at: 0.5 });
    expect(mac.told.at(-1)).toBe("grab");
    pc.desk.stop();
    await vi.waitFor(() => expect(mac.told.slice(-2)).toEqual(["release", "open none"]));
    expect(mac.ready().computers[0]).toMatchObject({ connected: false, active: false });
  });

  // A computer that sleeps, freezes or loses its network says nothing, not even goodbye. A relay that stops passing
  // anything on, with both its connections left open, stands in for that.
  it("comes home when the other computer goes silent, lets go there, and joins again", async () => {
    const port = await freePort(), pipes: Socket[] = [];
    const relay = createServer((from) => {
      const to = tcpConnect(port, "127.0.0.1");
      for (const s of [from, to]) s.on("error", () => undefined);
      from.pipe(to).pipe(from);
      pipes.push(from, to);
    });
    const at = await new Promise<number>((resolve) => { relay.listen(0, "127.0.0.1", () => { const a = relay.address(); resolve(typeof a === "object" && a ? a.port : 0); }); });
    try {
      const mac = computer("Mac", "mac", port), pc = computer("PC", "windows", port, { findTo: () => [] });
      await pair(mac, pc, `127.0.0.1:${at}`);
      mac.say({ t: "hit", side: "right", at: 0.5 });
      mac.say({ t: "k", c: 4, s: 1 });
      await vi.waitFor(() => expect(pc.told.at(-1)).toBe("k 4 1"));
      await new Promise((r) => setTimeout(r, 8000));              // quiet hands are not a silent computer
      expect(mac.ready().computers[0].active).toBe(true);
      for (const s of pipes) { s.unpipe(); s.pause(); }
      await vi.waitFor(() => expect(mac.told).toContain("release"), 12_000);
      await vi.waitFor(() => expect(pc.told.at(-1)).toBe("leave"), 5000);
      await vi.waitFor(() => expect(mac.ready().computers[0]).toMatchObject({ connected: true, able: true, active: false }), 5000);
    } finally {
      for (const s of pipes) s.destroy();
      relay.close();
    }
  }, 40_000);

  it("finds the main computer by itself, and again after both were restarted", async () => {
    const port = await freePort();
    const linux = computer("Box", "linux", port), mac = computer("Mac", "mac", port);
    await pair(linux, mac, "");
    const [a, b] = [linux.saved(), mac.saved()];
    expect(a).not.toContain(linux.code.shown ?? "-none-");
    linux.desk.stop();
    mac.desk.stop();
    const mac2 = computer("Mac", "mac", port, { saved: JSON.parse(b) });
    mac2.desk.allowedChanged();
    const linux2 = computer("Box", "linux", port, { saved: JSON.parse(a) });
    linux2.desk.allowedChanged();
    await vi.waitFor(() => expect(linux2.ready().computers[0].able).toBe(true), 5000);
    expect(mac2.ready().main?.connected).toBe(true);
  });

  it("refuses a wrong code, and a code already used", async () => {
    const port = await freePort();
    const mac = computer("Mac", "mac", port), pc = computer("PC", "windows", port);
    const adding = mac.desk.add("Desk");
    await vi.waitFor(() => expect(mac.code.shown).toBeDefined());
    const code = mac.code.shown!;
    pc.answer.with = { text: code.startsWith("0") ? `1${code.slice(1)}` : `0${code.slice(1)}`, name: "127.0.0.1" };
    expect((await pc.desk.join("Desk")).ok).toBe(false);
    expect(pc.answer.errors).toEqual(["No computer took that code. Check it, and that the code still shows there."]);
    pc.answer.with = { text: code, name: "127.0.0.1" };
    expect(await pc.desk.join("Desk")).toEqual({ ok: true });
    await adding;
    const late = computer("Late", "linux", port);
    late.answer.with = { text: code, name: "127.0.0.1" };
    expect((await late.desk.join("Desk")).ok).toBe(false);
    expect(mac.ready().computers).toHaveLength(1);
  });

  it("stops taking guesses at a code after ten", async () => {
    const port = await freePort();
    const mac = computer("Mac", "mac", port);
    const adding = mac.desk.add("Desk");
    await vi.waitFor(() => expect(mac.code.shown).toBeDefined());
    for (let i = 0; i < 11; i += 1) expect(await connect("127.0.0.1", port, "pair", Buffer.alloc(32, i))).toBeUndefined();
    expect(await adding).toMatchObject({ ok: false });
    expect(mac.ready().on).toBe(false);
  });

  it("does nothing without the switch, and drops everything when it goes off", async () => {
    const port = await freePort();
    const mac = computer("Mac", "mac", port), pc = computer("PC", "windows", port);
    mac.may.on = false;
    expect(await mac.desk.add("Desk")).toMatchObject({ ok: false });
    expect(mac.desk.status()).toEqual({ state: "off" });
    mac.may.on = true;
    await pair(mac, pc);
    mac.say({ t: "hit", side: "right", at: 0.5 });
    mac.may.on = false;
    mac.desk.allowedChanged();
    expect(mac.told.at(-1)).toBe("release");
    expect(mac.mode()).toBeUndefined();
    await vi.waitFor(() => expect(pc.ready().main?.connected).toBe(false));
    // Nothing listens any more.
    await expect(new Promise((resolve, reject) => { tcpConnect(port, "127.0.0.1", () => resolve("open")).on("error", reject); })).rejects.toThrow();
    mac.may.on = true;
    mac.desk.allowedChanged();
    await vi.waitFor(() => expect(mac.ready().computers[0].able).toBe(true), 5000);
  });

  it("trades places, changes the swap, forgets a computer, and tells the page no key or address", async () => {
    const port = await freePort();
    const mac = computer("Mac", "mac", port), pc = computer("PC", "windows", port), box = computer("Box", "linux", port);
    await pair(mac, pc);
    await pair(mac, box);
    const [a, b] = mac.ready().computers;
    expect(b.at).toEqual({ x: -1, y: 0 });
    expect(mac.desk.place(a.id, { x: -1, y: 0 })).toEqual({ ok: true });
    expect(mac.ready().computers.map((c) => c.at)).toEqual([{ x: -1, y: 0 }, { x: 1, y: 0 }]);
    for (const bad of [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 0.5, y: 1 }, null]) expect(mac.desk.place(a.id, bad)).toMatchObject({ ok: false });
    expect(mac.desk.change(a.id, { swap: false })).toEqual({ ok: true });
    const keys = (JSON.parse(mac.saved()) as { computers: { key: string }[] }).computers.map((c) => c.key);
    const seen = JSON.stringify([mac.desk.status(), pc.desk.status()]);
    for (const secret of [...keys, "127.0.0.1", "192.168"]) expect(seen).not.toContain(secret);
    expect(mac.desk.remove(a.id)).toEqual({ ok: true });
    await vi.waitFor(() => expect(pc.ready().main?.connected).toBe(false));
    await new Promise((r) => setTimeout(r, 200));
    expect(mac.ready().computers.map((c) => c.name)).toEqual(["Box"]);
    expect(pc.desk.leave()).toEqual({ ok: true });
    expect(pc.ready().main).toBeUndefined();
  });

  it("starts the input program again when it stops, says when it needs the system's yes, and keeps Wayland's", async () => {
    const port = await freePort();
    const mac = computer("Mac", "mac", port), box = computer("Box", "linux", port);
    await pair(mac, box);
    mac.say({ t: "hit", side: "right", at: 0.5 });
    box.say({ t: "keep", token: "tok-1" });
    box.fall();
    await vi.waitFor(() => expect(mac.ready().computers[0]).toMatchObject({ able: false, active: false, connected: true }));
    await vi.waitFor(() => expect(mac.ready().computers[0].able).toBe(true), 5000);
    expect(box.token()).toBe("tok-1");
    mac.say({ t: "needs-access" });
    expect(mac.ready().needsAccess).toBe(true);
    mac.say({ t: "ready" });
    expect(mac.ready().needsAccess).toBe(false);
  });

  it("says why when the port is taken, and when this computer cannot be the main one", async () => {
    const port = await freePort();
    const other = createServer().listen(port, "0.0.0.0");
    const mac = computer("Mac", "mac", port);
    expect(await mac.desk.add("Desk")).toMatchObject({ ok: false, reason: expect.stringContaining("port") });
    other.close();
    const wayland = computer("Box", "linux", port, { mainWhy: "Wayland" });
    expect(await wayland.desk.add("Desk")).toEqual({ ok: false, reason: "Wayland" });
    expect(wayland.ready().canBeMain).toBe(false);
  });
});
