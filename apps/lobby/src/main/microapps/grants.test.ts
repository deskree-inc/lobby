import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadGrants } from "./grants";
import { parseManifest, type Microapp } from "./manifest";
import { permissionsOf } from "./manifest";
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
    expect(await readJson()).toEqual({ "agent-probe": {}, "both": { sessions: true }, "builds-at-import": {}, "glance": {}, "command-probe": {}, "full-manifest": { sessions: true }, "intruder": {}, "keeps-state": {}, "media-probe": {}, "net-probe": {}, "page-only": { sessions: true }, "peer-probe": {}, "session-probe": {}, "sessions-probe": { sessions: true }, "state-probe": {}, "tool-probe": {}, "tool-user": {}, "widget-only": {} });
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
    expect(await readFile(file(), "utf8")).toBe(`${JSON.stringify({ "agent-probe": {}, "both": { sessions: false }, "builds-at-import": {}, "glance": {}, "command-probe": {}, "full-manifest": { sessions: true }, "intruder": {}, "keeps-state": {}, "media-probe": {}, "net-probe": {}, "page-only": { sessions: true }, "peer-probe": {}, "session-probe": {}, "sessions-probe": { sessions: true }, "state-probe": {}, "tool-probe": {}, "tool-user": {}, "widget-only": {} }, null, 2)}\n`);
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
    expect(await readJson()).toEqual({ "agent-probe": {}, "both": { sessions: true }, "builds-at-import": {}, "glance": {}, "command-probe": {}, "full-manifest": { sessions: false }, "intruder": {}, "keeps-state": {}, "media-probe": {}, "net-probe": {}, "page-only": { sessions: false }, "peer-probe": {}, "session-probe": {}, "sessions-probe": { sessions: false }, "state-probe": {}, "tool-probe": {}, "tool-user": {}, "widget-only": {} });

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
      expect(await readJson(), text).toEqual({ "agent-probe": {}, "both": { sessions: false }, "builds-at-import": {}, "glance": {}, "command-probe": {}, "full-manifest": { sessions: false }, "intruder": {}, "keeps-state": {}, "media-probe": {}, "net-probe": {}, "page-only": { sessions: true }, "peer-probe": {}, "session-probe": {}, "sessions-probe": { sessions: false }, "state-probe": {}, "tool-probe": {}, "tool-user": {}, "widget-only": {} });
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

  it("stored reads the switches kept for an id that is not listed, and has still answers false", async () => {
    const listed = memoryRegistry([{ id: "app", permissions: ["sessions"] }]);
    await writeFile(file(), JSON.stringify({ app: { sessions: true }, gone: { camera: true, "agent-read": false, sessions: 1 }, odd: true }));
    const bytes = await readFile(file(), "utf8");
    const grants = await loadGrants(dir, listed, { firstSightGrant: () => false });
    // In the file's order, and on only when the value is exactly true.
    expect(grants.stored("gone")).toEqual([{ key: "camera", on: true }, { key: "agent-read", on: false }, { key: "sessions", on: false }]);
    expect(grants.stored("app")).toEqual([{ key: "sessions", on: true }]);
    for (const id of ["never-seen", "odd"]) expect(grants.stored(id), id).toEqual([]);
    // Read only: an unlisted id holds nothing and the file is as it was.
    expect(grants.has("gone", "camera")).toBe(false);
    expect(grants.keys("gone")).toEqual([]);
    expect(await readFile(file(), "utf8")).toBe(bytes);

    await rm(file());
    await mkdir(file());
    expect((await loadGrants(dir, listed)).stored("gone")).toBeUndefined();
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

  it("without opts a first sight grants sessions only, as before", async () => {
    const apps = memoryRegistry([{
      id: "asks", permissions: ["sessions", "agent-read", "commands", "camera"], network: ["api.example.com"],
      uses: [{ microapp: "other-app", tools: ["echo"] }], folders: [{ purpose: "notes", write: false }],
    }]);
    const grants = await loadGrants(dir, apps);
    expect(grants.has("asks", "sessions")).toBe(true);
    for (const key of ["agent-read", "commands", "camera", "domain:api.example.com", "uses:other-app", "folder:0"] as const) {
      expect(grants.has("asks", key), key).toBe(false);
    }
    expect(await readJson()).toEqual({ asks: { sessions: true } });
  });

  it("with firstSightGrant true a microapp holds what it declares at first sight", async () => {
    // Keyed on the folder the registry was read from, as index.ts does, never on an id. In development that folder
    // is LOBBY_MICROAPPS_DIR only while the app is not packaged; a packaged app's shipped folder is always its own.
    await writeFile(file(), JSON.stringify({ both: {} }));
    const asked: string[] = [];
    const grants = await loadGrants(dir, registry, {
      firstSightGrant: (id) => { asked.push(id); return dirname(registry.get(id)?.dir ?? "") === fixtures; },
    });
    expect(asked).not.toContain("both");
    expect(asked).toContain("full-manifest");
    expect(grants.has("both", "sessions")).toBe(false);
    expect(grants.keys("full-manifest")).toEqual([
      { key: "sessions", on: true }, { key: "agent-read", on: true }, { key: "camera", on: true }, { key: "shared-sessions", on: false },
      { key: "domain:api.example.com", on: true }, { key: "uses:other-app", on: true }, { key: "folder:0", on: false },
    ]);
    expect(await readJson()).toEqual({
      "agent-probe": { "agent-read": true },
      "both": {},
      "builds-at-import": {},
      "glance": {},
      "command-probe": { "commands": false },
      "full-manifest": { "sessions": true, "agent-read": true, "camera": true, "shared-sessions": false, "domain:api.example.com": true, "uses:other-app": true, "folder:0": false },
      "intruder": {}, "keeps-state": {}, "media-probe": { "camera": true, "microphone": true, "domain:granted.example.com": true }, "net-probe": { "domain:granted.example.com": true, "domain:off.example.com": true }, "page-only": { sessions: true }, "peer-probe": { "domain:granted.example.com": true }, "session-probe": { "shared-sessions": false }, "sessions-probe": { sessions: true }, "state-probe": {}, "tool-probe": {}, "tool-user": { "uses:tool-probe": true }, "widget-only": {},
    });
    expect((await stat(file())).mode & 0o777).toBe(0o600);
  });

  it("a shipped microapp that declares commands, agent-act or outside-tools does not hold them at first sight", async () => {
    const apps = memoryRegistry([{
      id: "asks", permissions: ["sessions", "agent-read", "commands", "agent-act", "outside-tools"],
      network: ["api.example.com"], folders: [{ purpose: "notes", write: true }],
    }]);
    const grants = await loadGrants(dir, apps, { firstSightGrant: () => true });
    for (const key of ["commands", "agent-act", "outside-tools", "folder:0"] as const) expect(grants.has("asks", key), key).toBe(false);
    for (const key of ["sessions", "agent-read", "domain:api.example.com"] as const) expect(grants.has("asks", key), key).toBe(true);
    expect(await readJson()).toEqual({
      asks: { "sessions": true, "agent-read": true, "agent-act": false, "commands": false, "outside-tools": false, "domain:api.example.com": true, "folder:0": false },
    });
  });

  it("a microapp declaring shared-sessions does not hold it at first sight, shipped or imported", async () => {
    const asks = { id: "asks", permissions: ["sessions", "camera"], network: ["api.example.com"], sharedSessions: true };
    const shipped = await loadGrants(dir, memoryRegistry([asks]), { firstSightGrant: () => true });
    expect(shipped.has("asks", "shared-sessions")).toBe(false);
    for (const key of ["sessions", "camera", "domain:api.example.com"] as const) expect(shipped.has("asks", key), key).toBe(true);
    expect(await readJson()).toEqual({
      asks: { "sessions": true, "camera": true, "shared-sessions": false, "domain:api.example.com": true },
    });

    await rm(file());
    const imported = await loadGrants(dir, memoryRegistry([asks]), { firstSightGrant: () => false });
    expect(imported.has("asks", "shared-sessions")).toBe(false);
    expect(await readJson()).toEqual({
      asks: { "sessions": false, "camera": false, "shared-sessions": false, "domain:api.example.com": false },
    });
  });

  it("a microapp whose firstSightGrant is false holds nothing, and its grants.json entry is written as all off", async () => {
    const grants = await loadGrants(dir, registry, { firstSightGrant: () => false });
    const content = await readJson() as Record<string, Record<string, unknown>>;
    for (const m of registry.list()) {
      const keys = permissionsOf(m);
      for (const key of keys) expect(grants.has(m.id, key), `${m.id} ${key}`).toBe(false);
      expect(grants.keys(m.id), m.id).toEqual(keys.map((key) => ({ key, on: false })));
      expect(content[m.id], m.id).toEqual(Object.fromEntries(keys.map((key) => [key, false])));
    }
    expect(content["full-manifest"]).toEqual({ "sessions": false, "agent-read": false, "camera": false, "shared-sessions": false, "domain:api.example.com": false, "uses:other-app": false, "folder:0": false });
    expect(content["widget-only"]).toEqual({});

    // Seen once, it is never given first sight again, whatever the next start would answer.
    const again = await loadGrants(dir, registry, { firstSightGrant: () => true });
    for (const m of registry.list()) for (const key of permissionsOf(m)) expect(again.has(m.id, key), `${m.id} ${key}`).toBe(false);
    expect(await readJson()).toEqual(content);
  });

  it("approve turns on only the listed keys and writes the rest off", async () => {
    await writeFile(file(), JSON.stringify({ "full-manifest": { microphone: true, unknown: 1 }, "gone": { sessions: true } }));
    const grants = await loadGrants(dir, registry, { firstSightGrant: () => false });
    const seen: unknown[] = [];
    grants.onChange(() => { throw new Error("listener failed"); });
    grants.onChange((...args) => seen.push(args));

    await expect(grants.approve("full-manifest", ["sessions", "domain:api.example.com", "folder:0"])).resolves.toBeUndefined();
    expect(grants.keys("full-manifest")).toEqual([
      { key: "sessions", on: true }, { key: "agent-read", on: false }, { key: "camera", on: false }, { key: "shared-sessions", on: false },
      { key: "domain:api.example.com", on: true }, { key: "uses:other-app", on: false }, { key: "folder:0", on: true },
    ]);
    expect(seen).toEqual([
      ["full-manifest", "sessions", true], ["full-manifest", "agent-read", false], ["full-manifest", "camera", false], ["full-manifest", "shared-sessions", false],
      ["full-manifest", "domain:api.example.com", true], ["full-manifest", "uses:other-app", false], ["full-manifest", "folder:0", true],
    ]);
    const content = await readJson() as Record<string, unknown>;
    expect(content["full-manifest"]).toEqual({
      "microphone": true, "unknown": 1, "sessions": true, "agent-read": false, "camera": false, "shared-sessions": false,
      "domain:api.example.com": true, "uses:other-app": false, "folder:0": true,
    });
    expect(content.gone).toEqual({ sessions: true });
    expect((await stat(file())).mode & 0o777).toBe(0o600);

    await grants.approve("both", []);
    expect(grants.has("both", "sessions")).toBe(false);
    await Promise.all([grants.approve("both", []), grants.set("both", "sessions", true)]);
    expect(grants.has("both", "sessions")).toBe(true);
    expect((await loadGrants(dir, registry, { firstSightGrant: () => false })).keys("full-manifest")).toEqual(grants.keys("full-manifest"));

    const fired = seen.length;
    await rm(dir, { recursive: true, force: true });
    await expect(grants.approve("full-manifest", [])).rejects.toThrow();
    expect(grants.has("full-manifest", "sessions")).toBe(true);
    expect(seen).toHaveLength(fired);
  });

  it("approve with a key the manifest does not declare is refused and changes nothing", async () => {
    const grants = await loadGrants(dir, registry, { firstSightGrant: () => false });
    await grants.approve("full-manifest", ["camera"]);
    const bytes = await readFile(file(), "utf8");
    const before = registry.list().map((m) => grants.keys(m.id));
    let fired = 0;
    grants.onChange(() => fired++);
    for (const [id, on] of [
      ["full-manifest", ["sessions", "microphone"]], ["full-manifest", ["domain:evil.example.com"]],
      ["full-manifest", ["uses:another-app"]], ["full-manifest", ["folder:1"]], ["both", ["folder:0"]],
      ["widget-only", ["sessions"]], ["nope", []],
    ] as const) {
      const error = await grants.approve(id, [...on]).then(() => undefined, (e: unknown) => e);
      expect(error, `${id} ${on.join()}`).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).not.toContain("/");
      expect(message).not.toContain(dir);
      for (const key of on) expect(message).not.toContain(key);
    }
    expect(fired).toBe(0);
    expect(await readFile(file(), "utf8")).toBe(bytes);
    expect(registry.list().map((m) => grants.keys(m.id))).toEqual(before);
    expect(grants.keys("nope")).toEqual([]);
  });

  it("a key switched off stays off after a restart and after an update", async () => {
    const manifest = { id: "app", permissions: ["sessions", "agent-read"], network: ["api.example.com"] };
    const v1 = memoryRegistry([{ ...manifest, version: "1.0.0" }]);
    const opts = { firstSightGrant: () => true };
    const grants = await loadGrants(dir, v1, opts);
    expect(grants.has("app", "agent-read")).toBe(true);
    await grants.set("app", "agent-read", false);
    await grants.set("app", "domain:api.example.com", false);

    const restarted = await loadGrants(dir, v1, opts);
    expect(restarted.has("app", "agent-read")).toBe(false);
    expect(restarted.has("app", "domain:api.example.com")).toBe(false);
    expect(restarted.has("app", "sessions")).toBe(true);

    const v2 = memoryRegistry([{ ...manifest, version: "2.0.0", permissions: ["sessions", "agent-read", "camera"] }]);
    expect(v2.get("app")?.version).not.toBe(v1.get("app")?.version);
    const updated = await loadGrants(dir, v2, opts);
    expect(updated.has("app", "agent-read")).toBe(false);
    expect(updated.has("app", "domain:api.example.com")).toBe(false);
    expect(updated.has("app", "sessions")).toBe(true);
    expect(updated.has("app", "camera")).toBe(false);
    expect(await readJson()).toEqual({ app: { "sessions": true, "agent-read": false, "domain:api.example.com": false } });
  });

  it("forget then a fresh load of the same id holds nothing", async () => {
    const apps = memoryRegistry([{ id: "app", permissions: ["sessions"], network: ["api.example.com"] }, { id: "other", permissions: ["sessions"] }]);
    const opts = { firstSightGrant: () => false };
    await writeFile(file(), JSON.stringify({ gone: { sessions: true } }));
    const grants = await loadGrants(dir, apps, opts);
    await grants.approve("app", ["sessions", "domain:api.example.com"]);
    await grants.approve("other", ["sessions"]);
    const seen: unknown[] = [];
    grants.onChange((...args) => seen.push(args));

    await grants.forget("app");
    expect(seen).toEqual([["app", "sessions", false], ["app", "domain:api.example.com", false]]);
    for (const key of ["sessions", "domain:api.example.com"] as const) expect(grants.has("app", key), key).toBe(false);
    expect(grants.has("other", "sessions")).toBe(true);
    expect(await readJson()).toEqual({ gone: { sessions: true }, other: { sessions: true } });

    const bytes = await readFile(file(), "utf8");
    await grants.forget("app");
    expect(await readFile(file(), "utf8")).toBe(bytes);
    await grants.forget("gone");
    expect(await readJson()).toEqual({ other: { sessions: true } });
    expect(seen).toHaveLength(2);

    const fresh = await loadGrants(dir, apps, opts);
    for (const key of ["sessions", "domain:api.example.com"] as const) expect(fresh.has("app", key), key).toBe(false);
    expect(await readJson()).toEqual({ other: { sessions: true }, app: { "sessions": false, "domain:api.example.com": false } });
  });

  it("domain, uses and folder keys are held and switched like any other", async () => {
    const grants = await loadGrants(dir, registry, { firstSightGrant: () => false });
    const seen: unknown[] = [];
    grants.onChange((...args) => seen.push(args));
    for (const key of ["domain:api.example.com", "uses:other-app", "folder:0"] as const) {
      await grants.set("full-manifest", key, true);
      expect(grants.has("full-manifest", key), key).toBe(true);
    }
    await grants.set("full-manifest", "uses:other-app", false);
    expect(grants.has("full-manifest", "uses:other-app")).toBe(false);
    expect(seen).toEqual([
      ["full-manifest", "domain:api.example.com", true], ["full-manifest", "uses:other-app", true],
      ["full-manifest", "folder:0", true], ["full-manifest", "uses:other-app", false],
    ]);
    const again = await loadGrants(dir, registry);
    expect(again.has("full-manifest", "domain:api.example.com")).toBe(true);
    expect(again.has("full-manifest", "uses:other-app")).toBe(false);
    expect(again.has("full-manifest", "folder:0")).toBe(true);

    for (const key of ["domain:evil.example.com", "uses:another-app", "folder:1"] as const) {
      await expect(grants.set("full-manifest", key, true), key).rejects.toThrow(Error);
      await expect(grants.set("both", key, true), key).rejects.toThrow(Error);
    }
    const content = await readJson() as Record<string, Record<string, unknown>>;
    await writeFile(file(), JSON.stringify({ ...content, "full-manifest": { ...content["full-manifest"], "domain:evil.example.com": true, "folder:1": true } }));
    const written = await loadGrants(dir, registry);
    expect(written.has("full-manifest", "domain:evil.example.com")).toBe(false);
    expect(written.has("full-manifest", "folder:1")).toBe(false);
    expect(seen).toHaveLength(4);
  });
});
