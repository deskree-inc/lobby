import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadGrants } from "./grants";
import { parseManifest, type Microapp } from "./manifest";
import { folderRegistry, type MicroappRegistry } from "./registry";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");

let dir: string;
let registry: MicroappRegistry;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-grants-"));
  registry = await folderRegistry(fixtures);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const file = () => join(dir, "grants.json");
const readJson = async (): Promise<unknown> => JSON.parse(await readFile(file(), "utf8"));

function memoryRegistry(manifests: Record<string, unknown>[]): MicroappRegistry {
  const apps: Microapp[] = manifests.map((m) =>
    parseManifest({ name: String(m.id), version: "1.0.0", description: "", page: "page.html", ...m }, `apps/${String(m.id)}`));
  return { list: () => [...apps], get: (id) => apps.find((m) => m.id === id) };
}

describe("grants", () => {
  it("a microapp seen for the first time holds what its manifest declares", async () => {
    const grants = await loadGrants(dir, registry);
    expect(grants.has("both", "sessions")).toBe(true);
    expect(grants.has("page-only", "sessions")).toBe(true);
    expect(grants.has("widget-only", "sessions")).toBe(false);
    expect(grants.has("escapes", "sessions")).toBe(false);
    expect(await readJson()).toEqual({ "both": { sessions: true }, "builds-at-import": {}, "full-manifest": { sessions: true }, "intruder": {}, "keeps-state": {}, "page-only": { sessions: true }, "sessions-probe": { sessions: true }, "state-probe": {}, "widget-only": {} });
    expect((await stat(file())).mode & 0o777).toBe(0o600);
  });

  it("a permission switched off stays off after a restart", async () => {
    const grants = await loadGrants(dir, registry);
    await grants.set("both", "sessions", false);
    expect(grants.has("both", "sessions")).toBe(false);
    expect((await stat(file())).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["grants.json"]);
    const again = await loadGrants(dir, registry);
    expect(again.has("both", "sessions")).toBe(false);
    expect(again.has("page-only", "sessions")).toBe(true);
    expect(await readFile(file(), "utf8")).toBe(`${JSON.stringify({ "both": { sessions: false }, "builds-at-import": {}, "full-manifest": { sessions: true }, "intruder": {}, "keeps-state": {}, "page-only": { sessions: true }, "sessions-probe": { sessions: true }, "state-probe": {}, "widget-only": {} }, null, 2)}\n`);
  });

  it("a permission the manifest does not declare is not held although grants.json says true", async () => {
    await writeFile(file(), JSON.stringify({ "widget-only": { sessions: true } }));
    const grants = await loadGrants(dir, registry);
    expect(grants.has("widget-only", "sessions")).toBe(false);
    await expect(grants.set("widget-only", "sessions", true)).rejects.toThrow(Error);
    expect(grants.has("widget-only", "sessions")).toBe(false);
  });

  it("a grants.json that is not valid JSON means nothing is held, the next set rewrites it, and after a restart only what was set is held", async () => {
    await writeFile(file(), "{ not json");
    const grants = await loadGrants(dir, registry);
    for (const m of registry.list()) expect(grants.has(m.id, "sessions"), m.id).toBe(false);
    expect(await readFile(file(), "utf8")).toBe("{ not json");

    await grants.set("both", "sessions", true);
    expect(grants.has("both", "sessions")).toBe(true);
    expect(grants.has("page-only", "sessions")).toBe(false);
    expect(await readJson()).toEqual({ "both": { sessions: true }, "builds-at-import": {}, "full-manifest": { sessions: false }, "intruder": {}, "keeps-state": {}, "page-only": { sessions: false }, "sessions-probe": { sessions: false }, "state-probe": {}, "widget-only": {} });

    const again = await loadGrants(dir, registry);
    expect(again.has("both", "sessions")).toBe(true);
    expect(again.has("page-only", "sessions")).toBe(false);
  });

  it("onChange fires on set", async () => {
    const grants = await loadGrants(dir, registry);
    const seen: unknown[] = [];
    const off = grants.onChange((...args) => seen.push(args));
    await grants.set("both", "sessions", false);
    await grants.set("both", "sessions", false);
    expect(seen).toEqual([["both", "sessions", false], ["both", "sessions", false]]);
    off();
    await grants.set("both", "sessions", true);
    expect(seen).toHaveLength(2);
  });

  it("a listener that throws does not make a saved change report failure, and the other listeners still run", async () => {
    const grants = await loadGrants(dir, registry);
    const seen: unknown[] = [];
    grants.onChange(() => { throw new Error("listener failed"); });
    grants.onChange((...args) => seen.push(args));
    await expect(grants.set("both", "sessions", false)).resolves.toBeUndefined();
    expect(grants.has("both", "sessions")).toBe(false);
    expect(await readJson()).toMatchObject({ both: { sessions: false } });
    expect(seen).toEqual([["both", "sessions", false]]);
  });

  it("a grants.json that is valid JSON but not an object, [] or \"x\", holds nothing and is left alone until a set", async () => {
    for (const text of ["[]", "\"x\"", "null", "3"]) {
      await writeFile(file(), text);
      const grants = await loadGrants(dir, registry);
      for (const m of registry.list()) expect(grants.has(m.id, "sessions"), text).toBe(false);
      expect(await readFile(file(), "utf8"), text).toBe(text);
      await grants.set("page-only", "sessions", true);
      expect(await readJson(), text).toEqual({ "both": { sessions: false }, "builds-at-import": {}, "full-manifest": { sessions: false }, "intruder": {}, "keeps-state": {}, "page-only": { sessions: true }, "sessions-probe": { sessions: false }, "state-probe": {}, "widget-only": {} });
      const again = await loadGrants(dir, registry);
      expect(again.has("both", "sessions"), text).toBe(false);
      expect(again.has("page-only", "sessions"), text).toBe(true);
    }
  });

  it("a grants.json that exists but cannot be read holds nothing and is not written", async () => {
    await mkdir(file());
    const grants = await loadGrants(dir, registry);
    for (const m of registry.list()) expect(grants.has(m.id, "sessions"), m.id).toBe(false);
    expect(await readdir(file())).toEqual([]);
    expect(await readdir(dir)).toEqual(["grants.json"]);
  });

  it("an id named constructor is granted on first sight like any other", async () => {
    const odd = memoryRegistry([{ id: "constructor", permissions: ["sessions"] }, { id: "tostring", permissions: ["sessions"] }]);
    const grants = await loadGrants(dir, odd);
    expect(grants.has("constructor", "sessions")).toBe(true);
    expect(await readJson()).toEqual({ constructor: { sessions: true }, tostring: { sessions: true } });
    await grants.set("constructor", "sessions", false);
    expect((await loadGrants(dir, odd)).has("constructor", "sessions")).toBe(false);
  });

  it("a wrong-typed entry or value counts as seen with nothing on, and is not held after a reload", async () => {
    const apps = memoryRegistry(["a", "b", "c", "d", "e"].map((id) => ({ id, permissions: ["sessions"] })));
    const content = { a: "x", b: null, c: [], d: { sessions: "true" }, e: { sessions: 1 } };
    await writeFile(file(), JSON.stringify(content));
    const grants = await loadGrants(dir, apps);
    for (const id of ["a", "b", "c", "d", "e"]) expect(grants.has(id, "sessions"), id).toBe(false);
    expect(await readJson()).toEqual(content);
    await grants.set("a", "sessions", false);
    const again = await loadGrants(dir, apps);
    for (const id of ["a", "b", "c", "d", "e"]) expect(again.has(id, "sessions"), id).toBe(false);
  });

  it("a permission a seen microapp newly declares is not held, and entries for ids not installed survive a set", async () => {
    const before = memoryRegistry([{ id: "app", permissions: [] }]);
    await loadGrants(dir, before);
    expect(await readJson()).toEqual({ app: {} });
    await writeFile(file(), JSON.stringify({ app: {}, gone: { sessions: false, camera: true } }));

    const after = memoryRegistry([{ id: "app", permissions: ["sessions"] }]);
    const grants = await loadGrants(dir, after);
    expect(grants.has("app", "sessions")).toBe(false);
    expect((await loadGrants(dir, after)).has("app", "sessions")).toBe(false);

    await grants.set("app", "sessions", true);
    expect(await readJson()).toEqual({ app: { sessions: true }, gone: { sessions: false, camera: true } });
  });

  it("a set for an id not installed or a permission not declared rejects, writes nothing and fires nothing", async () => {
    const grants = await loadGrants(dir, registry);
    const bytes = await readFile(file(), "utf8");
    let fired = 0;
    grants.onChange(() => fired++);
    for (const [id, p] of [["nope", "sessions"], ["widget-only", "sessions"], ["escapes", "sessions"], ["both", "camera"]] as const) {
      const error = await grants.set(id, p as "sessions", true).then(() => undefined, (e: unknown) => e);
      expect(error, id).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain("/");
      expect((error as Error).message).not.toContain(dir);
      expect(grants.has(id, p as "sessions")).toBe(false);
    }
    expect(fired).toBe(0);
    expect(await readFile(file(), "utf8")).toBe(bytes);
  });

  it("two sets started together leave the file holding the second one's value", async () => {
    const grants = await loadGrants(dir, registry);
    await Promise.all([grants.set("both", "sessions", false), grants.set("both", "sessions", true)]);
    expect(await readJson()).toMatchObject({ both: { sessions: true } });
    await Promise.all([grants.set("both", "sessions", true), grants.set("both", "sessions", false)]);
    expect(await readJson()).toMatchObject({ both: { sessions: false } });
    expect(grants.has("both", "sessions")).toBe(false);
  });

  it("a set whose write fails rejects, changes nothing in memory and fires nothing", async () => {
    const grants = await loadGrants(dir, registry);
    let fired = 0;
    grants.onChange(() => fired++);
    await rm(dir, { recursive: true, force: true });
    await expect(grants.set("both", "sessions", false)).rejects.toThrow();
    expect(grants.has("both", "sessions")).toBe(true);
    expect(fired).toBe(0);
  });

  it("loadGrants on a manifest declaring commands, agent-act, outside-tools, camera and microphone grants none of them and writes none of them to grants.json", async () => {
    const names = ["commands", "agent-act", "outside-tools", "camera", "microphone"] as const;
    const apps = memoryRegistry([{ id: "asks", permissions: ["sessions", ...names] }]);
    const grants = await loadGrants(dir, apps);
    for (const p of names) expect(grants.has("asks", p), p).toBe(false);
    expect(grants.has("asks", "sessions")).toBe(true);
    const entry = (await readJson() as Record<string, Record<string, unknown>>).asks;
    expect(entry).toEqual({ sessions: true });
    for (const p of names) expect(Object.hasOwn(entry!, p), p).toBe(false);
  });
});
