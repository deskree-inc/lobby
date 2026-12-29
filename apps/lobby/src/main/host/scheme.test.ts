import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { folderRegistry } from "../microapps/registry";

vi.mock("electron", () => ({ protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() } }));

const { clearPageStorage, connectionsFor, FULL_PAGE_HEADER, fullPageMark, handler, policyFor } = await import("./scheme");

const fixtures = join(__dirname, "../../../test/fixtures/microapps");

// Task 24's policy, written out, for a microapp's site and for the settings view.
const TASK_24 = "default-src 'none'; script-src lobby-app://m-net-probe; style-src lobby-app://m-net-probe; img-src lobby-app://m-net-probe data: blob:; font-src lobby-app://m-net-probe; connect-src lobby-app://m-net-probe; frame-src 'none'; form-action 'none'; base-uri 'none'";
const SETTINGS = "default-src 'none'; script-src lobby-app://settings; style-src lobby-app://settings; img-src lobby-app://settings; font-src lobby-app://settings; connect-src lobby-app://settings; frame-src 'none'; form-action 'none'; base-uri 'none'";
const ONE_DOMAIN = "default-src 'none'; script-src lobby-app://m-net-probe; style-src lobby-app://m-net-probe; img-src lobby-app://m-net-probe data: blob: https://granted.example.com; font-src lobby-app://m-net-probe https://granted.example.com; connect-src lobby-app://m-net-probe https://granted.example.com wss://granted.example.com; media-src https://granted.example.com; frame-src 'none'; form-action 'none'; base-uri 'none'";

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

  it("the transport site serves its page and built assets under its own policy, and nothing else", async () => {
    const registry = await folderRegistry(fixtures);
    await mkdir(join(empty, "transport"));
    await writeFile(join(empty, "transport", "index.html"), "<!doctype html><title>Transport</title>");
    await mkdir(join(empty, "assets"));
    await writeFile(join(empty, "assets", "transport-1.js"), "export {};");
    await mkdir(join(empty, "design"));
    await writeFile(join(empty, "design", "tokens.css"), ":root {}");
    const serve = handler({ registry, pagesDir: empty, designDir: join(empty, "design"), domainsOf: () => ["granted.example.com"] });
    const TRANSPORT = policyFor("transport");
    expect(TRANSPORT).toBe(SETTINGS.replaceAll("lobby-app://settings", "lobby-app://transport"));

    expect(await get(serve, "lobby-app://transport/")).toEqual({ status: 200, policy: TRANSPORT });
    expect(await get(serve, "lobby-app://transport/assets/transport-1.js")).toEqual({ status: 200, policy: TRANSPORT });
    // No design files, no icons, no other page and no folder listing; and only GET.
    for (const path of ["_lobby/tokens.css", "_icons/net-probe", "index.html", "transport/index.html", "assets/", "assets/missing.js",
      "settings/", "../transport/index.html"]) {
      expect(await get(serve, `lobby-app://transport/${path}`), path).toEqual({ status: 404, policy: TRANSPORT });
    }
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect(await get(serve, "lobby-app://transport/", method), method).toEqual({ status: 405, policy: TRANSPORT });
    }
  });

  it("the tasks site serves its page, built assets and design files under its own policy, and nothing else", async () => {
    const registry = await folderRegistry(fixtures);
    for (const site of ["tasks", "board", "settings"]) {
      await mkdir(join(empty, site));
      await writeFile(join(empty, site, "index.html"), `<!doctype html><title>${site}</title>`);
    }
    await mkdir(join(empty, "assets"));
    await writeFile(join(empty, "assets", "tasks-1.js"), "export {};");
    await mkdir(join(empty, "design"));
    await writeFile(join(empty, "design", "tokens.css"), ":root {}");
    const serve = handler({ registry, pagesDir: empty, designDir: join(empty, "design"), domainsOf: () => ["granted.example.com"] });
    const TASKS = policyFor("tasks");
    expect(TASKS).toBe(SETTINGS.replaceAll("lobby-app://settings", "lobby-app://tasks"));

    const page = await serve(new Request("lobby-app://tasks/"));
    expect({ status: page.status, policy: page.headers.get("content-security-policy") }).toEqual({ status: 200, policy: TASKS });
    expect(await page.text()).toContain("<title>tasks</title>");
    expect(await get(serve, "lobby-app://tasks/_lobby/tokens.css")).toEqual({ status: 200, policy: TASKS });
    expect(await get(serve, "lobby-app://tasks/assets/tasks-1.js")).toEqual({ status: 200, policy: TASKS });
    // Neither the board's nor the settings view's page, no icons, no folder listing; and only GET.
    for (const path of ["board/index.html", "settings/index.html", "tasks/index.html", "index.html", "_icons/net-probe",
      "_lobby/other.css", "assets/", "assets/missing.js", "../board/index.html"]) {
      expect(await get(serve, `lobby-app://tasks/${path}`), path).toEqual({ status: 404, policy: TASKS });
    }
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect(await get(serve, "lobby-app://tasks/", method), method).toEqual({ status: 405, policy: TASKS });
    }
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

  it("only the host's marked load of the full page of a microapp that declares camera or microphone gets its own origin", async () => {
    const registry = await folderRegistry(fixtures);
    const serve = handler({ registry, pagesDir: empty, designDir: empty });
    const policy = (url: string, mark?: string) => serve(new Request(url, mark === undefined ? {} : { headers: { [FULL_PAGE_HEADER]: mark } }))
      .then((r) => r.headers.get("content-security-policy"));
    const opaque = (site: string) => `${policyFor(site)}; sandbox allow-scripts`;
    const own = (site: string) => `${policyFor(site)}; sandbox allow-scripts allow-same-origin`;

    expect(await policy("lobby-app://m-media-probe/page.html", fullPageMark())).toBe(own("m-media-probe"));
    expect(await policy("lobby-app://m-full-manifest/page.html", fullPageMark())).toBe(own("m-full-manifest"));
    // Not the host's load: no mark, or a value never made.
    expect(await policy("lobby-app://m-media-probe/page.html")).toBe(opaque("m-media-probe"));
    expect(await policy("lobby-app://m-media-probe/page.html", "")).toBe(opaque("m-media-probe"));
    expect(await policy("lobby-app://m-media-probe/page.html", "0".repeat(64))).toBe(opaque("m-media-probe"));
    // A mark serves once: the same header sent again, as Chromium does going back to the entry or reloading it,
    // gets an opaque document.
    const mark = fullPageMark();
    expect(await policy("lobby-app://m-media-probe/page.html", mark)).toBe(own("m-media-probe"));
    expect(await policy("lobby-app://m-media-probe/page.html", mark)).toBe(opaque("m-media-probe"));
    // Not the full page: its widget and its other files, even with a mark, which is taken back all the same.
    for (const file of ["widget.html", "page.js"]) {
      const used = fullPageMark();
      expect(await policy(`lobby-app://m-media-probe/${file}`, used), file).toBe(opaque("m-media-probe"));
      expect(await policy("lobby-app://m-media-probe/page.html", used), file).toBe(opaque("m-media-probe"));
    }
    // A microapp that declares neither, even with a mark.
    expect(await policy("lobby-app://m-keeps-state/page.html", fullPageMark())).toBe(opaque("m-keeps-state"));
    expect(await policy("lobby-app://m-page-only/page.html", fullPageMark())).toBe(opaque("m-page-only"));
  });

  it("a microapp's documents are served with a list that allows no peer connection, but for the marked full page with the switch on", async () => {
    const registry = await folderRegistry(fixtures);
    let on = true;
    const serve = handler({ registry, pagesDir: empty, designDir: empty, peersOf: () => on });
    const list = (url: string, mark?: string, method = "GET") =>
      serve(new Request(url, { method, ...(mark === undefined ? {} : { headers: { [FULL_PAGE_HEADER]: mark } }) })).then((r) => r.headers.get("connection-allowlist"));
    const blocked = "(response-origin); redirects=allow; webrtc=block";
    const allowed = "(response-origin); redirects=allow; webrtc=allow";
    expect([connectionsFor(false), connectionsFor(true)]).toEqual([blocked, allowed]);
    const page = "lobby-app://m-peer-probe/page.html";

    expect(await list(page, fullPageMark())).toBe(allowed);
    // Not the host's load, a mark used before, and every other document of the microapp, its host page included.
    expect(await list(page)).toBe(blocked);
    const mark = fullPageMark();
    expect(await list(page, mark)).toBe(allowed);
    expect(await list(page, mark)).toBe(blocked);
    for (const file of ["widget.html", "page.js", "nothing.html", "_lobby/tokens.css"]) {
      expect(await list(`lobby-app://m-peer-probe/${file}`, fullPageMark()), file).toBe(blocked);
    }
    expect(await list("lobby-app://m-session-probe/_lobby/host.html", fullPageMark())).toBe(blocked);
    expect(await list(page, undefined, "POST")).toBe(blocked);
    // The switch off, asked on every load, and a handler that is not told of the switch at all.
    on = false;
    expect(await list(page, fullPageMark())).toBe(blocked);
    const untold = handler({ registry, pagesDir: empty, designDir: empty });
    const response = await untold(new Request(page, { headers: { [FULL_PAGE_HEADER]: fullPageMark() } }));
    expect(response.headers.get("connection-allowlist")).toBe(blocked);
  });

  it("the engine's list names a microapp's own site and the domains it holds at that load, and no other", async () => {
    const registry = await folderRegistry(fixtures);
    let held = ["granted.example.com"];
    const serve = handler({ registry, pagesDir: empty, designDir: empty, domainsOf: () => held });
    const list = async () => (await serve(new Request("lobby-app://m-net-probe/widget.html"))).headers.get("connection-allowlist");
    expect(await list()).toBe('(response-origin "https://granted.example.com/*" "wss://granted.example.com/*"); redirects=allow; webrtc=block');
    held = [];
    expect(await list()).toBe("(response-origin); redirects=allow; webrtc=block");
    // Only a name isAllowedDomain accepts gets into the header, whoever passed it, each once.
    expect(connectionsFor(false, ["a.example.com", "*", 'x" "*://*:*/*', "a.example.com", "127.0.0.1"])).toBe('(response-origin "https://a.example.com/*" "wss://a.example.com/*"); redirects=allow; webrtc=block');
  });

  it("host.html is one script tag for host.js under the microapp's sandboxed policy", async () => {
    // A microapp of the test's own that declares shared sessions and the camera, granted one domain, and holds a
    // _lobby/host.html file of its own.
    const dir = join(empty, "both-probe");
    await mkdir(join(dir, "_lobby"), { recursive: true });
    await writeFile(join(dir, "lobby.json"), JSON.stringify({ id: "both-probe", name: "Both probe", version: "1.0.0", description: "",
      page: "page.html", permissions: ["camera"], network: ["granted.example.com"], sharedSessions: true }));
    await writeFile(join(dir, "page.html"), "<p>page</p>");
    await writeFile(join(dir, "host.js"), "");
    await writeFile(join(dir, "_lobby", "host.html"), "<p>the microapp's own</p>");
    const registry = await folderRegistry(empty);
    expect(registry.get("both-probe")?.declared).toEqual(["camera", "shared-sessions"]);
    const serve = handler({ registry, pagesDir: empty, designDir: empty, domainsOf: () => ["granted.example.com"] });
    const opaque = `${policyFor("m-both-probe", ["granted.example.com"])}; sandbox allow-scripts`;

    for (const headers of [{}, { [FULL_PAGE_HEADER]: fullPageMark() }] as Record<string, string>[]) {
      const response = await serve(new Request("lobby-app://m-both-probe/_lobby/host.html", { headers }));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      const policy = response.headers.get("content-security-policy")!;
      expect(policy).toBe(opaque);
      expect(policy.endsWith("; sandbox allow-scripts")).toBe(true);
      expect(policy).not.toContain("allow-same-origin");
      const body = await response.text();
      expect(body).toBe('<!doctype html><script src="/host.js"></script>\n');
      expect(body.match(/<script/g)).toHaveLength(1);
    }
    expect(await get(serve, "lobby-app://m-both-probe/_lobby/host.html", "POST")).toEqual({ status: 405, policy: opaque });
    // The fixture that holds a host.js gets the same document.
    const fixtureServe = handler({ registry: await folderRegistry(fixtures), pagesDir: empty, designDir: empty });
    const probe = await fixtureServe(new Request("lobby-app://m-session-probe/_lobby/host.html"));
    expect(probe.status).toBe(200);
    expect(probe.headers.get("content-security-policy")).toBe(`${policyFor("m-session-probe")}; sandbox allow-scripts`);
    expect(await probe.text()).toBe('<!doctype html><script src="/host.js"></script>\n');
    expect((await fixtureServe(new Request("lobby-app://m-session-probe/host.js"))).status).toBe(200);
  });

  it("host.html is not served for a microapp that does not declare shared sessions", async () => {
    const registry = await folderRegistry(fixtures);
    const serve = handler({ registry, pagesDir: empty, designDir: empty });
    for (const id of ["page-only", "media-probe", "tool-probe"]) {
      expect(await get(serve, `lobby-app://m-${id}/_lobby/host.html`), id).toEqual({ status: 404, policy: `${policyFor(`m-${id}`)}; sandbox allow-scripts` });
    }
    // Lobby's other files inside a site are as before.
    expect((await get(serve, "lobby-app://m-page-only/_lobby/nothing.html")).status).toBe(404);
  });

  it("without domainsOf a microapp's site gets Task 24's policy, as before", async () => {
    const registry = await folderRegistry(fixtures);
    const serve = handler({ registry, pagesDir: empty, designDir: empty });
    expect(await get(serve, "lobby-app://m-net-probe/widget.html")).toEqual({ status: 200, policy: `${TASK_24}; sandbox allow-scripts` });
  });
});

describe("clearPageStorage", () => {
  it("clears every web storage of the microapp's own site, and only that site", async () => {
    const clearStorageData = vi.fn(async () => undefined);
    await clearPageStorage({ clearStorageData } as unknown as Session, "media-probe");
    // No list of storages: every kind is cleared, the origin private file system included.
    expect(clearStorageData.mock.calls).toEqual([[{ origin: "lobby-app://m-media-probe" }]]);
  });
});
