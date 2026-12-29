// The lobby-app scheme. The board is lobby-app://board/, the settings view is lobby-app://settings/, the task view is
// lobby-app://tasks/, the dialog that asks before a direct command is lobby-app://ask/, the page that
// holds direct connections is lobby-app://transport/, and each microapp is served from a site of its own,
// lobby-app://m-<id>/, under a policy that lets it load its own files and nothing else. Lobby's own pages are built
// to pagesDir/<site>/index.html, beside their shared assets/.
import { randomBytes } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, posix, sep } from "node:path";
import { protocol, type Session } from "electron";
import type { CatalogImageKind } from "../microapps/catalog";
import { isAllowedDomain } from "../microapps/manifest";
import { idOfSite, siteOf, type MicroappRegistry } from "../microapps/registry";

export const SCHEME = "lobby-app";

const BOARD = "board";
const SETTINGS = "settings";
const TASKS = "tasks";
const TRANSPORT = "transport";
const ASK = "ask";
const BOARD_POLICY = "default-src 'none'; script-src lobby-app://board; style-src lobby-app://board; img-src lobby-app://board; font-src lobby-app://board; frame-src ";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const ICON_TYPES: readonly string[] = [".png", ".svg"];
// The page that runs a microapp's host.js (stage 4 Task 89): Lobby's own, served only on the site of a microapp that
// declares shared sessions, one script tag and nothing else.
export const HOST_PAGE = "/_lobby/host.html";
const HOST_BODY = '<!doctype html><script src="/host.js"></script>\n';

// The header on the host's own load of a full page. Each value is made for one load and is taken back by the first
// request that carries it. Chromium sends a navigation entry's header again when the page goes back or forward to
// that entry and when its contents are reloaded; those requests find the value taken, so their document is opaque.
// A page cannot put a header on a navigation, so a widget, a background page and a page's own navigation never
// carry one.
export const FULL_PAGE_HEADER = "x-lobby-full-page";
const marks = new Set<string>();

export function fullPageMark(): string {
  const mark = randomBytes(32).toString("hex");
  marks.add(mark);
  return mark;
}

// Clears all the web storage of one microapp's own site, whatever its kind, so a microapp removed leaves none of
// what its full page kept once it had an origin of its own (decisions 16 and 19).
export function clearPageStorage(session: Session, id: string): Promise<void> {
  return session.clearStorageData({ origin: `${SCHEME}://${siteOf(id)}` });
}

// Module scripts and fetch of a microapp's own files need the last two privileges (experiment 7).
export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  ]);
}

// A microapp's page may also show a picture it made itself, which has a data: or blob: address: neither is fetched from
// anywhere, and a picture runs nothing (ADR 0088). Lobby's own pages have none.
// A granted domain opens images, fonts, media and fetch over https and wss, never scripts (decision 26). Only a
// name isAllowedDomain accepts is joined into the header, whoever passed it, each once, in the order given.
export function policyFor(site: string, domains?: string[]): string {
  const own = `lobby-app://${site}`;
  const images = idOfSite(site) === undefined ? own : `${own} data: blob:`;
  const hosts = [...new Set((domains ?? []).filter((host) => isAllowedDomain(host)))];
  if (hosts.length === 0) {
    return `default-src 'none'; script-src ${own}; style-src ${own}; img-src ${images}; font-src ${own}; connect-src ${own}; frame-src 'none'; form-action 'none'; base-uri 'none'`;
  }
  const secure = hosts.map((host) => `https://${host}`).join(" ");
  const sockets = hosts.map((host) => `wss://${host}`).join(" ");
  return `default-src 'none'; script-src ${own}; style-src ${own}; img-src ${images} ${secure}; font-src ${own} ${secure}; connect-src ${own} ${secure} ${sockets}; media-src ${secure}; frame-src 'none'; form-action 'none'; base-uri 'none'`;
}

// The browser engine's own list of where a microapp's document may connect, beside the policy above (ADRs 0097 and 0110):
// its own site and the domains it holds, the same hosts the policy names. It stops what neither the policy nor the network
// guard sees: a name looked up for a dns-prefetch link or for a link under the pointer, whose name alone can carry what a
// microapp holds, and a peer connection, which goes out only where the list says webrtc=allow. It also holds in a document
// made inside this one, such as an iframe's srcdoc. A document that tries to leave its site gets the engine's error page,
// before Lobby could keep it where it was: surfaces.ts loads a full page again then.
export const connectionsFor = (peers: boolean, domains: string[] = []): string => {
  const hosts = [...new Set(domains.filter((host) => isAllowedDomain(host)))];
  const list = ["response-origin", ...hosts.flatMap((host) => [`"https://${host}/*"`, `"wss://${host}/*"`])].join(" ");
  return `(${list}); redirects=allow; webrtc=${peers ? "allow" : "block"}`;
};
// For an app that is only being tried (ADR 0104): no address at all is on its list, so not even the name of one is looked
// up for it, which the policy and the guard never see. A page that tries to leave its site gets the engine's error page.
export const NO_CONNECTIONS = "(); redirects=allow; webrtc=block";

export function handler(deps: { registry: MicroappRegistry; pagesDir: string; designDir: string;
  domainsOf?(id: string): string[]; peersOf?(id: string): boolean; stagedIcon?(token: string): { dir: string; icon: string } | undefined;
  communityImage?(id: string, kind: CatalogImageKind): { type: string; bytes: Buffer } | undefined;
  makingIcon?(id: string): { dir: string; file: string } | undefined; makingPicture?(id: string): string | undefined;
  noConnections?: true }): (request: Request) => Promise<Response> {
  const { registry, pagesDir, designDir } = deps;

  // An installed microapp's icon, for the board's and the settings view's /_icons/<id>. It is served only as an image:
  // the file it resolves to must be a .png or an .svg.
  // A microapp's icon in its folder: inside it, and an image type.
  const iconIn = async (dir: string, icon: string | undefined): Promise<string | undefined> => {
    const file = icon === undefined ? undefined : await inside(dir, icon);
    return file !== undefined && ICON_TYPES.includes(extname(file).toLowerCase()) ? file : undefined;
  };
  const iconFile = async (id: string): Promise<string | undefined> => {
    const m = registry.get(id);
    return m === undefined ? undefined : iconIn(m.dir, m.icon);
  };

  // An app being made (ADR 0104): the picture Lobby took of it, and its own icon, held to an icon's rule.
  const makingFile = async (path: string): Promise<string | undefined> => {
    const found = /^\/_making\/([1-9][0-9]{0,8})\/(icon|picture)$/.exec(path);
    if (!found) return undefined;
    if (found[2] === "picture") return deps.makingPicture?.(found[1]!);
    const own = deps.makingIcon?.(found[1]!);
    return own === undefined ? undefined : iconIn(own.dir, own.file);
  };

  // /_lobby/ is Lobby's inside every site: the design files, never a microapp's own file of that name.
  const designFile = (path: string): Promise<string | undefined> => {
    const name = path.slice("/_lobby/".length);
    if (name === "tokens.css" || name === "components.css") return inside(designDir, name);
    const font = /^fonts\/([^/]+)$/.exec(name);
    return font ? inside(join(designDir, "fonts"), font[1]!) : Promise.resolve(undefined);
  };

  return async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return respond(404, "default-src 'none'");
    }

    if (url.host === BOARD) {
      // The board may frame the site of every microapp installed now that has a widget, and no other: worked out
      // on every request, so the board loaded again after an install or a removal gets the list of now.
      const framed = registry.list().filter((m) => m.widget !== undefined).map((m) => `${SCHEME}://${siteOf(m.id)}`);
      const boardPolicy = BOARD_POLICY + (framed.length > 0 ? framed.join(" ") : "'none'");
      if (request.method !== "GET") return respond(405, boardPolicy);
      const path = decode(url.pathname);
      let file: string | undefined;
      if (path === "/") file = await inside(pagesDir, "board/index.html");
      else if (path === undefined || path.endsWith("/")) file = undefined;
      else if (path.startsWith("/_lobby/")) file = await designFile(path);
      else if (path.startsWith("/_icons/")) file = await iconFile(path.slice("/_icons/".length));
      else if (path.startsWith("/_community/")) {
        // A Community app's icon, banner or one of its screens (ADR 0056), from the last list read, held in memory and
        // already checked as an image of the type it is served as.
        const found = /^\/_community\/([a-z0-9][a-z0-9-]{0,39})\/(icon|banner|screen-[0-4])$/.exec(path);
        const image = found ? deps.communityImage?.(found[1]!, found[2] as CatalogImageKind) : undefined;
        if (image === undefined) return respond(404, boardPolicy);
        return new Response(new Uint8Array(image.bytes), { status: 200, headers: { "content-type": image.type, "content-security-policy": boardPolicy } });
      } else if (path.startsWith("/_making/")) file = await makingFile(path);
      else if (path.startsWith("/assets/")) file = await inside(pagesDir, path);
      return serve(file, boardPolicy);
    }

    // The settings view: its page, the built assets and the design files, and nothing else.
    if (url.host === SETTINGS) {
      const policy = policyFor(SETTINGS);
      if (request.method !== "GET") return respond(405, policy);
      const path = decode(url.pathname);
      let file: string | undefined;
      if (path === "/") file = await inside(pagesDir, "settings/index.html");
      else if (path === undefined || path.endsWith("/")) file = undefined;
      else if (path.startsWith("/_lobby/")) file = await designFile(path);
      else if (path.startsWith("/_icons/")) file = await iconFile(path.slice("/_icons/".length));
      else if (path.startsWith("/_review-icon/")) {
        // The icon of a microapp under review, from the review's own copy, held to the same rule as an installed one's.
        const staged = deps.stagedIcon?.(path.slice("/_review-icon/".length));
        file = staged === undefined ? undefined : await iconIn(staged.dir, staged.icon);
      } else if (/^\/_making\/[0-9]+\/icon$/.test(path)) {
        file = await makingFile(path);
      } else if (path.startsWith("/_community/")) {
        // A Community app's icon, as the board has it, for its review while its folder is fetched.
        const found = /^\/_community\/([a-z0-9][a-z0-9-]{0,39})\/icon$/.exec(path);
        const image = found ? deps.communityImage?.(found[1]!, "icon") : undefined;
        if (image === undefined) return respond(404, policy);
        return new Response(new Uint8Array(image.bytes), { status: 200, headers: { "content-type": image.type, "content-security-policy": policy } });
      } else if (path.startsWith("/assets/")) file = await inside(pagesDir, path);
      return serve(file, policy);
    }

    // The task view (plan Task 13): its page, the built assets and the design files, and nothing else.
    if (url.host === TASKS) {
      const policy = policyFor(TASKS);
      if (request.method !== "GET") return respond(405, policy);
      const path = decode(url.pathname);
      let file: string | undefined;
      if (path === "/") file = await inside(pagesDir, "tasks/index.html");
      else if (path === undefined || path.endsWith("/")) file = undefined;
      else if (path.startsWith("/_lobby/")) file = await designFile(path);
      else if (path.startsWith("/assets/")) file = await inside(pagesDir, path);
      return serve(file, policy);
    }

    // Lobby's own dialog for a direct command (ADR 0034): its page, the built assets and the design files.
    if (url.host === ASK) {
      const policy = policyFor(ASK);
      if (request.method !== "GET") return respond(405, policy);
      const path = decode(url.pathname);
      let file: string | undefined;
      if (path === "/") file = await inside(pagesDir, "ask/index.html");
      else if (path === undefined || path.endsWith("/")) file = undefined;
      else if (path.startsWith("/_lobby/")) file = await designFile(path);
      else if (path.startsWith("/assets/")) file = await inside(pagesDir, path);
      return serve(file, policy);
    }

    // The page that holds direct connections: its page and the built assets, and nothing else.
    if (url.host === TRANSPORT) {
      const policy = policyFor(TRANSPORT);
      if (request.method !== "GET") return respond(405, policy);
      const path = decode(url.pathname);
      let file: string | undefined;
      if (path === "/") file = await inside(pagesDir, "transport/index.html");
      else if (path !== undefined && !path.endsWith("/") && path.startsWith("/assets/")) file = await inside(pagesDir, path);
      return serve(file, policy);
    }

    const id = idOfSite(url.host);
    const m = id === undefined ? undefined : registry.get(id);
    if (!m) return respond(404, "default-src 'none'");
    // Every response of a microapp's site is sandboxed, whatever its type. Only the host's own load of the full
    // page of a microapp that declares the camera, the microphone or the screen also gets its site as a real origin, which
    // Chromium needs before it asks for media (decision 16); every other document of a microapp is opaque. A mark
    // is taken back whatever the request, so it serves once. Its domains are asked for on every response, so a
    // page loaded again gets the grants of now.
    const path = decode(url.pathname);
    const mark = request.headers.get(FULL_PAGE_HEADER);
    const marked = mark !== null && marks.delete(mark);
    const fullPage = marked && m.page !== undefined && path === posix.join("/", m.page) && !path.startsWith("/_lobby/");
    const ownOrigin = fullPage && (m.declared ?? []).some((p) => p === "camera" || p === "microphone" || p === "screen");
    const sandbox = ownOrigin ? "; sandbox allow-scripts allow-same-origin" : "; sandbox allow-scripts";
    const domains = deps.domainsOf?.(m.id);
    const policy = policyFor(url.host, domains) + sandbox;
    // Only that same load of the full page may make peer connections, while the person has the switch on (ADR 0097).
    const connections = deps.noConnections ? NO_CONNECTIONS : connectionsFor(fullPage && deps.peersOf?.(m.id) === true, domains);
    if (request.method !== "GET") return respond(405, policy, connections);
    if (path === HOST_PAGE) {
      if (!(m.declared ?? []).includes("shared-sessions")) return respond(404, policy, connections);
      return new Response(HOST_BODY, { status: 200, headers: headersOf(TYPES[".html"]!, policy, connections) });
    }
    let file: string | undefined;
    if (path === undefined || path.endsWith("/")) file = undefined;
    else if (path.startsWith("/_lobby/")) file = await designFile(path);
    else file = await inside(m.dir, path, "_lobby");
    return serve(file, policy, connections);
  };
}

// The path decoded once, its dot segments resolved so it is routed as it will be read, or undefined when it
// cannot be decoded or holds a NUL byte or a backslash.
function decode(pathname: string): string | undefined {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  return path.includes("\0") || path.includes("\\") ? undefined : posix.normalize(path);
}

// The real path of a file inside root, symlinks resolved, or undefined when it is missing, not a file, or
// resolves to anywhere outside root or inside root's `refused` folder.
async function inside(root: string, relative: string, refused?: string): Promise<string | undefined> {
  try {
    const base = await realpath(root);
    const real = await realpath(join(base, relative));
    if (!real.startsWith(base + sep)) return undefined;
    if (refused !== undefined && real.startsWith(join(base, refused) + sep)) return undefined;
    return (await stat(real)).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}

async function serve(file: string | undefined, policy: string, connections?: string): Promise<Response> {
  if (file === undefined) return respond(404, policy, connections);
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch {
    return respond(404, policy, connections);
  }
  const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  return new Response(new Uint8Array(body), { status: 200, headers: headersOf(type, policy, connections) });
}

function respond(status: number, policy: string, connections?: string): Response {
  return new Response(null, { status, headers: headersOf(undefined, policy, connections) });
}

const headersOf = (type: string | undefined, policy: string, connections: string | undefined): Record<string, string> => ({
  ...(type === undefined ? {} : { "content-type": type }),
  "content-security-policy": policy,
  ...(connections === undefined ? {} : { "connection-allowlist": connections }),
});
