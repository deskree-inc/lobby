import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stateStore } from "./state";
import { expectMode } from "../../../test/mode";

const PUT_ASIDE = "This microapp's saved state could not be read and was put aside";
const MB = 1024 * 1024;

let tmp: string;
let data: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lobby-state-"));
  data = join(tmp, "data");
  await mkdir(data);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tmp, { recursive: true, force: true });
});

const exists = (path: string) => stat(path).then(() => true, () => false);
const setAside = async (id: string) => (await readdir(join(data, id))).filter((n) => n.startsWith("state.unreadable-")).sort();

describe("state", () => {
  it("set then get gives the value back after a new store is made over the same folder", async () => {
    const value = { list: [1, "two", null, true, { deep: [3.5] }], name: "x" };
    expect(await stateStore(data, { maxBytes: MB }).set("app", "k", value)).toEqual({ ok: true, value: null });
    expect(await stateStore(data, { maxBytes: MB }).get("app", "k")).toEqual({ ok: true, value });
  });

  it("one microapp's keys are not another's", async () => {
    const store = stateStore(data, { maxBytes: MB });
    await store.set("one", "a", 1);
    await store.set("one", "b", 2);
    await store.set("two", "c", 3);
    expect(await store.keys("one")).toEqual({ ok: true, value: ["a", "b"] });
    expect(await store.keys("two")).toEqual({ ok: true, value: ["c"] });
    expect(await store.get("two", "a")).toEqual({ ok: true, value: undefined });
    expect(await store.get("one", "c")).toEqual({ ok: true, value: undefined });
    expect(await store.remove("two", "a")).toEqual({ ok: true, value: null });
    expect(await store.get("one", "a")).toEqual({ ok: true, value: 1 });
  });

  it("with maxBytes 5 MB a set that would pass it is refused and the file is unchanged", async () => {
    const store = stateStore(data, { maxBytes: 5 * MB });
    expect((await store.set("app", "small", "hello")).ok).toBe(true);
    const file = join(data, "app", "state.json");
    const before = await readFile(file);
    expect((await store.set("app", "big", "x".repeat(5 * MB))).ok).toBe(false);
    expect(await readFile(file)).toEqual(before);
    expect(await store.keys("app")).toEqual({ ok: true, value: ["small"] });
    const room = 5 * MB - Buffer.byteLength(JSON.stringify({ small: "hello", big: "" }));
    expect((await store.set("app", "big", "x".repeat(room + 1))).ok).toBe(false);
    expect(await readFile(file)).toEqual(before);
    expect((await store.set("app", "big", "x".repeat(room))).ok).toBe(true);
    expect((await stat(file)).size).toBe(5 * MB);
  });

  it("a key with a slash or of 129 characters is refused", async () => {
    const store = stateStore(data, { maxBytes: MB });
    for (const key of ["../x", "a/b", "/", "k".repeat(129), "", "a b", "a\0b", "..\\x"]) {
      expect((await store.set("app", key, 1)).ok).toBe(false);
      expect((await store.get("app", key)).ok).toBe(false);
      expect((await store.remove("app", key)).ok).toBe(false);
    }
    expect(await exists(join(data, "app"))).toBe(false);
    expect(await readdir(data)).toEqual([]);
    expect((await store.set("app", "k".repeat(128), 1)).ok).toBe(true);
  });

  it("an id that MICROAPP_ID refuses is refused and no folder is made", async () => {
    await writeFile(join(tmp, "sentinel"), "keep me");
    const store = stateStore(data, { maxBytes: MB });
    for (const id of ["..", "../escape", "a/b", "A", "-a", "", "a".repeat(41), ".", "/abs"]) {
      expect((await store.get(id, "k")).ok).toBe(false);
      expect((await store.set(id, "k", 1)).ok).toBe(false);
      expect((await store.remove(id, "k")).ok).toBe(false);
      expect((await store.keys(id)).ok).toBe(false);
      await expect(store.drop(id)).resolves.toBeUndefined();
    }
    expect(await readdir(data)).toEqual([]);
    expect((await readdir(tmp)).sort()).toEqual(["data", "sentinel"]);
    expect(await readFile(join(tmp, "sentinel"), "utf8")).toBe("keep me");
  });

  it("a file that is not valid JSON is put aside once, the call says so, and the next set works", async () => {
    await mkdir(join(data, "app"));
    await writeFile(join(data, "app", "state.json"), "{ not json");
    const store = stateStore(data, { maxBytes: MB });
    expect(await store.get("app", "k")).toEqual({ ok: false, reason: PUT_ASIDE });
    const aside = await setAside("app");
    expect(aside).toHaveLength(1);
    expect(aside[0]).toMatch(/^state\.unreadable-\d+\.json$/);
    expect(await readFile(join(data, "app", aside[0]!), "utf8")).toBe("{ not json");
    expect(await exists(join(data, "app", "state.json"))).toBe(false);
    expect(await store.set("app", "k", "fresh")).toEqual({ ok: true, value: null });
    expect(await store.get("app", "k")).toEqual({ ok: true, value: "fresh" });
    expect(await setAside("app")).toEqual(aside);
  });

  it("a second damaged file is put aside under a new name and the first set-aside file is unchanged", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const store = stateStore(data, { maxBytes: MB });
    await mkdir(join(data, "app"));
    await writeFile(join(data, "app", "state.json"), "first damage");
    expect(await store.keys("app")).toEqual({ ok: false, reason: PUT_ASIDE });
    await writeFile(join(data, "app", "state.json"), "[\"second\"]");
    expect(await store.set("app", "k", 1)).toEqual({ ok: false, reason: PUT_ASIDE });
    expect(await setAside("app")).toEqual(["state.unreadable-1700000000000-2.json", "state.unreadable-1700000000000.json"]);
    expect(await readFile(join(data, "app", "state.unreadable-1700000000000.json"), "utf8")).toBe("first damage");
    expect(await readFile(join(data, "app", "state.unreadable-1700000000000-2.json"), "utf8")).toBe("[\"second\"]");
    expect(await exists(join(data, "app", "state.json"))).toBe(false);
  });

  it("twenty sets started together all land, in order", async () => {
    const store = stateStore(data, { maxBytes: MB });
    const calls = [];
    for (let i = 1; i <= 20; i++) {
      calls.push(store.set("app", "last", i));
      calls.push(store.set("app", `k${i}`, i));
    }
    for (const result of await Promise.all(calls)) expect(result).toEqual({ ok: true, value: null });
    const keys = await store.keys("app");
    expect(keys.ok && [...keys.value].sort()).toEqual(["last", ...Array.from({ length: 20 }, (_, i) => `k${i + 1}`)].sort());
    expect(await store.get("app", "last")).toEqual({ ok: true, value: 20 });
    const parsed = JSON.parse(await readFile(join(data, "app", "state.json"), "utf8"));
    expect(parsed.last).toBe(20);
    expect(await readdir(join(data, "app"))).toEqual(["state.json"]);
  });

  it("drop removes the folder", async () => {
    const store = stateStore(data, { maxBytes: MB });
    await store.set("app", "k", 1);
    await store.set("other", "k", 2);
    await expect(store.drop("app")).resolves.toBeUndefined();
    expect(await exists(join(data, "app"))).toBe(false);
    expect(await store.get("other", "k")).toEqual({ ok: true, value: 2 });
    await expect(store.drop("never-made")).resolves.toBeUndefined();
  });

  it("the file has mode 0600", async () => {
    const store = stateStore(data, { maxBytes: MB });
    await store.set("app", "k", 1);
    expectMode((await stat(join(data, "app", "state.json"))), 0o600);
    await store.set("app", "k", 2);
    expectMode((await stat(join(data, "app", "state.json"))), 0o600);
  });

  it("keys named like an object's own properties are ordinary keys", async () => {
    const store = stateStore(data, { maxBytes: MB });
    expect(await store.get("app", "toString")).toEqual({ ok: true, value: undefined });
    expect(await store.get("app", "constructor")).toEqual({ ok: true, value: undefined });
    expect(await store.set("app", "__proto__", { a: 1 })).toEqual({ ok: true, value: null });
    const again = stateStore(data, { maxBytes: MB });
    expect(await again.get("app", "__proto__")).toEqual({ ok: true, value: { a: 1 } });
    expect(await again.keys("app")).toEqual({ ok: true, value: ["__proto__"] });
    expect(await again.get("app", "a")).toEqual({ ok: true, value: undefined });
    expect(({} as Record<string, unknown>).a).toBeUndefined();
  });
});
