// Community (ADRs 0054 and 0056): the list of microapps in Lobby's public microapps repository, read for the
// Community tab and the settings view. The repository is fixed here, never taken from a page, a setting or a microapp.
// It is cloned with the same git rules as any import (git.ts), with no login: it is public. Its catalog.json names
// each microapp's folder, with the text, banner and screens its page shows; each folder's lobby.json gives the name,
// description, version and permissions. Icons, banners and screens are copied into memory, checked as images, and the clone
// is removed once read. Adding one is the ordinary Add from git of that address and folder, with its review
// (ADR 0023): the list grants nothing.
import { lstat, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { COMMUNITY_REPO } from "../../shared/community";
import { isGroupId, isNeedKind, type Ask, type GroupId, type Need } from "../../shared/community-page";
import { parseVersion } from "../../shared/version";
import { GitError, NO_GIT, OLD_GIT, type GitRunner } from "./git";
import { parseManifest, permissionsOf, type Microapp } from "./manifest";
import { wordsFor } from "./words";

export { COMMUNITY_REPO };

export type CatalogAsk = Ask;
// Another app whose tools or events it uses, by its name on the list; one not listed is named by its id.
export interface CatalogUse { id: string; name: string; listed: boolean }
export interface CatalogEntry {
  path: string; id: string; name: string; description: string; version: string;
  permissions: number;          // how many it asks for
  asks: CatalogAsk[];           // each in the words the review uses
  about: string;                // plain text from catalog.json; paragraphs split by a blank line
  size: number;                 // bytes in the folder
  featured: boolean;
  icon: boolean;                // whether image(id, "icon") has one
  banner: boolean;              // whether image(id, "banner") has one
  screens: number;              // how many screens image(id, "screen-<n>") has, from 0
  // What the page groups, finds and checks it by (ADR 0098), from catalog.json.
  group?: GroupId;
  line: string;                 // what it does, in a few words
  search: string;               // more words people look for it by
  needs: Need[];
  minLobby?: string;            // the oldest Lobby it works with
  uses: CatalogUse[];
}
export interface CatalogSoon { name: string; description: string }
// A list that can't be read is said in fixed words, never thrown, so the page shows them as they are.
export type Catalog = { ok: true; url: string; entries: CatalogEntry[]; soon: CatalogSoon[]; picks: string[] } | { ok: false; reason: string };
export interface CatalogImage { type: string; bytes: Buffer }
export type CatalogImageKind = "icon" | "banner" | `screen-${number}`;
export interface CommunityApp { path: string; name: string; icon: boolean }
export interface Community {
  read(): Promise<Catalog>;
  // An image from the last list read, or undefined.
  image(id: string, kind: CatalogImageKind): CatalogImage | undefined;
  // A microapp on the last list read, or undefined: its folder is what Install from the Community tab adds, and its
  // name and icon show in Settings while that folder is fetched.
  appOf(id: string): CommunityApp | undefined;
}

// Fixed words: none holds a path or git's output.
const NOT_READ = "Lobby couldn't reach the community apps. Check your connection and try again.";
const NO_LIST = "The community apps list couldn't be read. Try again later.";
export const NEEDS_GIT = "Lobby needs Git to show the community apps. Install Git from git-scm.com, then try again.";
export const NEEDS_NEWER_GIT = "Lobby needs Git 2.37 or newer to show the community apps. Update Git from git-scm.com, then try again.";

// A catalog or a manifest is a small file; anything bigger is not read.
const MAX_FILE_BYTES = 64 * 1024;
const MAX_ENTRIES = 200;
const MAX_SOON = 20;
const MAX_PICKS = 3;
const MAX_LINE = 80;
const MAX_SEARCH = 300;
const MAX_NEEDS = 8;
const MAX_ABOUT = 4000;
const MAX_SOON_NAME = 60;
const MAX_SOON_DESCRIPTION = 200;
const MAX_ICON_BYTES = 256 * 1024;
const MAX_BANNER_BYTES = 1024 * 1024;
// Screens: at most 5 an app, each a banner's type and size, and at most 32 MiB of them for the whole list, so a long
// list can't fill memory; past that an app's screens are left off.
export const MAX_SCREENS = 5;
const MAX_SCREEN_BYTES = 1024 * 1024;
const MAX_SCREENS_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_FILES_COUNTED = 5000;

// Each image type by its extension, with the bytes it must start with. An SVG is text: it must open with "<svg" or
// "<?xml" and is served only as an image, under the board's policy, where no script in it runs.
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const ICON_TYPES: Record<string, string> = { ".png": "image/png", ".svg": "image/svg+xml" };
const BANNER_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

export function createCommunity(deps: { git: GitRunner; tempDir: string; url?: string }): Community {
  const url = deps.url ?? COMMUNITY_REPO;
  let images = new Map<string, CatalogImage>();
  let apps = new Map<string, CommunityApp>();
  // One read at a time: a second ask while one runs shares it, so an older read never replaces a newer one's images.
  let reading: Promise<Catalog> | undefined;
  return {
    image: (id, kind) => images.get(`${id}/${kind}`),
    appOf: (id) => apps.get(id),
    read() {
      // Never thrown: anything unforeseen is said in the same fixed words, for the board as for settings.
      reading ??= readOnce().catch((): Catalog => ({ ok: false, reason: NO_LIST })).finally(() => { reading = undefined; });
      return reading;
    },
  };

  async function readOnce(): Promise<Catalog> {
    let dir: string | undefined;
    try {
      try {
        dir = await mkdtemp(join(deps.tempDir, "catalog-"));
        await deps.git.clone(url, dir);
      } catch (error) {
        const said = error instanceof GitError ? error.message : undefined;
        return { ok: false, reason: said === NO_GIT ? NEEDS_GIT : said === OLD_GIT ? NEEDS_NEWER_GIT : NOT_READ };
      }
      const catalog = await readJson(join(dir, "catalog.json"));
      const items = itemsOf(catalog);
      if (items === undefined) return { ok: false, reason: NO_LIST };
      const entries: CatalogEntry[] = [];
      const manifests = new Map<string, Microapp>();
      const found = new Map<string, CatalogImage>();
      let featured = false;
      let screenBytes = 0;
      for (const item of items) {
        // A folder that isn't a microapp is left off the list, not the whole list.
        const read = await entryAt(dir, item);
        if (read === undefined || entries.some((e) => e.id === read.entry.id)) continue;
        // One featured at most: the first the catalog marks.
        read.entry.featured = item.featured && !featured;
        featured ||= read.entry.featured;
        if (read.icon !== undefined) found.set(`${read.entry.id}/icon`, read.icon);
        if (read.banner !== undefined) found.set(`${read.entry.id}/banner`, read.banner);
        const bytes = read.screens.reduce((n, s) => n + s.bytes.length, 0);
        if (screenBytes + bytes > MAX_SCREENS_TOTAL_BYTES) read.entry.screens = 0;
        else {
          screenBytes += bytes;
          read.screens.forEach((s, n) => found.set(`${read.entry.id}/screen-${n}`, s));
        }
        entries.push(read.entry);
        manifests.set(read.entry.id, read.manifest);
      }
      // What each asks for, once every name is known: an app may use one further down the list.
      for (const entry of entries) {
        const m = manifests.get(entry.id)!;
        const keys = permissionsOf(m);
        entry.permissions = keys.length;
        entry.asks = keys.map((key) => {
          const w = wordsFor(key, { microapp: m, lookup: (id) => manifests.get(id) });
          return { key, label: w.label, text: w.text, weight: w.weight };
        });
        entry.uses = (m.uses ?? []).map(({ microapp: id }) => ({ id, name: manifests.get(id)?.name ?? id, listed: manifests.has(id) }));
      }
      images = found;
      apps = new Map(entries.map((e) => [e.id, { path: e.path, name: e.name, icon: e.icon }]));
      return { ok: true, url, entries, soon: soonOf(catalog), picks: picksOf(catalog, entries) };
    } finally {
      if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

interface Item {
  path: string; about: string; banner?: string; screens: string[]; featured: boolean;
  group?: GroupId; line: string; search: string; needs: Need[]; minLobby?: string;
}

// catalog.json: { "microapps": [{ "path": "rocket/dist", "about": "…", "banner": "rocket/banner.jpg",
// "screens": ["rocket/screens/1.jpg"], "featured": true, "group": "play", "line": "Land first, in the dark.",
// "search": ["game", "race"], "needs": ["people", { "text": "…" }], "lobby": "0.1.13" }], "picks": ["rocket"],
// "soon": [{ "name": "…", "description": "…" }] }. Fields of the wrong kind are dropped; other fields are ignored.
function itemsOf(json: unknown): Item[] | undefined {
  if (!isObject(json) || !Array.isArray(json.microapps)) return undefined;
  const out: Item[] = [];
  for (const raw of json.microapps.slice(0, MAX_ENTRIES)) {
    if (!isObject(raw) || typeof raw.path !== "string" || !installable(raw.path)) continue;
    const item: Item = { path: raw.path, about: typeof raw.about === "string" ? raw.about.slice(0, MAX_ABOUT) : "", screens: [], featured: raw.featured === true,
      line: textOf(raw.line, MAX_LINE), search: "", needs: needsOf(raw.needs) };
    if (typeof raw.banner === "string" && plainSubfolder(raw.banner)) item.banner = raw.banner;
    if (Array.isArray(raw.screens)) {
      item.screens = raw.screens.filter((s): s is string => typeof s === "string" && plainSubfolder(s)).slice(0, MAX_SCREENS);
    }
    if (isGroupId(raw.group)) item.group = raw.group;
    if (Array.isArray(raw.search)) item.search = raw.search.filter((w) => typeof w === "string").join(" ").slice(0, MAX_SEARCH);
    if (parseVersion(raw.lobby) !== undefined) item.minLobby = (raw.lobby as string).trim();
    out.push(item);
  }
  return out;
}

const textOf = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

// What Lobby knows how to look for, by name, and the catalog's own words for anything else. A name this Lobby doesn't
// know is dropped: a newer catalog may use one.
function needsOf(raw: unknown): Need[] {
  if (!Array.isArray(raw)) return [];
  const out: Need[] = [];
  for (const need of raw.slice(0, MAX_NEEDS)) {
    if (isNeedKind(need)) {
      if (!out.includes(need)) out.push(need);
    } else if (isObject(need) && textOf(need.text, MAX_LINE) !== "") out.push({ text: textOf(need.text, MAX_LINE) });
  }
  return out;
}

// The hand-picked apps at the top of the page, by id; with none picked, the featured one.
function picksOf(json: unknown, entries: CatalogEntry[]): string[] {
  const raw = isObject(json) && Array.isArray(json.picks) ? json.picks : [];
  const picks = [...new Set(raw)].filter((id): id is string => entries.some((e) => e.id === id)).slice(0, MAX_PICKS);
  return picks.length > 0 ? picks : entries.filter((e) => e.featured).map((e) => e.id);
}

// Apps on their way: a name and a line each, shown with nothing to add.
function soonOf(json: unknown): CatalogSoon[] {
  if (!isObject(json) || !Array.isArray(json.soon)) return [];
  const out: CatalogSoon[] = [];
  for (const raw of json.soon.slice(0, MAX_SOON)) {
    if (!isObject(raw) || typeof raw.name !== "string" || raw.name.trim() === "") continue;
    out.push({ name: raw.name.trim().slice(0, MAX_SOON_NAME),
      description: typeof raw.description === "string" ? raw.description.trim().slice(0, MAX_SOON_DESCRIPTION) : "" });
  }
  return out;
}

async function entryAt(root: string, item: Item): Promise<{ entry: CatalogEntry; manifest: Microapp; icon?: CatalogImage; banner?: CatalogImage; screens: CatalogImage[] } | undefined> {
  const dir = await realFolder(root, item.path);
  if (dir === undefined) return undefined;
  try {
    const m = parseManifest(await readJson(join(dir, "lobby.json")), dir);
    const icon = m.icon === undefined ? undefined : await imageAt(dir, m.icon, ICON_TYPES, MAX_ICON_BYTES);
    const banner = item.banner === undefined ? undefined : await imageAt(root, item.banner, BANNER_TYPES, MAX_BANNER_BYTES);
    // In the catalog's order; one that can't be read is left out and the rest close up.
    const screens: CatalogImage[] = [];
    for (const path of item.screens) {
      const screen = await imageAt(root, path, BANNER_TYPES, MAX_SCREEN_BYTES);
      if (screen !== undefined) screens.push(screen);
    }
    const entry: CatalogEntry = {
      path: item.path, id: m.id, name: m.name, description: m.description, version: m.version, permissions: 0, asks: [],
      about: item.about, size: await sizeOf(dir), featured: false, icon: icon !== undefined, banner: banner !== undefined,
      screens: screens.length, line: item.line, search: item.search, needs: item.needs, uses: [],
      ...(item.group === undefined ? {} : { group: item.group }), ...(item.minLobby === undefined ? {} : { minLobby: item.minLobby }),
    };
    return { entry, manifest: m, screens, ...(icon === undefined ? {} : { icon }), ...(banner === undefined ? {} : { banner }) };
  } catch {
    return undefined;
  }
}

// Each step a real folder, never a link, as fetchFromGit walks a subfolder.
async function realFolder(root: string, path: string): Promise<string | undefined> {
  let dir = root;
  for (const name of path.split("/")) {
    dir = join(dir, name);
    if (!(await lstat(dir).then((s) => s.isDirectory(), () => false))) return undefined;
  }
  return dir;
}

// An image inside `root`: every folder on the way real, the file plain and small enough, its type known from its
// extension, and its first bytes that type's. Anything else is undefined.
async function imageAt(root: string, path: string, types: Record<string, string>, maxBytes: number): Promise<CatalogImage | undefined> {
  if (!plainSubfolder(path)) return undefined;
  const type = types[extname(path).toLowerCase()];
  if (type === undefined) return undefined;
  const parts = path.split("/");
  const folder = parts.length === 1 ? root : await realFolder(root, parts.slice(0, -1).join("/"));
  if (folder === undefined) return undefined;
  try {
    const file = join(folder, parts.at(-1)!);
    const found = await lstat(file);
    if (!found.isFile() || found.size > maxBytes) return undefined;
    const bytes = await readFile(file);
    return looksLike(type, bytes) ? { type, bytes } : undefined;
  } catch {
    return undefined;
  }
}

function looksLike(type: string, bytes: Buffer): boolean {
  const starts = (sig: number[]) => sig.every((b, k) => bytes[k] === b);
  if (type === "image/png") return starts(PNG);
  if (type === "image/jpeg") return starts(JPEG);
  if (type === "image/webp") return bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP";
  const head = bytes.subarray(0, 512).toString("utf8").trimStart();
  return head.startsWith("<svg") || head.startsWith("<?xml");
}

// The bytes of every plain file under `dir`, links not followed, counting at most MAX_FILES_COUNTED files.
async function sizeOf(dir: string): Promise<number> {
  let total = 0;
  let files = 0;
  const walk = async (at: string): Promise<void> => {
    for (const d of await readdir(at, { withFileTypes: true })) {
      if (files >= MAX_FILES_COUNTED) return;
      const path = join(at, d.name);
      if (d.isDirectory()) await walk(path);
      else if (d.isFile()) {
        files++;
        total += (await lstat(path)).size;
      }
    }
  };
  await walk(dir).catch(() => undefined);
  return total;
}

// A plain file of at most MAX_FILE_BYTES, parsed. Anything else is undefined.
async function readJson(path: string): Promise<unknown> {
  try {
    const found = await lstat(path);
    if (!found.isFile() || found.size > MAX_FILE_BYTES) return undefined;
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// A folder Install can name: plain, and in the characters and length the settings page accepts from the Community
// tab (communityFolder in settings.ts), so nothing is listed that Install can't open.
function installable(path: string): boolean {
  return path.length <= 200 && /^[A-Za-z0-9._/-]+$/.test(path) && plainSubfolder(path);
}

// The same rule as git.ts's and importer.ts's.
function plainSubfolder(path: string): boolean {
  return path !== "" && !path.includes("\\") && !path.includes("\0")
    && path.split("/").every((name) => name !== "" && name !== "." && name !== "..");
}
