import { mkdtemp, readdir, readFile, rm, writeFile, utimes } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactError, artifactFetch, artifactFolder, artifactSiteFolder, convertArtifact, publicArtifact, readHtml, uuidOf } from "./artifact";
import { checkFolder } from "./check";

const fixture = join(__dirname, "../../../test/fixtures/artifacts/release-day.html");
const LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
const temps: string[] = [];
const temp = async () => {
  const dir = await mkdtemp(join(tmpdir(), "lobby-artifact-"));
  temps.push(dir);
  return dir;
};
afterEach(async () => { for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true }); });

const none = async (): Promise<Uint8Array> => { throw new Error("nothing should be fetched"); };
const serving = (files: Record<string, string>) => vi.fn(async (url: string): Promise<Uint8Array> => {
  const body = files[url];
  if (body === undefined) throw new Error(`not served: ${url}`);
  return Buffer.from(body);
});
const convert = (html: string, fetchFile: (url: string) => Promise<Uint8Array> = none) =>
  convertArtifact(html, { fetchFile, fileName: "page.html", version: "1" });
const textOf = (files: Map<string, string | Uint8Array>) => Object.fromEntries([...files].map(([k, v]) => [k, Buffer.from(v as Uint8Array).toString("utf8")]));

describe("readHtml", () => {
  it("gives back every byte of a page, whatever is in it", async () => {
    const page = `<!-- <script> --><p a='1' b=2 c>1 < 2 && x<y</p><script>if (a<b) "</p>"</script ><textarea><b></textarea><br/>end <`;
    for (const html of [page, await readFile(fixture, "utf8")]) {
      const again = readHtml(html).map((t) => t.kind === "start" ? t.raw + (t.body ?? "") + (t.close ?? "") : t.raw).join("");
      expect(again).toBe(html.replace("</script >", "</script>"));
    }
  });
});

describe("convertArtifact", () => {
  it("makes a folder that passes the import's check, with nothing inline left to run", async () => {
    const dir = await temp();
    const at = new Date(2026, 11, 22, 9);
    const file = join(dir, "release-day.html");
    await writeFile(file, await readFile(fixture));
    await utimes(file, at, at);
    const made = await artifactFolder(file, join(dir, "staging"), none);
    expect(made).toMatchObject({ id: "artifact-release-day", notes: [] });
    const report = await checkFolder(made.dir, LIMITS);
    expect(report.findings).toEqual([]);
    expect(report.microapp).toMatchObject({ name: "Release day", version: "2026.12.22", page: "index.html" });
    expect(JSON.parse(await readFile(join(made.dir, "lobby.json"), "utf8")).permissions).toEqual(["agent-read"]);
    const page = await readFile(join(made.dir, "index.html"), "utf8");
    expect(page).not.toMatch(/<style|<script(?![^>]*src=)/);
    expect(page.indexOf("runtime.js")).toBeLessThan(page.indexOf("<title>"));
    const handlers = await readFile(join(made.dir, "artifact/handlers.js"), "utf8");
    expect(handlers).toContain(`"show('all')"`);
    expect(handlers).toContain("get: () => toggle");
    expect((await readdir(join(made.dir, "artifact"))).filter((f) => f.endsWith(".svg"))).toHaveLength(1);
  });

  it("puts libraries, their imports and the page's fonts beside the page", async () => {
    const lib = "console.log(1)";
    const fetchFile = serving({
      "https://cdnjs.cloudflare.com/a/lib.js": lib,
      "https://unpkg.com/three/build/three.module.js": `import { x } from "./core.js"; export { x };`,
      "https://unpkg.com/three/build/core.js": `import "./three.module.js"; export const x = 1;`,
      "https://unpkg.com/three/jsm/orbit.js": `import { x } from "three"; export const o = x;`,
      "https://fonts.googleapis.com/css2?family=Inter&display=swap":
        `@font-face{src:url(https://fonts.gstatic.com/cy.woff2);unicode-range:U+0400-045F}@font-face{src:url(https://fonts.gstatic.com/la.woff2);unicode-range:U+0000-00FF}`,
      "https://fonts.gstatic.com/la.woff2": "font",
    });
    // A stylesheet imported by the page's own style, too.
    const own = await convert(`<style>@import url("https://fonts.googleapis.com/css2?family=Inter&display=swap") screen; p{color:red}</style>`, fetchFile);
    expect(Object.values(textOf(own.files)).some((t) => /^@import +"\d+\.css" screen; p{color:red}$/.test(t))).toBe(true);
    fetchFile.mockClear();
    const sri = `sha256-${createHash("sha256").update(lib).digest("base64")}`;
    const { files } = await convert(`<title>T</title><link href="https://fonts.googleapis.com/css2?family=Inter&amp;display=swap" rel="stylesheet">
      <script src="https://cdnjs.cloudflare.com/a/lib.js" integrity="${sri}" crossorigin></script>
      <script type="importmap">{"imports":{"three":"https://unpkg.com/three/build/three.module.js","three/addons/":"https://unpkg.com/three/jsm/"}}</script>
      <script type="module">import * as T from "three"; import { o } from "three/addons/orbit.js";</script>`, fetchFile);
    const all = Object.values(textOf(files)).join("\n");
    expect(all).not.toMatch(/from "three"|https:\/\/(unpkg|cdnjs|fonts)/);
    expect(fetchFile).toHaveBeenCalledTimes(6);   // each once, the Cyrillic font not at all
  });

  it("refuses a library that cannot be had or is not the one asked for, and goes on without a font", async () => {
    const page = (attrs: string) => `<script src="https://cdnjs.cloudflare.com/a.js"${attrs}></script>`;
    await expect(convert(page(""), serving({}))).rejects.toThrow(ArtifactError);
    await expect(convert(page(` integrity="sha384-AAAA"`), serving({ "https://cdnjs.cloudflare.com/a.js": "x" }))).rejects.toThrow(ArtifactError);
    await expect(convert(`<body><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X"><p>`, serving({}))).resolves.toBeDefined();
  });

  it("fetches from no other host", async () => {
    const { files } = await convert(`<body><script src="https://evil.example/a.js"></script><link rel="stylesheet" href="https://evil.example/a.css">
      <style>@import "https://evil.example/b.css"; p{background:url(https://evil.example/p.png)}</style>
      <script src="https://cdn.jsdelivr.net/gh/someone/x/a.js"></script><script src="https://cdnjs.cloudflare.com:8443/a.js"></script></body>`);
    expect(files.get("index.html")).not.toContain("evil.example");
  });

  it("says what will not work, and asks for Claude only when the page does", async () => {
    const { files, notes } = await convert(`<body><script>claude.use("mcp"); claude.use("downloads")</script></body>`);
    expect(notes).toHaveLength(2);
    expect(JSON.parse(files.get("lobby.json") as string).permissions).toBeUndefined();
  });

  it("refuses React code and what is not a page", async () => {
    await expect(convert(`<body><script type="text/babel">const A = () => <p/>;</script>`)).rejects.toThrow(/React/);
    await expect(convert("just words")).rejects.toThrow(ArtifactError);
    await expect(artifactFolder("/x/app.jsx", "/x", none)).rejects.toThrow(/React/);
  });

  it("gives names and ids the import takes", async () => {
    const made = async (title: string) => { const { id, name } = await convert(`<body><title>${title}</title>`); return { id, name }; };
    expect(await made("Lobby &amp; bar")).toEqual({ id: "artifact-artifact-lobby-bar", name: "Artifact: Lobby & bar" });
    for (const title of ["報告", "x".repeat(200), "\u202eabc", ""]) {
      const { id, name } = await made(title);
      expect(id).toMatch(/^[a-z0-9][a-z0-9-]{0,39}$/);
      expect([...name].length).toBeLessThanOrEqual(60);
      expect(name).not.toMatch(/\p{C}/u);
    }
    expect((await made("報告")).id).not.toBe((await made("計画")).id);
  });

  it("keeps a handler that is not JavaScript from spoiling the others", async () => {
    const { files } = await convert(`<body><b onclick="ok()"></b><b onclick="}{ no"></b></body>`);
    const text = files.get("artifact/handlers.js") as string;
    expect(text).toContain("ok()");
    expect(text).not.toContain("}{ no");
  });
});

describe("artifactFetch", () => {
  it("follows a redirect to an allowed host only", async () => {
    const answers: Record<string, () => Response> = {
      "https://unpkg.com/a": () => new Response(null, { status: 302, headers: { location: "/a@1/a.js" } }),
      "https://unpkg.com/a@1/a.js": () => new Response("ok"),
      "https://unpkg.com/b": () => new Response(null, { status: 302, headers: { location: "https://evil.example/b" } }),
    };
    const asked: string[] = [];
    const get = artifactFetch((async (url: URL) => { asked.push(String(url)); return answers[String(url)]!(); }) as unknown as typeof fetch);
    expect(Buffer.from(await get("https://unpkg.com/a")).toString()).toBe("ok");
    await expect(get("https://unpkg.com/b")).rejects.toThrow(ArtifactError);
    await expect(get("http://unpkg.com/a")).rejects.toThrow(ArtifactError);
    expect(asked).toEqual(["https://unpkg.com/a", "https://unpkg.com/a@1/a.js", "https://unpkg.com/b"]);
  });

  it("tries a dropped connection again the next way, and an answer that says no only once", async () => {
    const reset = vi.fn(async (): Promise<Response> => { throw new TypeError("fetch failed"); });
    const cut = vi.fn(async () => new Response(new ReadableStream({ pull(c) { c.error(new Error("ECONNRESET")); } })));
    const works = vi.fn(async () => new Response("ok"));
    expect(Buffer.from(await artifactFetch(reset, cut, works)("https://unpkg.com/a")).toString()).toBe("ok");
    await expect(artifactFetch(reset, reset)("https://unpkg.com/a")).rejects.toThrow(ArtifactError);
    const missing = vi.fn(async () => new Response("no", { status: 404 }));
    works.mockClear();
    await expect(artifactFetch(missing, works)("https://unpkg.com/a")).rejects.toThrow(ArtifactError);
    expect(works).not.toHaveBeenCalled();
  });
});

describe("a public artifact", () => {
  const ID = "00000000-0000-4000-8000-000000000001";
  const HOST = `https://${ID}.frame.claudeusercontent.com`;
  const PAGE = `<!doctype html><html><head><title>Gifts</title><!-- frame-runtime --><script>theirs()</script><!-- /frame-runtime -->
<link rel="stylesheet" href="css/style.css"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/x.css"></head>
<body style="background:url(img/back.png)"><img src="img/a b.png"><img src="img/gone.png"><a href="more.html">more</a>
<script src="js/app.js"></script><script type="module">import { a } from "./js/mod.js"; a();</script></body></html>`;
  const FILES: Record<string, string> = {
    "css/style.css": `@import "more.css"; body { background: url("../img/back.png") } @font-face { src: url(https://fonts.gstatic.com/f.woff2) }`,
    "css/more.css": "p { color: red }", "img/back.png": "back", "img/a b.png": "a", "img/named.png": "named",
    "js/app.js": `document.querySelector("img").src = "img/named.png"; const other = "img/none.png"; el.innerHTML = '<b onclick="go()">';`,
    "js/mod.js": `import "./deep/two.js"; import "https://unpkg.com/lib.js"; export const a = () => {};`, "js/deep/two.js": "two()",
  };
  const serving = (page = PAGE, files = FILES, status = 200) => vi.fn(async (url: URL): Promise<Response> => {
    if (url.href === `${HOST}/_f/current/`) return status === 200 ? new Response(null, { status: 302, headers: { location: "/_f/v1/" } }) : new Response("no", { status });
    if (url.href === `${HOST}/_f/v1/`) return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
    const body = url.origin === HOST ? files[decodeURIComponent(url.pathname.slice("/_f/v1/".length))] : "";
    return body === undefined ? new Response("no", { status: 404 }) : new Response(body);
  });
  const LINK = `https://claude.ai/artifact/${ID}`;

  it("is read from its own address, and every file it names keeps its place", async () => {
    const get = serving();
    const site = await publicArtifact(LINK, get);
    expect(site!.html).not.toContain("theirs");
    const made = await artifactSiteFolder(site!, await temp(), artifactFetch(get));
    expect((await checkFolder(made.dir, LIMITS)).findings).toEqual([]);
    const has = async (name: string) => (await readFile(join(made.dir, name), "utf8"));
    for (const name of ["img/back.png", "img/a b.png", "img/named.png", "js/deep/two.js"]) expect(await has(name)).toBe(FILES[name]);
    expect(await has("css/style.css")).toMatch(/@import "\.\.\/css\/more\.css";.*url\("\.\.\/img\/back\.png"\).*url\("\.\.\/artifact\/\d+\.woff2"\)/);
    expect(await has("js/mod.js")).toMatch(/import "\.\/\.\.\/js\/deep\/two\.js"; import "\.\/\.\.\/artifact\/\d+\.js"/);
    const page = await has("index.html");
    expect(page).toContain('href="css/style.css"');
    expect(page).toContain('data-lobby-src="js/app.js"');
    expect(await has("artifact/handlers.js")).toContain("go()");
    expect(made.notes).toEqual(["Some of its pictures or files may be missing.", "Its links to its other pages don't work."]);
    // Asked as Lobby, with nothing of the person's.
    const init = (get.mock.calls as unknown as [URL, RequestInit][])[0]![1];
    expect(init).toMatchObject({ credentials: "omit", headers: { "user-agent": "Lobby" } });
  });

  it("finds the pictures a script picks by number, and says when it can't", async () => {
    const files = Object.fromEntries(["1", "2", "3"].flatMap((n) => [[`img/lid${n}.webp`, n], [`img/lid${n}-s.webp`, n]]));
    const script = (more: string) => `<title>x</title><script>i.srcset = "img/lid"+lid+"-s.webp 780w, img/lid"+lid+".webp 1200w"; i.src = \`img/lid\${lid}.webp\`; ${more}</script>`;
    const add = async (page: string) => {
      const get = serving(page, files);
      return artifactSiteFolder((await publicArtifact(LINK, get))!, await temp(), artifactFetch(get));
    };
    const made = await add(script(""));
    expect((await readdir(join(made.dir, "img"))).sort()).toEqual(["lid1-s.webp", "lid1.webp", "lid2-s.webp", "lid2.webp", "lid3-s.webp", "lid3.webp"]);
    expect(made.notes).toEqual([]);
    expect((await add(script(`j.src = "img/" + who.name + ".png";`))).notes).toEqual(["Some of its pictures or files may be missing."]);
  });

  it("goes nowhere else for the page or its files, and writes nowhere else", async () => {
    const away = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://claude.ai/login" } }));
    expect(await publicArtifact(LINK, away)).toBeUndefined();
    expect(away).toHaveBeenCalledTimes(1);
    const page = `<title>x</title><img src="../../secret.png"><img src="/etc/x.png"><img src="https://evil.example/a.png"><img src="%2e%2e%2fup.png"><img src="lobby.json"><img src="artifact/runtime.js"><img src=".git/config">`;
    const get = serving(page);
    const made = await artifactSiteFolder((await publicArtifact(LINK, get))!, await temp(), artifactFetch(get));
    expect(get).toHaveBeenCalledTimes(2);
    expect((await readdir(made.dir)).sort()).toEqual(["artifact", "index.html", "lobby.json"]);
  });

  it("gives nothing for one that is not public, and refuses one whose script or stylesheet is missing", async () => {
    for (const status of [401, 403, 404]) expect(await publicArtifact(LINK, serving(PAGE, FILES, status))).toBeUndefined();
    const get = serving(PAGE, { ...FILES, "js/app.js": undefined as unknown as string });
    await expect(artifactSiteFolder((await publicArtifact(LINK, get))!, await temp(), artifactFetch(get))).rejects.toThrow("all of this artifact's files");
  });

  it("says a file of several can't be added alone", async () => {
    await expect(convert('<title>x</title><script src="app.js"></script>')).rejects.toThrow("Paste its claude.ai link");
    await expect(convert('<title>x</title><link rel="stylesheet" href="./style.css">')).rejects.toThrow("Paste its claude.ai link");
  });

  it("reads the id in a link both ways it is written", () => {
    expect(uuidOf("EGhxs6b1Yxi887rxBkLmMR")).toBe("6b78341d-bfc8-4c4f-939f-2481987dabf8");
    expect(uuidOf(ID)).toBe(ID);
    for (const id of ["made-up", "0OIl0OIl0OIl0OIl0OIl", "", "z".repeat(40)]) expect(uuidOf(id)).toBeUndefined();
  });
});
