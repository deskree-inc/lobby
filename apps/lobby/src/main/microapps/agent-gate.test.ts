import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAgentGate, type AgentMode } from "./agent-gate";
import { expectMode } from "../../../test/mode";

const HOUR = 3_600_000;
const START = 1_000_000_000;

let dir: string;
let clock: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-agent-gate-"));
  clock = START;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const file = () => join(dir, "agent-starts.json");
const readJson = async (): Promise<unknown> => JSON.parse(await readFile(file(), "utf8"));
const gate = (allowed: (id: string, mode: AgentMode) => boolean = () => true, knownIds?: () => string[]) =>
  loadAgentGate(dir, { allowed, windowMs: HOUR, capRange: [1, 100], now: () => clock, knownIds });

async function expectPrivateFileAlone(): Promise<void> {
  expectMode((await stat(file())), 0o600);
  expect(await readdir(dir)).toEqual(["agent-starts.json"]);
}

describe("agent gate", () => {
  it("with no cap set every start is admitted and counted", async () => {
    const g = await gate();
    const times: number[] = [];
    for (let i = 0; i < 30; i++) {
      expect(await g.admit("notes", i % 2 === 0 ? "acting" : "read-only")).toEqual({ ok: true });
      times.push(clock);
      expect(g.startsInWindow("notes")).toBe(i + 1);
      clock += 1000;
    }
    expect(g.capOf("notes")).toBeUndefined();
    expect(await readJson()).toEqual({ notes: { starts: times } });
    await expectPrivateFileAlone();
  });

  it("with a cap of 20 the twenty-first start in an hour is refused, and one more is admitted an hour after the first", async () => {
    const g = await gate();
    expect(await g.setCap("notes", 20)).toEqual({ ok: true });
    const first = clock;
    for (let i = 0; i < 20; i++) {
      expect(await g.admit("notes", "acting")).toEqual({ ok: true });
      clock += 60_000;
    }
    expect(await g.admit("notes", "acting")).toEqual({ ok: false, code: "cap-reached" });
    expect(g.check("notes", "read-only")).toEqual({ ok: false, code: "cap-reached" });
    expect(g.startsInWindow("notes")).toBe(20);

    clock = first + HOUR - 1;
    expect(await g.admit("notes", "acting")).toEqual({ ok: false, code: "cap-reached" });

    clock = first + HOUR;
    expect(g.startsInWindow("notes")).toBe(19);
    expect(await g.admit("notes", "acting")).toEqual({ ok: true });
    expect(g.startsInWindow("notes")).toBe(20);
    expect(await g.admit("notes", "acting")).toEqual({ ok: false, code: "cap-reached" });

    const saved = (await readJson()) as Record<string, { cap: number; starts: number[] }>;
    expect(saved.notes.cap).toBe(20);
    expect(saved.notes.starts).toHaveLength(20);
    expect(saved.notes.starts).not.toContain(first);
    await expectPrivateFileAlone();
  });

  it("the count survives a new gate made over the same folder", async () => {
    const g = await gate();
    expect(await g.setCap("notes", 5)).toEqual({ ok: true });
    for (let i = 0; i < 3; i++) {
      await g.admit("notes", "acting");
      clock += 1000;
    }
    await g.admit("todo", "read-only");

    const again = await gate();
    expect(again.startsInWindow("notes")).toBe(g.startsInWindow("notes"));
    expect(again.startsInWindow("notes")).toBe(3);
    expect(again.capOf("notes")).toBe(5);
    expect(again.startsInWindow("todo")).toBe(1);
    expect(again.capOf("todo")).toBeUndefined();

    expect(await again.admit("notes", "acting")).toEqual({ ok: true });
    expect(await again.admit("notes", "acting")).toEqual({ ok: true });
    expect(await again.admit("notes", "acting")).toEqual({ ok: false, code: "cap-reached" });
  });

  it("twenty-five admits started together with a cap of 20 admit exactly twenty", async () => {
    const g = await gate();
    await g.setCap("notes", 20);
    const results = await Promise.all(Array.from({ length: 25 }, () => g.admit("notes", "acting")));
    expect(results.filter((r) => r.ok)).toHaveLength(20);
    expect(results.filter((r) => !r.ok && r.code === "cap-reached")).toHaveLength(5);
    expect(results.slice(0, 20).every((r) => r.ok)).toBe(true);
    expect(g.startsInWindow("notes")).toBe(20);
    const saved = (await readJson()) as Record<string, { starts: number[] }>;
    expect(saved.notes.starts).toHaveLength(20);
    await expectPrivateFileAlone();
  });

  it("check counts nothing", async () => {
    const g = await gate();
    expect(g.check("notes", "acting")).toEqual({ ok: true });
    expect(g.startsInWindow("notes")).toBe(0);
    expect(await readdir(dir)).toEqual([]);

    await g.admit("notes", "acting");
    await g.admit("notes", "acting");
    const before = await readFile(file(), "utf8");
    for (let i = 0; i < 5; i++) expect(g.check("notes", "acting")).toEqual({ ok: true });
    expect(g.startsInWindow("notes")).toBe(2);
    expect(await readFile(file(), "utf8")).toBe(before);

    await g.setCap("notes", 2);
    const capped = await readFile(file(), "utf8");
    expect(g.check("notes", "acting")).toEqual({ ok: false, code: "cap-reached" });
    expect(g.startsInWindow("notes")).toBe(2);
    expect(await readFile(file(), "utf8")).toBe(capped);
    expect(await g.admit("notes", "acting")).toEqual(g.check("notes", "acting"));
  });

  it("a start is refused with switched-off when allowed says no, and is not counted", async () => {
    let on = false;
    const allowed = vi.fn(() => on);
    const g = await gate(allowed);
    expect(g.check("notes", "acting")).toEqual({ ok: false, code: "switched-off" });
    expect(await g.admit("notes", "acting")).toEqual({ ok: false, code: "switched-off" });
    expect(await g.admit("notes", "read-only")).toEqual({ ok: false, code: "switched-off" });
    expect(g.startsInWindow("notes")).toBe(0);
    expect(await readdir(dir)).toEqual([]);
    expect(allowed).toHaveBeenCalledWith("notes", "acting");

    await g.setCap("notes", 1);
    expect(await g.admit("notes", "acting")).toEqual({ ok: false, code: "switched-off" });
    expect(g.startsInWindow("notes")).toBe(0);

    on = true;
    expect(await g.admit("notes", "acting")).toEqual({ ok: true });
    expect(g.startsInWindow("notes")).toBe(1);

    on = false;
    expect(await g.admit("notes", "acting")).toEqual({ ok: false, code: "switched-off" });
    expect(g.startsInWindow("notes")).toBe(1);
  });

  it("an acting start needs acting allowed, a read-only one needs read-only allowed", async () => {
    const switches: Record<AgentMode, boolean> = { "read-only": true, "acting": false };
    const allowed = vi.fn((_id: string, mode: AgentMode) => switches[mode]);
    const g = await gate(allowed);

    expect(await g.admit("notes", "read-only")).toEqual({ ok: true });
    expect(allowed).toHaveBeenLastCalledWith("notes", "read-only");
    expect(await g.admit("notes", "acting")).toEqual({ ok: false, code: "switched-off" });
    expect(allowed).toHaveBeenLastCalledWith("notes", "acting");
    expect(g.startsInWindow("notes")).toBe(1);

    switches["read-only"] = false;
    switches.acting = true;
    expect(g.check("notes", "read-only")).toEqual({ ok: false, code: "switched-off" });
    expect(await g.admit("notes", "read-only")).toEqual({ ok: false, code: "switched-off" });
    expect(await g.admit("notes", "acting")).toEqual({ ok: true });
    expect(g.startsInWindow("notes")).toBe(2);
  });

  it("with a range of 1 to 100, setCap of 0 or 101 is refused, and setCap of null removes the cap", async () => {
    const g = await gate();
    await g.admit("notes", "acting");
    const before = await readFile(file(), "utf8");
    for (const cap of [0, 101, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await g.setCap("notes", cap), String(cap)).toEqual({ ok: false, code: "out-of-range" });
    }
    expect(g.capOf("notes")).toBeUndefined();
    expect(await readFile(file(), "utf8")).toBe(before);

    expect(await g.setCap("notes", 1)).toEqual({ ok: true });
    expect(g.capOf("notes")).toBe(1);
    expect(await g.setCap("notes", 100)).toEqual({ ok: true });
    expect(g.capOf("notes")).toBe(100);
    expect(await readJson()).toEqual({ notes: { cap: 100, starts: [START] } });
    expect(await g.setCap("notes", 101)).toEqual({ ok: false, code: "out-of-range" });
    expect(g.capOf("notes")).toBe(100);

    expect(await g.setCap("notes", null)).toEqual({ ok: true });
    expect(g.capOf("notes")).toBeUndefined();
    expect(await readJson()).toEqual({ notes: { starts: [START] } });
    expect((await gate()).capOf("notes")).toBeUndefined();
    await expectPrivateFileAlone();
  });

  it("an unreadable file refuses every start with unreadable, and setCap rewrites it with every other cap at the minimum", async () => {
    await writeFile(file(), JSON.stringify({
      "notes": { cap: "20", starts: [] },
      "todo": { cap: 50, starts: [START] },
      "timer": { starts: [] },
    }));
    const allowed = vi.fn(() => true);
    const g = await gate(allowed);
    for (const id of ["notes", "todo", "timer", "never-seen"]) {
      for (const mode of ["read-only", "acting"] as const) {
        expect(g.check(id, mode)).toEqual({ ok: false, code: "unreadable" });
        expect(await g.admit(id, mode)).toEqual({ ok: false, code: "unreadable" });
      }
    }
    expect(allowed).not.toHaveBeenCalled();

    expect(await g.setCap("notes", 10)).toEqual({ ok: true });
    expect(await readJson()).toEqual({
      "notes": { cap: 10, starts: [] },
      "todo": { cap: 1, starts: [] },
      "timer": { cap: 1, starts: [] },
    });
    await expectPrivateFileAlone();
    expect(await g.admit("notes", "acting")).toEqual({ ok: true });
    expect(await g.admit("todo", "acting")).toEqual({ ok: true });
    expect(await g.admit("todo", "acting")).toEqual({ ok: false, code: "cap-reached" });
    expect(await g.admit("never-seen", "read-only")).toEqual({ ok: true });

    // Every damaged form fails closed, a file that is not JSON among them.
    allowed.mockClear();
    const damaged = [
      "{ not json",
      "[]",
      "null",
      JSON.stringify({ "Bad_Id": { starts: [] } }),
      JSON.stringify({ notes: [] }),
      JSON.stringify({ notes: {} }),
      JSON.stringify({ notes: { starts: [], extra: 1 } }),
      JSON.stringify({ notes: { starts: ["1"] } }),
      "{\"notes\":{\"starts\":[1e400]}}",
      JSON.stringify({ notes: { cap: 0, starts: [] } }),
      JSON.stringify({ notes: { cap: 101, starts: [] } }),
      JSON.stringify({ notes: { cap: 2.5, starts: [] } }),
    ];
    for (const text of damaged) {
      await writeFile(file(), text);
      const d = await gate(allowed);
      expect(d.check("notes", "acting"), text).toEqual({ ok: false, code: "unreadable" });
      expect(await d.admit("notes", "read-only"), text).toEqual({ ok: false, code: "unreadable" });
    }
    expect(allowed).not.toHaveBeenCalled();

    await rm(file());
    await mkdir(file());
    const notAFile = await gate();
    expect(await notAFile.admit("notes", "acting")).toEqual({ ok: false, code: "unreadable" });
  });

  it("an unreadable file that is not JSON is rewritten with every known id at the minimum", async () => {
    await writeFile(file(), "{ not json");
    const knownIds = vi.fn(() => ["notes", "todo", "timer", "clock", "Bad_Id"]);
    const g = await gate(() => true, knownIds);
    for (const id of ["notes", "todo", "never-seen"]) {
      expect(g.check(id, "acting")).toEqual({ ok: false, code: "unreadable" });
      expect(await g.admit(id, "read-only")).toEqual({ ok: false, code: "unreadable" });
      expect(g.capOf(id)).toBe(1);
    }
    await g.forget("clock");

    expect(await g.setCap("notes", 5)).toEqual({ ok: true });
    expect(knownIds).toHaveBeenCalled();
    expect(await readJson()).toEqual({
      "notes": { cap: 5, starts: [] },
      "todo": { cap: 1, starts: [] },
      "timer": { cap: 1, starts: [] },
    });
    await expectPrivateFileAlone();
    expect(g.capOf("todo")).toBe(1);
    expect(g.capOf("clock")).toBeUndefined();
    expect(await g.admit("todo", "acting")).toEqual({ ok: true });
    expect(await g.admit("todo", "acting")).toEqual({ ok: false, code: "cap-reached" });
    expect(await g.admit("never-seen", "acting")).toEqual({ ok: true });

    // null as the caller's choice leaves it out, and every other known id still gets the minimum.
    await writeFile(file(), "[]");
    const again = await gate(() => true, knownIds);
    expect(await again.setCap("notes", null)).toEqual({ ok: true });
    expect(await readJson()).toEqual({
      "todo": { cap: 1, starts: [] },
      "timer": { cap: 1, starts: [] },
      "clock": { cap: 1, starts: [] },
    });
  });

  it("without knownIds an unreadable file that is not JSON stays refused", async () => {
    for (const text of ["{ not json", "[]", "null"]) {
      await writeFile(file(), text);
      const g = await gate();
      await expect(g.setCap("notes", 5), text).rejects.toThrow(Error);
      await expect(g.setCap("notes", null), text).rejects.toThrow(Error);
      expect(await g.setCap("notes", 0), text).toEqual({ ok: false, code: "out-of-range" });
      expect(await readFile(file(), "utf8")).toBe(text);
      expect(g.check("notes", "acting"), text).toEqual({ ok: false, code: "unreadable" });
      expect(await g.admit("notes", "acting"), text).toEqual({ ok: false, code: "unreadable" });
      expect(g.capOf("notes")).toBe(1);
      expect(await readdir(dir)).toEqual(["agent-starts.json"]);
    }

    // A damaged file that still names its microapps is rewritten without the list.
    await writeFile(file(), JSON.stringify({ notes: { cap: "5", starts: [] }, todo: { cap: 7, starts: [] } }));
    const named = await gate();
    expect(await named.setCap("notes", 5)).toEqual({ ok: true });
    expect(await readJson()).toEqual({ notes: { cap: 5, starts: [] }, todo: { cap: 1, starts: [] } });
  });

  it("forget removes the microapp's entry", async () => {
    const g = await gate();
    await g.setCap("notes", 5);
    await g.admit("notes", "acting");
    await g.admit("todo", "acting");
    await g.forget("notes");
    expect(g.capOf("notes")).toBeUndefined();
    expect(g.startsInWindow("notes")).toBe(0);
    expect(await readJson()).toEqual({ todo: { starts: [START] } });
    await expectPrivateFileAlone();

    const again = await gate();
    expect(again.capOf("notes")).toBeUndefined();
    expect(again.startsInWindow("notes")).toBe(0);
    expect(again.startsInWindow("todo")).toBe(1);
  });

  it("an id that MICROAPP_ID refuses admits nothing, never asks allowed, and makes no file", async () => {
    const allowed = vi.fn(() => true);
    const g = await gate(allowed);
    for (const id of ["Bad_Id", "", "-notes", "__proto__", "a".repeat(41)]) {
      for (const mode of ["read-only", "acting"] as const) {
        expect(g.check(id, mode), id).toEqual({ ok: false, code: "switched-off" });
        expect(await g.admit(id, mode), id).toEqual({ ok: false, code: "switched-off" });
      }
      expect(g.startsInWindow(id)).toBe(0);
      expect(g.capOf(id)).toBeUndefined();
      await expect(g.setCap(id, 5), id).rejects.toThrow(Error);
      await expect(g.forget(id), id).resolves.toBeUndefined();
    }
    expect(allowed).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  it("a start whose write fails is refused with unreadable and not counted", async () => {
    const g = await gate();
    expect(await g.admit("notes", "acting")).toEqual({ ok: true });
    await rm(dir, { recursive: true, force: true });

    expect(await g.admit("notes", "acting")).toEqual({ ok: false, code: "unreadable" });
    expect(g.startsInWindow("notes")).toBe(1);
    await expect(g.setCap("notes", 5)).rejects.toThrow();
    expect(g.capOf("notes")).toBeUndefined();
    await expect(g.forget("notes")).rejects.toThrow();
    expect(g.startsInWindow("notes")).toBe(1);

    // The next call tries again: a failed write does not make the gate unreadable.
    await mkdir(dir);
    expect(g.check("notes", "acting")).toEqual({ ok: true });
    expect(await g.admit("notes", "acting")).toEqual({ ok: true });
    expect(g.startsInWindow("notes")).toBe(2);
    await expectPrivateFileAlone();
  });

  it("while the file is unreadable capOf gives the minimum, startsInWindow gives 0, forget leaves the file, and an out-of-range setCap keeps it unreadable", async () => {
    await writeFile(file(), JSON.stringify({
      "notes": { cap: 5, starts: [START] },
      "todo": { cap: 7, starts: [START] },
      "timer": "not an entry",
    }));
    const g = await gate();
    for (const id of ["notes", "todo", "timer", "never-seen"]) {
      expect(g.capOf(id), id).toBe(1);
      expect(g.startsInWindow(id), id).toBe(0);
    }

    const bytes = await readFile(file());
    await expect(g.forget("todo")).resolves.toBeUndefined();
    expect(await readFile(file())).toEqual(bytes);

    expect(await g.setCap("notes", 0)).toEqual({ ok: false, code: "out-of-range" });
    expect(await g.admit("notes", "acting")).toEqual({ ok: false, code: "unreadable" });
    expect(g.check("todo", "read-only")).toEqual({ ok: false, code: "unreadable" });
    expect(g.capOf("notes")).toBe(1);
    expect(await readFile(file())).toEqual(bytes);

    expect(await g.setCap("notes", 3)).toEqual({ ok: true });
    expect(await readJson()).toEqual({
      "notes": { cap: 3, starts: [] },
      "timer": { cap: 1, starts: [] },
    });
    expect(g.capOf("todo")).toBeUndefined();
    expect(await g.admit("todo", "acting")).toEqual({ ok: true });
  });
});
