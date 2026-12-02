import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { folderRegistry } from "../microapps/registry";

vi.mock("electron", () => ({ protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() } }));

const { handler, policyFor } = await import("./scheme");

const fixtures = join(__dirname, "../../../test/fixtures/microapps");

// Task 24's policy, written out, for a microapp's site and for the settings view.
const TASK_24 = "default-src 'none'; script-src lobby-app://m-net-probe; style-src lobby-app://m-net-probe; img-src lobby-app://m-net-probe; font-src lobby-app://m-net-probe; connect-src lobby-app://m-net-probe; frame-src 'none'; form-action 'none'; base-uri 'none'";
const SETTINGS = "default-src 'none'; script-src lobby-app://settings; style-src lobby-app://settings; img-src lobby-app://settings; font-src lobby-app://settings; connect-src lobby-app://settings; frame-src 'none'; form-action 'none'; base-uri 'none'";
const ONE_DOMAIN = "default-src 'none'; script-src lobby-app://m-net-probe; style-src lobby-app://m-net-probe; img-src lobby-app://m-net-probe https://granted.example.com; font-src lobby-app://m-net-probe https://granted.example.com; connect-src lobby-app://m-net-probe https://granted.example.com wss://granted.example.com; media-src https://granted.example.com; frame-src 'none'; form-action 'none'; base-uri 'none'";

const REFUSED = ["localhost", "127.0.0.1", "printer.local", "a.example.com; script-src *", "*.example.com", "b.example.com:443", "c example.com"];

let empty: string;

beforeEach(async () => {
  empty = await mkdtemp(join(tmpdir(), "lobby-scheme-"));
});

afterEach(async () => {
  await rm(empty, { recursive: true, force: true });
});

// The directives of a policy by name, each with its sources.
const directives = (policy: string) =>
  new Map(policy.split("; ").map((d) => { const [name, ...sources] = d.split(" "); return [name!, sources]; }));

describe("policyFor", () => {
  it("policyFor with no domains equals Task 24's policy", () => {
    expect(policyFor("m-net-probe")).toBe(TASK_24);
    expect(policyFor("m-net-probe", [])).toBe(TASK_24);
    expect(policyFor("settings")).toBe(SETTINGS);
    expect(policyFor("settings", [])).toBe(SETTINGS);
    expect(policyFor("m-net-probe", ["localhost", "127.0.0.1", "a.example.com; script-src *"])).toBe(TASK_24);
  });

  it("policyFor never puts a domain under script-src", () => {
    expect(policyFor("m-net-probe", ["granted.example.com"])).toBe(ONE_DOMAIN);
    const policy = directives(policyFor("m-net-probe", ["granted.example.com", "off.example.com", "granted.example.com"]));
    for (const name of ["script-src", "style-src", "default-src", "frame-src", "form-action", "base-uri"]) {
      expect(policy.get(name), name).toEqual(directives(TASK_24).get(name));
    }
    expect(policy.get("connect-src")).toEqual(["lobby-app://m-net-probe", "https://granted.example.com", "https://off.example.com",
      "wss://granted.example.com", "wss://off.example.com"]);
    expect(policy.get("media-src")).toEqual(["https://granted.example.com", "https://off.example.com"]);
  });
});

describe("handler", () => {
  const get = (serve: (request: Request) => Promise<Response>, url: string, method = "GET") =>
    serve(new Request(url, { method })).then((r) => ({ status: r.status, policy: r.headers.get("content-security-policy") }));

  it("a domain in grants.json that isAllowedDomain refuses is left out of the header", async () => {
    const registry = await folderRegistry(fixtures);
    const serve = handler({ registry, pagesDir: empty, designDir: empty, domainsOf: () => [...REFUSED, "granted.example.com"] });
    const { status, policy } = await get(serve, "lobby-app://m-net-probe/widget.html");
    expect(status).toBe(200);
    expect(policy).toBe(`${ONE_DOMAIN}; sandbox allow-scripts`);
    for (const name of REFUSED) expect(policy).not.toContain(name);
  });

  it("domainsOf is asked on every response of a microapp's site, 404 and 405 included, and never for the board or settings", async () => {
    const registry = await folderRegistry(fixtures);
    const asked: string[] = [];
    let domains = ["granted.example.com"];
    const serve = handler({ registry, pagesDir: empty, designDir: empty, domainsOf: (id) => { asked.push(id); return domains; } });

    expect(await get(serve, "lobby-app://m-net-probe/widget.html")).toEqual({ status: 200, policy: `${ONE_DOMAIN}; sandbox allow-scripts` });
    expect(await get(serve, "lobby-app://m-net-probe/missing.js")).toEqual({ status: 404, policy: `${ONE_DOMAIN}; sandbox allow-scripts` });
    expect(await get(serve, "lobby-app://m-net-probe/widget.html", "POST")).toEqual({ status: 405, policy: `${ONE_DOMAIN}; sandbox allow-scripts` });
    domains = [];
    expect(await get(serve, "lobby-app://m-net-probe/widget.html")).toEqual({ status: 200, policy: `${TASK_24}; sandbox allow-scripts` });
    expect(asked).toEqual(["net-probe", "net-probe", "net-probe", "net-probe"]);

    domains = ["granted.example.com"];
    expect((await get(serve, "lobby-app://settings/")).policy).toBe(SETTINGS);
    expect((await get(serve, "lobby-app://settings/", "POST")).policy).toBe(SETTINGS);
    expect((await get(serve, "lobby-app://board/")).policy).not.toContain("example.com");
    expect(asked).toHaveLength(4);
  });

  it("an icon that is not a png or an svg gets 404 from the board's /_icons/, and a png and an svg are served as image/png and image/svg+xml", async () => {
    // One microapp per icon file, each in its own folder under `empty`.
    const icons: Record<string, string> = { "as-png": "icon.png", "as-svg": "icon.svg", "as-upper": "ICON.PNG", "as-html": "icon.html",
      "as-js": "icon.js", "as-none": "icon", "as-link": "link.png" };
    for (const [id, icon] of Object.entries(icons)) {
      const at = join(empty, id);
      await mkdir(at);
      await writeFile(join(at, "lobby.json"), JSON.stringify({ id, name: id, version: "1.0.0", description: "", icon, page: "page.html" }));
      await writeFile(join(at, "page.html"), "<!doctype html><title>Fixture</title>");
      if (icon === "link.png") await symlink("page.html", join(at, icon));
      else await writeFile(join(at, icon), "made-up icon bytes");
    }
    const registry = await folderRegistry(empty);
    const serve = handler({ registry, pagesDir: empty, designDir: empty });
    const icon = (id: string) => serve(new Request(`lobby-app://board/_icons/${id}`)).then((r) => ({ status: r.status, type: r.headers.get("content-type") }));

    expect(await icon("as-png")).toEqual({ status: 200, type: "image/png" });
    expect(await icon("as-svg")).toEqual({ status: 200, type: "image/svg+xml" });
    expect(await icon("as-upper")).toEqual({ status: 200, type: "image/png" });
    // The type is taken from the file the icon resolves to, so a .png link to a page is refused too.
    for (const id of ["as-html", "as-js", "as-none", "as-link"]) expect(await icon(id), id).toEqual({ status: 404, type: null });
  });

  it("without domainsOf a microapp's site gets Task 24's policy, as before", async () => {
    const registry = await folderRegistry(fixtures);
    const serve = handler({ registry, pagesDir: empty, designDir: empty });
    expect(await get(serve, "lobby-app://m-net-probe/widget.html")).toEqual({ status: 200, policy: `${TASK_24}; sandbox allow-scripts` });
  });
});
