// Turns a Claude artifact, one HTML file the person downloaded, into a microapp's folder (ADR 0087). A microapp's page
// loads files of its own folder and nothing else, while an artifact is one page of inline script and style that loads
// libraries and fonts from a few public hosts. So each inline script and style becomes a file, each library, font and
// data: picture is put beside them, and artifact-runtime.js gives the page the rest. Nothing of the artifact runs here:
// its text is read, rewritten and written out, and the folder then goes through the same check and review as any other.
import { createHash, getHashes } from "node:crypto";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { get } from "node:https";
import { dirname, extname, join } from "node:path";
import { Readable } from "node:stream";
import { Script } from "node:vm";
import runtime from "./artifact-runtime.js?raw";

// Where an artifact comes from: its .html file on this machine, or its claude.ai link.
// `claude`: when it is not public, the person's Claude Code may be opened to save it.
export type ArtifactFrom = { path: string } | { url: string; claude?: boolean };
// The link's artifact is not public, and `claude` was not given.
export class PrivateArtifact extends Error {}

// Every message is fixed words: none holds anything from the file, an address or a Node error.
export class ArtifactError extends Error {}
const NOT_HTML = "Choose the artifact's .html file, or paste its claude.ai link.";
const REACT = "This artifact is React code, which Lobby can't run as it is. Ask Claude to make it one HTML page, then add that.";
const NOT_READ = "Lobby couldn't read that file.";
const TOO_BIG = "This file is over 25 MB.";
const NOT_FETCHED = "Lobby couldn't download a library this artifact uses. Check your connection, then try again.";
const NOT_WHOLE = "Lobby couldn't download all of this artifact's files. Check your connection, then try again.";
const HAS_FILES = "This artifact has more files than this one, so it can't be added from it. Paste its claude.ai link instead.";
const TOO_MUCH = "The libraries this artifact uses are too large.";

const MAX_HTML = 25 * 1024 * 1024;
const MAX_FETCHED = 40 * 1024 * 1024;
const MAX_FILES = 600;
const MAX_HOPS = 5;
const PARALLEL = 24;
const FETCH_TIMEOUT_MS = 30_000;

// What an artifact may load on claude.ai (code.claude.com/docs/en/artifacts, "Page constraints"), and so all Lobby
// ever fetches for one.
const HOSTS: Record<string, RegExp> = {
  "cdnjs.cloudflare.com": /^\//,
  "cdn.jsdelivr.net": /^\/(npm|pyodide|gh\/python-visualization)\//,
  "unpkg.com": /^\//,
  "cdn.tailwindcss.com": /^\//,
  "code.jquery.com": /^\//,
  "cdn.plot.ly": /^\//,
  "fonts.googleapis.com": /^\//,
  "fonts.gstatic.com": /^\//,
};
// Google Fonts answers with woff2 only to a browser it knows.
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

export interface Artifact {
  id: string; name: string;
  files: Map<string, string | Uint8Array>;     // by path in the folder, lobby.json among them
  notes: string[];                             // what will not work in Lobby, in fixed words
}
export type FetchFile = (url: string) => Promise<Uint8Array>;
type Fetcher = (url: URL, init: { redirect: "manual"; credentials: "omit"; headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

function allowed(address: string, base?: string): URL | undefined {
  try {
    const url = new URL(address, base);
    const path = Object.hasOwn(HOSTS, url.hostname) ? HOSTS[url.hostname] : undefined;
    return url.protocol === "https:" && url.port === "" && url.username === "" && url.password === "" && path?.test(url.pathname) ? url : undefined;
  } catch {
    return undefined;
  }
}

type Permit = (address: string, base?: string) => URL | undefined;
type Fetched = { bytes: Uint8Array; url: URL; type: string };

// One file from one of the hosts above. A redirect (unpkg's to an exact version) is followed only to one of them.
export function artifactFetch(...fetchers: Fetcher[]): FetchFile {
  return async (address) => {
    const got = await fetchFrom(address, allowed, BROWSER, fetchers);
    if (got === undefined) throw new ArtifactError(NOT_FETCHED);
    return got.bytes;
  };
}

// Undefined when the host answers that it won't give it. A connection that fails is tried again with each fetcher in
// turn; an answer, whatever it says, is not.
async function fetchFrom(address: string, permit: Permit, agent: string, fetchers: Fetcher[]): Promise<Fetched | undefined> {
  for (const fetcher of fetchers) {
    try {
      return await fetchOne(address, permit, agent, fetcher);
    } catch (e) {
      if (e instanceof ArtifactError) throw e;
    }
  }
  throw new ArtifactError(NOT_FETCHED);
}

async function fetchOne(address: string, permit: Permit, agent: string, fetcher: Fetcher): Promise<Fetched | undefined> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  let url = permit(address);
  for (let hop = 0; url !== undefined && hop <= MAX_HOPS; hop++) {
    const res = await fetcher(url, { redirect: "manual", credentials: "omit", headers: { "user-agent": agent }, signal });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      url = permit(res.headers.get("location") ?? "", url.href);
      continue;
    }
    if (!res.ok || res.body === null) {
      await res.body?.cancel();
      return undefined;
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.length;
      if (size > MAX_FETCHED) throw new ArtifactError(TOO_MUCH);
      parts.push(part);
    }
    return { bytes: Buffer.concat(parts), url, type: res.headers.get("content-type") ?? "" };
  }
  return undefined;
}

// Node's https with the key exchanges from before the post-quantum ones. Some networks reset a connection that opens
// with the newer, larger hello, which fetch always sends (seen on macOS, 2026-12-22).
export const olderHandshake: Fetcher = (url, init) => new Promise((resolve, reject) => {
  get(url, { ecdhCurve: "X25519:P-256", headers: init.headers, signal: init.signal }, (res) => {
    const headers = Object.fromEntries((["location", "content-type"] as const).flatMap((h) => (res.headers[h] === undefined ? [] : [[h, res.headers[h]]])));
    resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status: res.statusCode ?? 502, headers }));
  }).on("error", reject);
});

// ---- A public artifact's page ----

// The page of an artifact that anyone with the link can open, and the way to the other files it has.
export interface Site { html: string; base: URL; fetchFile(url: URL): Promise<Uint8Array | undefined> }

// Where claude.ai serves an artifact's own files, which Claude Code names for a public one: a host of the artifact's
// own, from the id in its link. Asked with no login or cookie, so an artifact that is not public gives undefined.
export async function publicArtifact(link: string, ...fetchers: Fetcher[]): Promise<Site | undefined> {
  const id = uuidOf(link.slice(link.lastIndexOf("/") + 1));
  if (id === undefined) return undefined;
  const origin = `https://${id}.frame.claudeusercontent.com`;
  const under = (path: RegExp): Permit => (address, base) => {
    try {
      const url = new URL(address, base);
      return url.origin === origin && url.username === "" && url.password === "" && path.test(url.pathname) ? url : undefined;
    } catch {
      return undefined;
    }
  };
  const page = await fetchFrom(`${origin}/_f/current/`, under(/^\/_f\/[\w.-]+\/$/), "Lobby", fetchers);
  if (page === undefined || !/^text\/html\b/i.test(page.type)) return undefined;
  // claude.ai's own script, which talks to the page around it there.
  const html = Buffer.from(page.bytes).toString("utf8").replace(/<!-- frame-runtime -->[^]*?<!-- \/frame-runtime -->/, "");
  return { html, base: page.url, fetchFile: async (url) => (await fetchFrom(url.href, under(/^\/_f\//), "Lobby", fetchers))?.bytes };
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
// A link carries the artifact's id as a UUID, or as the same number in base 58.
export function uuidOf(id: string): string | undefined {
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return id.toLowerCase();
  let n = 0n;
  for (const c of id) {
    const digit = BASE58.indexOf(c);
    if (digit === -1) return undefined;
    n = n * 58n + BigInt(digit);
  }
  const hex = n.toString(16).padStart(32, "0");
  return id.length >= 16 && hex.length === 32 ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5") : undefined;
}

// ---- Reading HTML ----

type Attr = { name: string; value: string };
type Token = { kind: "text"; raw: string } | { kind: "end"; name: string; raw: string }
  | { kind: "start"; name: string; attrs: Attr[]; raw: string; body?: string; close?: string };   // body: a raw-text element's
const RAW_TEXT = ["script", "style", "textarea", "title"];
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

const decode = (text: string) => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp));/gi, (all, hex, dec, name) => {
  if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? all;
  const code = hex === undefined ? Number(dec) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
const encode = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

// The page as the tags and the text between them, in order. Joined again, the raws and bodies are the page.
export function readHtml(html: string): Token[] {
  const out: Token[] = [];
  let at = 0;
  let text = 0;
  const flush = (to: number) => { if (to > text) out.push({ kind: "text", raw: html.slice(text, to) }); };
  while (at < html.length) {
    const lt = html.indexOf("<", at);
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      at = end === -1 ? html.length : end + 3;
      continue;
    }
    const tag = /<(\/?)([a-zA-Z][^\s/>]*)/y;
    tag.lastIndex = lt;
    const m = tag.exec(html);
    if (m === null) {
      at = lt + 1;
      continue;
    }
    const name = m[2]!.toLowerCase();
    const attrs: Attr[] = [];
    let p = tag.lastIndex;
    for (;;) {
      while (p < html.length && /[\s/]/.test(html[p]!)) p++;
      if (p >= html.length || html[p] === ">") break;
      const attr = /([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;
      attr.lastIndex = p;
      const a = attr.exec(html)!;
      const key = a[1]!.toLowerCase();
      if (!attrs.some((x) => x.name === key)) attrs.push({ name: key, value: decode(a[2] ?? a[3] ?? a[4] ?? "") });
      p = attr.lastIndex;
    }
    if (p >= html.length) break;   // a tag never closed: the rest is text
    flush(lt);
    at = text = p + 1;
    const raw = html.slice(lt, at);
    if (m[1] === "/") {
      out.push({ kind: "end", name, raw });
      continue;
    }
    const token: Token = { kind: "start", name, attrs, raw };
    if (RAW_TEXT.includes(name) && !raw.endsWith("/>")) {
      const close = new RegExp(`</${name}[\\s/>]`, "gi");
      close.lastIndex = at;
      const end = close.exec(html)?.index ?? html.length;
      const gt = html.indexOf(">", end);
      token.body = html.slice(at, end);
      at = text = gt === -1 ? html.length : gt + 1;
      token.close = `</${name}>`;
    }
    out.push(token);
  }
  flush(html.length);
  return out;
}

const attrOf = (attrs: Attr[], name: string) => attrs.find((a) => a.name === name)?.value;
const tagOf = (name: string, attrs: Attr[]) => `<${name}${attrs.map((a) => ` ${a.name}="${encode(a.value)}"`).join("")}>`;

// ---- Converting ----

const EXTENSIONS: Record<string, string> = {
  "image/png": ".png", "image/svg+xml": ".svg", "image/jpeg": ".jpg", "image/jpg": ".jpg", "image/gif": ".gif", "image/webp": ".webp",
  "font/woff2": ".woff2", "application/font-woff2": ".woff2", "application/x-font-woff2": ".woff2", "font/woff": ".woff",
  "application/font-woff": ".woff", "font/ttf": ".ttf", "font/otf": ".otf",
};
const DATA_BASE64 = /data:((?:image|font|application)\/[a-z0-9.+-]+)(?:;charset=[\w-]+)?;base64,([A-Za-z0-9+/]{16,}={0,2})/gi;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;
const CSS_IMPORT = /(@import\s+)(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?([^;]*);/gi;
const IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])([^"'\n]+)\2/g;
const LIBRARY_STRING = /(["'`])(https:\/\/[^"'`\s$\\]+\.(?:js|mjs|css)(?:\?[^"'`\s$\\]*)?)\1/g;
const CLASSIC = ["", "text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript", "application/x-javascript"];

// What claude.ai gives an artifact that Lobby has nothing for, by how its script asks for it.
const MISSING: [RegExp, string][] = [
  [/\.use\(\s*["'`]mcp["'`]/, "Its connectors work only on claude.ai."],
  [/\.use\(\s*["'`](?:db|artifact|self|room|assets|comments|files|user)["'`]/, "Data it keeps or shares on claude.ai isn't here."],
  [/\.use\(\s*["'`]downloads["'`]|\.download\s*=/, "It can't save files."],
  [/\.use\(\s*["'`](?:camera|microphone|dictation|speech|tts|motion|desktop)["'`]|getUserMedia|SpeechRecognition/, "It can't use the camera, the microphone or speech."],
];
const MEDIA = "(?:png|jpe?g|gif|webp|avif|svg|mp3|wav|ogg|m4a|mp4|webm|json|csv)";
const PICKS_FILES = new RegExp(`\`[^\`\\n]*\\$\\{[^\`\\n]*\\.${MEDIA}\\b[^\`\\n]*\`|\\+\\s*["'\`][\\w./-]*\\.${MEDIA}\\b`);
// A path with one value put in its middle: "img/lid" + n + ".webp", or `img/lid${n}.webp`.
const NUMBERED = [new RegExp(`([\\w./-]+)["'\`]\\s*\\+\\s*[\\w.$[\\]]{1,40}\\s*\\+\\s*["'\`]([\\w./-]*\\.${MEDIA})\\b`, "g"),
  new RegExp(`([\\w./-]+)\\$\\{[^}\`]{1,60}\\}([\\w./-]*\\.${MEDIA})\\b`, "g")];
const MAX_NUMBER = 60;
// The paths of a srcset a script holds.
const SIZED = new RegExp(`([\\w./-]+\\.${MEDIA})\\s+\\d+(?:\\.\\d+)?[wx]\\b`, "g");
const FILES_MISSING = "Some of its pictures or files may be missing.";
const PAGES_MISSING = "Its links to its other pages don't work.";
// A file of the artifact's own that a script names, by its path.
const OWN_STRING = /(["'`])((?:\.{0,2}\/)?[\w\-. %()\/]*[\w\-)]\.(?:png|jpe?g|gif|webp|avif|svg|ico|css|m?js|json|csv|tsv|txt|md|mp3|wav|ogg|m4a|mp4|webm|woff2?|ttf|otf|wasm|glb|gltf|bin))\1/g;
const ASKS_CLAUDE = /\.use\(\s*["'`]sample["'`]|\bclaude\.complete\b|api\.anthropic\.com\/v1\/messages/;

export async function convertArtifact(html: string, opts: { fetchFile: FetchFile; fileName: string; version: string; site?: Site }): Promise<Artifact> {
  const tokens = readHtml(html.replace(/^\ufeff/, ""));
  if (!tokens.some((t) => t.kind === "start")) throw new ArtifactError(NOT_HTML);

  const files = new Map<string, string | Uint8Array>();
  const names = new Map<string, string>();             // an address, with how it is read, to its file's name
  const jobs: (() => Promise<void>)[] = [];
  const scripts: string[] = [];                         // the page's own script text, for what it asks for
  const handlers = new Set<string>();
  let fetched = 0;
  let count = 0;
  const next = (extension: string) => `${++count}${extension}`;
  const put = (name: string, body: string | Uint8Array) => { files.set(`artifact/${name}`, body); };

  // ---- Files from the hosts ----

  // The name a file from one of the hosts will have beside the others. It is fetched once, later, whoever asked.
  function vendor(url: URL, as: "script" | "module" | "css" | "asset", needed: boolean, integrity?: string): string {
    const key = `${as} ${url.origin}${url.pathname}${url.search}`;
    const known = names.get(key);
    if (known !== undefined) return known;
    if (names.size >= MAX_FILES) throw new ArtifactError(TOO_MUCH);
    const extension = as === "css" ? ".css" : as === "asset" ? /^\.[a-z0-9]{2,5}$/.exec(extname(url.pathname).toLowerCase())?.[0] ?? ".bin" : ".js";
    const name = next(extension);
    names.set(key, name);
    jobs.push(async () => {
      let bytes: Uint8Array;
      try {
        bytes = await opts.fetchFile(url.href);
        if (integrity !== undefined && !matches(bytes, integrity)) throw new ArtifactError(NOT_FETCHED);
      } catch (e) {
        // A font or a picture a stylesheet names may be missing; a script or a stylesheet the page loads may not.
        if (!needed) return;
        throw e instanceof ArtifactError ? e : new ArtifactError(NOT_FETCHED);
      }
      fetched += bytes.length;
      if (fetched > MAX_FETCHED) throw new ArtifactError(TOO_MUCH);
      if (as === "css") put(name, css(Buffer.from(bytes).toString("utf8"), url));
      else if (as === "module") put(name, imports(Buffer.from(bytes).toString("utf8"), url));
      else put(name, bytes);
    });
    return name;
  }

  // ---- The artifact's own other files ----

  // Each keeps its path, so what the page asks for by name while it runs is where it was.
  const site = opts.site;
  let missing = false;
  function own(address: string, base?: URL): { url: URL; path: string } | undefined {
    if (site === undefined) return undefined;
    try {
      const url = new URL(address, base ?? site.base);
      if (url.origin !== site.base.origin || !url.pathname.startsWith(site.base.pathname)) return undefined;
      const path = decodeURIComponent(url.pathname.slice(site.base.pathname.length));
      const plain = path.length <= 200 && path.split("/").every((p) => /^[\p{L}\p{N}_(-][\p{L}\p{N}_ .()@+-]*$/u.test(p) && !/[ .]$/.test(p));
      return plain && !/^(lobby\.json|index\.html|artifact(\/.*)?)$/i.test(path) ? { url, path } : undefined;
    } catch {
      return undefined;
    }
  }
  // The way from a file at `path` up to the folder.
  const up = (path: string) => "../".repeat(path.split("/").length - 1);
  // needed: the page can't do without it. A file only guessed from a script's text may not exist.
  const wanted = new Map<string, "needed" | "named" | "guessed">();
  function local({ url, path }: { url: URL; path: string }, as: "script" | "module" | "css" | "asset", from: "needed" | "named" | "guessed"): string {
    if (from === "needed" || wanted.get(path) !== "needed" && from === "named" || !wanted.has(path)) wanted.set(path, from);
    const key = `own ${path}`;
    if (names.has(key)) return path;
    if (names.size >= MAX_FILES) throw new ArtifactError(TOO_MUCH);
    names.set(key, path);
    jobs.push(async () => {
      const bytes = await site!.fetchFile(new URL(url.pathname, url));
      if (bytes === undefined) {
        if (wanted.get(path) === "needed") throw new ArtifactError(NOT_WHOLE);
        if (wanted.get(path) === "named") missing = true;
        return;
      }
      fetched += bytes.length;
      if (fetched > MAX_FETCHED) throw new ArtifactError(TOO_MUCH);
      const text = () => Buffer.from(bytes).toString("utf8");
      const root = up(path);
      if (as === "css" || /\.css$/i.test(path)) files.set(path, css(text(), url, `${root}artifact/`, root));
      else if (as !== "asset" || /\.m?js$/i.test(path)) files.set(path, ownScript(text(), url, `./${root}artifact/`, `./${root}`));
      else files.set(path, bytes);
    });
    return path;
  }
  // Files a script picks by number are tried from 0 or 1 up, until one isn't there.
  const counted = new Map<string, boolean>();          // by the pattern, whether any was found
  function numbered(before: string, after: string): void {
    const pattern = `${before}*${after}`;
    if (counted.has(pattern)) return;
    counted.set(pattern, false);
    jobs.push(async () => {
      for (let n = 0; n <= MAX_NUMBER; n++) {
        const mine = own(`${before}${n}${after}`);
        if (mine === undefined) return;
        if (!files.has(mine.path)) {
          const bytes = await site!.fetchFile(mine.url);
          if (bytes === undefined && n > 0) return;
          if (bytes === undefined) continue;
          fetched += bytes.length;
          if (fetched > MAX_FETCHED || files.size > MAX_FILES) throw new ArtifactError(TOO_MUCH);
          files.set(mine.path, bytes);
        }
        counted.set(pattern, true);
      }
    });
  }
  const relative = (address: string) => address !== "" && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(address.trim());

  // ---- data: addresses ----

  function dataFile(address: string): string | undefined {
    const m = /^data:([a-z0-9.+/-]+)((?:;[\w=-]+)*),([^]*)$/i.exec(address);
    const extension = m === null ? undefined : EXTENSIONS[m[1]!.toLowerCase()];
    if (m === null || extension === undefined) return undefined;
    let bytes: Uint8Array;
    try {
      bytes = /;base64$/i.test(m[2]!) ? Buffer.from(m[3]!, "base64") : Buffer.from(decodeURIComponent(m[3]!.replace(/%(?![0-9a-f]{2})/gi, "%25")), "utf8");
    } catch {
      return undefined;
    }
    const key = `data ${createHash("sha256").update(extension).update(bytes).digest("hex")}`;
    let name = names.get(key);
    if (name === undefined) {
      names.set(key, name = next(extension));
      put(name, bytes);
    }
    return name;
  }

  // ---- Stylesheets ----

  // `prefix` is the way from where the text will sit to artifact/. `base` is the address the stylesheet came from.
  // `root` is the way from there to the folder itself.
  function css(text: string, base?: URL, prefix = "", root = "../"): string {
    let from = text;
    if (base?.hostname === "fonts.googleapis.com") from = from.replace(/@font-face\s*{[^}]*}/g, (face) => usesFace(face) ? face : "");
    const hasWoff2 = /\.woff2/.test(from);
    from = from.replace(CSS_IMPORT, (all, at: string, address: string, rest: string) => {
      const mine = own(address, base);
      if (mine !== undefined) return `${at}"${root}${local(mine, "css", "needed")}"${rest};`;
      const url = allowed(address);
      return url === undefined ? all : `${at}"${prefix}${vendor(url, "css", false)}"${rest};`;
    });
    return from.replace(CSS_URL, (all, a?: string, b?: string, c?: string) => {
      const address = (a ?? b ?? c ?? "").trim();
      if (address.startsWith("data:")) {
        const name = address.includes("${") ? undefined : dataFile(address);
        return name === undefined ? all : `url("${prefix}${name}")`;
      }
      const mine = address === "" || address.startsWith("#") ? undefined : own(address, base);
      if (mine !== undefined) return `url("${root}${local(mine, "asset", "named")}${mine.url.hash}")`;
      if (address === "" || address.startsWith("#") || (base === undefined && !/^https:/i.test(address))) return all;
      const url = allowed(address, base?.href);
      // The older formats a stylesheet lists beside woff2 are for browsers that cannot read it.
      if (url === undefined || (hasWoff2 && /\.(eot|ttf|otf|woff|svg)$/i.test(url.pathname) && /font/i.test(url.pathname))) return all;
      return `url("${prefix}${vendor(url, "asset", false)}")`;
    });
  }

  // Google Fonts splits a font by alphabet: kept are the Latin part and each part with a character on the page.
  const beyond = [...new Set(html)].map((c) => c.codePointAt(0)!).filter((c) => c > 0xff);
  function usesFace(face: string): boolean {
    const range = /unicode-range:\s*([^;}]+)/i.exec(face)?.[1];
    if (range === undefined) return true;
    return range.split(",").some((part) => {
      const m = /U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(part);
      if (m === null) return false;
      const lo = parseInt(m[1]!.replaceAll("?", "0"), 16);
      const hi = parseInt(m[2] ?? m[1]!.replaceAll("?", "f"), 16);
      return lo === 0 || beyond.some((c) => c >= lo && c <= hi);
    });
  }

  // ---- Scripts ----

  let map: Record<string, string> = {};
  function mapped(name: string): string {
    if (Object.hasOwn(map, name)) return map[name]!;
    const folder = Object.keys(map).filter((k) => k.endsWith("/") && name.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    return folder === undefined ? name : map[folder]! + name.slice(folder.length);
  }
  // Every import that leads to one of the hosts, straight or through the page's import map, leads to its copy instead.
  function imports(text: string, base?: URL, prefix = "./", root = "./../"): string {
    return text.replace(IMPORT, (all, before: string, quote: string, name: string) => {
      const to = mapped(name);
      const mine = to === name && !/^\.{0,2}\//.test(name) ? undefined : own(to, to === name ? base : undefined);
      if (mine !== undefined) return `${before}${quote}${root}${local(mine, "module", "needed")}${quote}`;
      const url = to === name && !/^(https:|\.{0,2}\/)/.test(name) ? undefined : allowed(to, base?.href);
      return url === undefined ? all : `${before}${quote}${prefix}${vendor(url, "module", true)}${quote}`;
    });
  }
  function ownScript(text: string, base?: URL, prefix?: string, root?: string): string {
    scripts.push(text);
    // A page's script names a file from the page, wherever the script itself is.
    if (site !== undefined) for (const m of text.matchAll(OWN_STRING)) {
      const mine = own(m[2]!);
      if (mine !== undefined) local(mine, "asset", "guessed");
    }
    if (site !== undefined) for (const m of text.matchAll(SIZED)) {
      const mine = own(m[1]!);
      if (mine !== undefined) local(mine, "asset", "guessed");
    }
    if (site !== undefined) for (const pattern of NUMBERED) for (const m of text.matchAll(pattern)) numbered(m[1]!, m[2]!);
    for (const m of text.matchAll(/\bon[a-z]+\s*=\s*(\\?["'])([^]*?)\1/g)) {
      if (m[2]!.length <= 2000 && !m[2]!.includes("${")) handlers.add(m[2]!.replace(/\\(["'])/g, "$1"));
    }
    return imports(text, base, prefix, root)
      .replace(DATA_BASE64, (all) => { const name = dataFile(all); return name === undefined ? all : `artifact/${name}`; })
      .replace(LIBRARY_STRING, (all, quote: string, address: string) => {
        const url = allowed(address);
        return url === undefined ? all : `${quote}artifact/${vendor(url, /\.css$/.test(url.pathname) ? "css" : "script", false)}${quote}`;
      });
  }

  // ---- The page ----

  for (const t of tokens) {
    if (t.kind !== "start" || t.name !== "script") continue;
    const type = (attrOf(t.attrs, "type") ?? "").trim().toLowerCase();
    if (type === "text/babel" || type === "text/jsx" || type === "text/typescript") throw new ArtifactError(REACT);
    if (type !== "importmap") continue;
    try {
      const { imports: entries } = JSON.parse(t.body ?? "") as { imports?: Record<string, unknown> };
      map = { ...map, ...Object.fromEntries(Object.entries(entries ?? {}).filter((e): e is [string, string] => typeof e[1] === "string")) };
    } catch {
      // A map no browser would read either.
    }
  }

  const out: string[] = [];
  let title = "";
  let about = "";
  let start = 0;            // where the runtime goes: after the doctype, <html> and <head>, before anything else
  let leading = true;
  let svg = 0;
  let svgAt = 0;
  let pages = false;
  for (const t of tokens) {
    if (leading) {
      const head = t.kind === "text" ? /^(\s|<!--[^]*?-->|<!doctype[^>]*>)*$/i.test(t.raw) : t.kind === "start" && (t.name === "html" || t.name === "head");
      if (head) start = out.length + 1;
      else leading = false;
    }
    if (t.kind === "end") {
      if (t.name === "svg" && svg > 0) svg--;
      out.push(t.raw);
      continue;
    }
    if (t.kind === "text") {
      out.push(t.raw);
      continue;
    }
    const get = (name: string) => attrOf(t.attrs, name);
    if (t.name === "svg" && !t.raw.endsWith("/>")) {
      if (svg++ === 0) svgAt = out.length;
    }
    if (t.name === "title" && svg === 0 && title === "") title = decode(t.body ?? "").replace(/\s+/g, " ").trim();
    if (t.name === "base") continue;
    if (t.name === "meta") {
      if (get("http-equiv") !== undefined) continue;
      if (["description", "claude:search"].includes((get("name") ?? "").toLowerCase()) && about === "") about = (get("content") ?? "").replace(/\s+/g, " ").trim();
    }
    if (t.name === "style" && ["", "text/css"].includes((get("type") ?? "").toLowerCase())) {
      const name = next(".css");
      put(name, css(t.body ?? ""));
      const link = tagOf("link", [{ name: "rel", value: "stylesheet" }, { name: "href", value: `artifact/${name}` },
        ...t.attrs.filter((a) => a.name === "media" || a.name === "id" || a.name.startsWith("data-"))]);
      // Inside a drawing a <link> is not a stylesheet, so it goes just before the drawing.
      if (svg > 0) out[svgAt] = link + out[svgAt];
      else out.push(link);
      continue;
    }
    if (t.name === "link") {
      const rel = (get("rel") ?? "").toLowerCase().split(/\s+/);
      const sheet = rel.includes("stylesheet") || get("as") === "style" ? get("href") ?? "" : "";
      const mine = sheet === "" ? undefined : own(sheet);
      if (mine !== undefined) {
        out.push(tagOf("link", [{ name: "rel", value: "stylesheet" }, { name: "href", value: local(mine, "css", "needed") },
          ...t.attrs.filter((a) => a.name === "media" || a.name === "id")]));
        continue;
      }
      if (site === undefined && rel.includes("stylesheet") && relative(sheet)) throw new ArtifactError(HAS_FILES);
      const url = allowed(sheet);
      if (url !== undefined) {
        out.push(tagOf("link", [{ name: "rel", value: "stylesheet" },
          { name: "href", value: `artifact/${vendor(url, "css", url.hostname !== "fonts.googleapis.com", get("integrity"))}` }]));
      }
      continue;
    }
    if (t.name === "script") {
      const type = (get("type") ?? "").trim().toLowerCase();
      if (type === "importmap" || get("nomodule") !== undefined) continue;
      const module = type === "module";
      if (!module && !CLASSIC.includes(type)) {
        out.push(t.raw, t.body ?? "", t.close ?? "");   // data, or a template: not run by a browser either
        continue;
      }
      const src = get("src");
      let file: string;
      if (src !== undefined) {
        const mine = own(src);
        if (mine === undefined && site === undefined && relative(src)) throw new ArtifactError(HAS_FILES);
        const url = allowed(src);
        if (mine === undefined && url === undefined) continue;
        file = mine !== undefined ? local(mine, module ? "module" : "script", "needed")
          : `artifact/${vendor(url!, module ? "module" : "script", true, get("integrity"))}`;
      } else {
        const name = next(".js");
        put(name, ownScript(t.body ?? ""));
        file = `artifact/${name}`;
      }
      out.push(tagOf("script", [{ name: "type", value: "text/lobby-held" }, { name: "data-lobby-src", value: file },
        ...(module ? [{ name: "data-lobby-type", value: "module" }] : []),
        ...t.attrs.filter((a) => a.name === "id" || (a.name === "defer" && src !== undefined) || (a.name.startsWith("data-") && !a.name.startsWith("data-lobby-")))]), "</script>");
      continue;
    }

    let changed = false;
    for (const a of t.attrs) {
      if (/^on[a-z]+$/.test(a.name)) handlers.add(a.value);
      else if (/^\s*javascript:/i.test(a.value) && a.name === "href") handlers.add(a.value.trim().slice("javascript:".length));
      const was = a.value;
      if (["src", "href", "xlink:href", "poster"].includes(a.name) && a.value.startsWith("data:")) {
        const name = dataFile(a.value);
        if (name !== undefined) a.value = `artifact/${name}`;
      } else if (a.name === "style") a.value = css(a.value, undefined, "artifact/", "");
      else if (t.name === "a" || t.name === "area") pages ||= a.name === "href" && /\.html?$/i.test(own(a.value)?.path ?? "");
      else if (["src", "href", "xlink:href", "poster"].includes(a.name) && relative(a.value)) {
        const mine = own(a.value);
        if (mine !== undefined) a.value = local(mine, "asset", "named") + mine.url.hash;
      } else if (a.name === "srcset") {
        for (const part of a.value.split(",")) {
          const mine = own(part.trim().split(/\s+/)[0]!);
          if (mine !== undefined) local(mine, "asset", "named");
        }
      }
      changed ||= a.value !== was;
    }
    // Without this a canvas that draws the picture can't be read back.
    if (t.name === "img" && relative(get("src") ?? "") && get("crossorigin") === undefined) {
      t.attrs.push({ name: "crossorigin", value: "anonymous" });
      changed = true;
    }
    out.push(changed ? tagOf(t.name, t.attrs) : t.raw);
    if (t.body !== undefined) out.push(t.body, t.close ?? "");
  }
  // Rewriting a file can name more files, so the list grows while it is worked through.
  while (jobs.length > 0) await Promise.all(jobs.splice(0, PARALLEL).map((job) => job()));

  put("runtime.js", runtime);
  put("handlers.js", handlerFile(handlers, scripts));
  out.splice(start, 0, '<script src="artifact/runtime.js"></script><script src="artifact/handlers.js"></script>');
  const page = out.join("");
  files.set("index.html", /^(\s|<!--[^]*?-->)*<!doctype/i.test(page) ? page : `<!doctype html>\n${page}`);

  const all = scripts.join("\n");
  const code = `${all}\n${[...handlers].join("\n")}`;
  const name = nameFrom(title || opts.fileName.replace(/\.html?$/i, ""));
  const id = idFrom(name);
  files.set("lobby.json", `${JSON.stringify({
    id, name, version: opts.version, description: about.slice(0, 300) || "Made from a Claude artifact.", page: "index.html",
    ...(ASKS_CLAUDE.test(code) ? { permissions: ["agent-read"] } : {}),
  }, null, 2)}\n`);
  const notes = MISSING.filter(([asks]) => asks.test(code)).map(([, words]) => words);
  // What a script picks that was found by number is there.
  const unfound = NUMBERED.reduce((text, pattern) => text.replace(pattern, (m, before: string, after: string) =>
    (counted.get(`${before}*${after}`) === true ? "" : m)), all);
  if (missing || (site !== undefined && PICKS_FILES.test(unfound))) notes.push(FILES_MISSING);
  if (pages) notes.push(PAGES_MISSING);
  return { id, name, files, notes };
}

// Subresource integrity: the page said which bytes it wants.
function matches(bytes: Uint8Array, integrity: string): boolean {
  const wanted = integrity.trim().split(/\s+/).map((w) => /^(sha(?:256|384|512))-([A-Za-z0-9+/=]+)/.exec(w)).filter((m) => m !== null);
  return wanted.length === 0 || wanted.some((m) => getHashes().includes(m[1]!) && createHash(m[1]!).update(bytes).digest("base64") === m[2]);
}

// The handlers written in full, as functions by their text, and for one put together while the page runs, the page's own
// names it may use: a `let` or `const` at the top of a script is on no object, so only script text can reach it. Each
// entry is compiled alone first, never run, so one that is not JavaScript spoils no other.
function handlerFile(handlers: Set<string>, scripts: string[]): string {
  const compiles = (code: string) => {
    try {
      new Script(code);
      return true;
    } catch {
      return false;
    }
  };
  const lines: string[] = [];
  for (const code of handlers) {
    const entry = `t.handlers.set(${JSON.stringify(code)}, function (event) {\n${code}\n});`;
    if (code.trim() !== "" && compiles(`(function (event) {\n${code}\n})`) && compiles(entry)) lines.push(entry);
  }
  const names = new Set<string>();
  for (const text of scripts) {
    for (const m of text.matchAll(/\bon[a-z]+\s*=\s*\\?["'`]([^]{1,300})/g)) {
      for (const n of m[1]!.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)) if (names.size < 1000) names.add(n[0]);
    }
  }
  for (const n of names) {
    if (["event", "this", "t"].includes(n)) continue;
    const entry = `t.names.set("${n}", { get: () => ${n}, set: (v) => { ${n} = v; return true; } });`;
    if (compiles(entry)) lines.push(entry);
  }
  return `(() => {\nconst t = window.__lobbyArtifact;\n${lines.join("\n")}\n})();\n`;
}

// A name the import will take (importer.ts): short, with nothing hidden in it, and not one that reads as Lobby's own.
function nameFrom(title: string): string {
  const clean = title.replace(/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, "").replace(/\s+/g, " ").trim();
  const name = clean === "" ? "Claude artifact" : clean;
  const lobbys = name.normalize("NFKC").replace(/^[^\p{L}\p{N}]+/u, "").toLowerCase().startsWith("lobby");
  return [...(lobbys ? `Artifact: ${name}` : name)].slice(0, 60).join("").trim();
}

// The same name gives the same id, so the artifact downloaded again is an update of the microapp it made before.
function idFrom(name: string): string {
  const slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30).replace(/-$/, "");
  const plain = /^[\x20-\x7e]*$/.test(name) && slug !== "" && name.length <= 30;
  return `artifact-${plain ? slug : [slug.slice(0, 22).replace(/-$/, ""), createHash("sha256").update(name).digest("hex").slice(0, 7)].filter((p) => p !== "").join("-")}`;
}

// ---- From a file to a folder ----

// Reads the file and makes the microapp's folder, new, inside tempDir. The version is the day the file was saved.
export async function artifactFolder(path: string, tempDir: string, fetchFile: FetchFile): Promise<{ dir: string; id: string; notes: string[] }> {
  const extension = extname(path).toLowerCase();
  if ([".jsx", ".tsx"].includes(extension)) throw new ArtifactError(REACT);
  if (![".html", ".htm"].includes(extension)) throw new ArtifactError(NOT_HTML);
  let html: string;
  let saved: Date;
  try {
    const file = await open(path, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new ArtifactError(NOT_HTML);
      if (stat.size > MAX_HTML) throw new ArtifactError(TOO_BIG);
      saved = stat.mtime;
      html = await file.readFile("utf8");
    } finally {
      await file.close();
    }
  } catch (e) {
    throw e instanceof ArtifactError ? e : new ArtifactError(NOT_READ);
  }
  return folderOf(await convertArtifact(html, { fetchFile, fileName: path.split(/[\\/]/).at(-1)!, version: dayOf(saved) }), tempDir);
}

// The same, from a public artifact's page and files.
export async function artifactSiteFolder(site: Site, tempDir: string, fetchFile: FetchFile): Promise<{ dir: string; id: string; notes: string[] }> {
  return folderOf(await convertArtifact(site.html, { fetchFile, fileName: "artifact.html", version: dayOf(new Date()), site }), tempDir);
}

const dayOf = (day: Date) => `${day.getFullYear()}.${day.getMonth() + 1}.${day.getDate()}`;

async function folderOf(made: Artifact, tempDir: string): Promise<{ dir: string; id: string; notes: string[] }> {
  await mkdir(tempDir, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(tempDir, "artifact-"));
  try {
    await writeArtifact(made, dir);
  } catch (e) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw e;
  }
  return { dir, id: made.id, notes: made.notes };
}

export async function writeArtifact(made: Artifact, dir: string): Promise<void> {
  for (const name of made.files.keys()) await mkdir(dirname(join(dir, name)), { recursive: true });
  for (const [name, body] of made.files) await writeFile(join(dir, name), body, { flag: "wx" });
}
