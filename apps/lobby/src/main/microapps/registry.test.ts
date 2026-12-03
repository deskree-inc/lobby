import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderRegistry, idOfSite, siteOf } from "./registry";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-registry-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const manifest = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id, name: id, version: "1.0.0", description: "", page: "page.html", ...extra });

async function folder(name: string, content: string | undefined): Promise<void> {
  await mkdir(join(dir, name));
  if (content !== undefined) await writeFile(join(dir, name, "lobby.json"), content);
}

describe("registry", () => {
  it("every folder with a valid lobby.json is listed", async () => {
    const registry = await folderRegistry(fixtures);
    expect(registry.list().map((m) => m.id)).toEqual(["agent-probe", "both", "builds-at-import", "glance", "command-probe", "full-manifest", "intruder", "keeps-state", "media-probe", "net-probe", "page-only", "peer-probe", "session-probe", "sessions-probe", "state-probe", "tool-probe", "tool-user", "widget-only"]);
    expect(registry.get("both")?.dir).toBe(join(fixtures, "both"));
    expect(registry.get("both")?.widget?.sizes).toEqual(["medium", "large"]);
    expect(registry.get("escapes")).toBeUndefined();
    expect(registry.get("neither")).toBeUndefined();
    expect(registry.get("nope")).toBeUndefined();
  });

  it("a folder with a bad manifest is left out and the others still load", async () => {
    await folder("a-good", manifest("good"));
    await folder("b-not-json", "{ not json");
    await folder("c-refused", manifest("Refused"));
    await folder("d-missing", undefined);
    await folder("e-array", "[]");
    await mkdir(join(dir, "f-dir-manifest"));
    await mkdir(join(dir, "f-dir-manifest", "lobby.json"));
    await writeFile(join(dir, "loose-file.json"), manifest("loose"));
    await folder("z-also-good", manifest("also-good"));
    const registry = await folderRegistry(dir);
    expect(registry.list().map((m) => m.id)).toEqual(["good", "also-good"]);
    expect(registry.get("loose")).toBeUndefined();
  });

  it("two folders with the same id: the later one in name order is left out", async () => {
    await folder("b", manifest("same", { name: "second" }));
    await folder("a", manifest("same", { name: "first" }));
    const registry = await folderRegistry(dir);
    expect(registry.list().map((m) => m.name)).toEqual(["first"]);
    expect(registry.get("same")?.dir).toBe(join(dir, "a"));
  });

  it("a folder that does not exist lists nothing", async () => {
    const registry = await folderRegistry(join(dir, "does-not-exist"));
    expect(registry.list()).toEqual([]);
    expect(registry.get("both")).toBeUndefined();
    await writeFile(join(dir, "a-file"), "");
    expect((await folderRegistry(join(dir, "a-file"))).list()).toEqual([]);
  });

  it("siteOf gives m-<id> and idOfSite reverses it and refuses board and settings", () => {
    expect(siteOf("both")).toBe("m-both");
    expect(idOfSite("m-both")).toBe("both");
    expect(idOfSite(siteOf("widget-only"))).toBe("widget-only");
    for (const host of ["board", "settings", "m-", "M-both", "m-Both", "m-a.b", `m-${"a".repeat(41)}`, "m-a/b", "both", "mm-both"]) {
      expect(idOfSite(host), host).toBeUndefined();
    }
    expect(idOfSite(`m-${"a".repeat(40)}`)).toBe("a".repeat(40));
  });

  it("the registry is read once and does not watch the folder", async () => {
    await folder("a", manifest("first"));
    const registry = await folderRegistry(dir);
    await folder("b", manifest("later"));
    expect(registry.list().map((m) => m.id)).toEqual(["first"]);
  });
});
