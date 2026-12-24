import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Session, WebContents, WebFrameMain } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadGrants, type Grants } from "../microapps/grants";
import type { PermissionKey } from "../microapps/manifest";
import { folderRegistry } from "../microapps/registry";
import { installMediaHandlers, mediaDecision, screenDecision } from "./media";
import type { SurfaceHost } from "./surfaces";

// A full page's main frame asking for media: each case changes only what it tests.
const page = (mediaTypes: string[]) => ({ surface: "media-probe", isMainFrame: true, permission: "media", mediaTypes });

// A stand-in for the switches: answers per (id, permission), so mixing up camera and microphone fails.
const switches = (on: Array<"camera" | "microphone">) => (id: string, p: "camera" | "microphone") =>
  id === "media-probe" && on.includes(p);
const allOn = () => true;

describe("media decision", () => {
  it("video needs camera on, audio needs microphone on, and both need both", () => {
    expect(mediaDecision(page(["video"]), switches(["camera"]))).toBe(true);
    expect(mediaDecision(page(["video"]), switches([]))).toBe(false);
    expect(mediaDecision(page(["video"]), switches(["microphone"]))).toBe(false);

    expect(mediaDecision(page(["audio"]), switches(["microphone"]))).toBe(true);
    expect(mediaDecision(page(["audio"]), switches([]))).toBe(false);
    expect(mediaDecision(page(["audio"]), switches(["camera"]))).toBe(false);

    expect(mediaDecision(page(["video", "audio"]), switches(["camera", "microphone"]))).toBe(true);
    expect(mediaDecision(page(["video", "audio"]), switches(["camera"]))).toBe(false);
    expect(mediaDecision(page(["video", "audio"]), switches(["microphone"]))).toBe(false);
    expect(mediaDecision(page(["video", "audio"]), switches([]))).toBe(false);

    // The switches are another microapp's: this one's are off.
    expect(mediaDecision({ ...page(["video"]), surface: "intruder" }, switches(["camera"]))).toBe(false);
  });

  it("a request that is not from a full page's main frame is refused whatever the switches", () => {
    const both = page(["video", "audio"]);
    expect(mediaDecision({ ...both, surface: undefined }, allOn)).toBe(false);
    expect(mediaDecision({ ...both, isMainFrame: false }, allOn)).toBe(false);
    expect(mediaDecision({ ...both, surface: undefined, isMainFrame: false }, allOn)).toBe(false);
  });

  it("a permission other than media is refused", () => {
    for (const permission of ["mediaKeySystem", "display-capture", "speaker-selection", "notifications", "unknown", "Media", ""]) {
      expect(mediaDecision({ ...page(["video", "audio"]), permission }, allOn)).toBe(false);
    }
  });

  it("an empty list of media types is refused", () => {
    expect(mediaDecision(page([]), allOn)).toBe(false);
  });

  it("a media type other than video or audio is refused whatever the switches", () => {
    expect(mediaDecision(page(["screen"]), allOn)).toBe(false);
    expect(mediaDecision(page(["video", "screen"]), allOn)).toBe(false);
  });
});

describe("screen decision", () => {
  const screen = (over: Partial<{ surface: string | undefined; isMainFrame: boolean; mediaTypes: string[] }> = {}) =>
    ({ surface: "media-probe", isMainFrame: true, mediaTypes: ["video"], ...over });
  const on = (id: string) => id === "media-probe";

  it("a full page's main frame with its screen switch on may show a screen, the picture only", () => {
    expect(screenDecision(screen(), on)).toBe(true);
    expect(screenDecision(screen(), () => false)).toBe(false);
    expect(screenDecision(screen({ mediaTypes: ["video", "audio"] }), on)).toBe(false);
    expect(screenDecision(screen({ isMainFrame: false }), on)).toBe(false);
    expect(screenDecision(screen({ surface: undefined }), allOn)).toBe(false);
  });
});

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");
const SITE = "lobby-app://m-media-probe/page.html";

type RequestHandler = (contents: WebContents, permission: string, callback: (granted: boolean) => void, details: unknown) => void;
type CheckHandler = (contents: WebContents | null, permission: string, origin: string, details: unknown) => boolean;

// What a page asked with: getDisplayMedia, which has Electron choose a screen as soon as it is allowed, or the older
// getUserMedia call, which does not.
type DisplayHandler = (request: unknown, callback: (streams: object) => void) => void;

// A session that keeps the handlers it is given.
function fakeSession() {
  const held: { request?: RequestHandler; check?: CheckHandler; display?: DisplayHandler; choose?: () => boolean | undefined } = {};
  const session = {
    setPermissionRequestHandler: (h: RequestHandler) => { held.request = h; },
    setPermissionCheckHandler: (h: CheckHandler) => { held.check = h; },
    setDisplayMediaRequestHandler: (h: DisplayHandler, opts?: { useSystemPicker?: boolean }) => { held.display = h; held.choose = () => opts?.useSystemPicker; },
  } as unknown as Session;
  return { session, held };
}

// Contents whose main frame is the given one. A page's own address is never what names it.
const frameOf = (node: number, token: string) => ({ frameTreeNodeId: node, frameToken: token }) as unknown as WebFrameMain;
const contentsWith = (frame: WebFrameMain, destroyed = false) =>
  ({ mainFrame: frame, isDestroyed: () => destroyed, getURL: () => SITE, close: vi.fn() }) as unknown as WebContents;

// A host that names one full page, media-probe's, by its recorded frame. media-probe's and full-manifest's pages are
// open until closed.
function fakeHost(named: WebFrameMain) {
  const open = new Set(["media-probe", "full-manifest"]);
  const close = vi.fn(async (id: string) => { open.delete(id); });
  const surfaces = {
    microappOf: (frame: WebFrameMain | null) =>
      frame !== null && frame.frameTreeNodeId === named.frameTreeNodeId && frame.frameToken === named.frameToken ? "media-probe" : undefined,
    where: (id: string) => (open.has(id) ? "inside" : "no"),
    close,
  } as unknown as SurfaceHost;
  return { surfaces, close };
}

// Switches held in memory, for the request handler's tests.
function fakeGrants(on: Record<string, PermissionKey[]>) {
  const listeners = new Set<(id: string, p: PermissionKey, on: boolean) => void>();
  return {
    has: (id: string, p: PermissionKey) => Object.hasOwn(on, id) && on[id]!.includes(p),
    onChange: (cb: (id: string, p: PermissionKey, on: boolean) => void) => { listeners.add(cb); return () => listeners.delete(cb); },
  } as unknown as Grants;
}

// One request through the handler: every answer it gave, so a second call is seen.
// `then` is what Electron does once it has the answer, before the callback returns.
function ask(handler: RequestHandler, contents: WebContents, permission: string, details: Record<string, unknown>, then: () => unknown = () => undefined): boolean[] {
  const answers: boolean[] = [];
  handler(contents, permission, (granted) => { answers.push(granted); if (granted) then(); }, { requestingUrl: SITE, securityOrigin: "lobby-app://m-media-probe/", ...details });
  return answers;
}

const PAGE = frameOf(7, "page-token");
const media = (mediaTypes: string[], isMainFrame = true) => ({ isMainFrame, mediaTypes });

describe("media handlers", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lobby-media-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("a request from contents the host does not name is refused although it gives media-probe's own address", () => {
    const { session, held } = fakeSession();
    installMediaHandlers({ session, surfaces: fakeHost(PAGE).surfaces, grants: fakeGrants({ "media-probe": ["camera", "microphone"] }) });
    // The board's contents, where a widget lives, and contents whose frame has the right node but another document.
    for (const frame of [frameOf(1, "board-token"), frameOf(7, "other-token")]) {
      expect(ask(held.request!, contentsWith(frame), "media", media(["video", "audio"]))).toEqual([false]);
    }
    expect(ask(held.request!, contentsWith(PAGE), "media", media(["video", "audio"]))).toEqual([true]);
  });

  it("a screen needs the screen switch, not the camera's, and macOS's own picker chooses it", () => {
    const { session, held } = fakeSession();
    installMediaHandlers({ session, surfaces: fakeHost(PAGE).surfaces, grants: fakeGrants({ "media-probe": ["camera", "microphone"] }) });
    expect(ask(held.request!, contentsWith(PAGE), "display-capture", media(["video"]))).toEqual([false]);
    const on = fakeSession();
    installMediaHandlers({ session: on.session, surfaces: fakeHost(PAGE).surfaces, grants: fakeGrants({ "media-probe": ["screen"] }) });
    const showing = contentsWith(PAGE);
    expect(ask(on.held.request!, showing, "display-capture", media(["video"]), on.held.choose)).toEqual([true]);
    expect(showing.close).not.toHaveBeenCalled();
    expect(ask(on.held.request!, contentsWith(PAGE), "display-capture", media(["video", "audio"]))).toEqual([false]);
    expect(ask(on.held.request!, contentsWith(frameOf(1, "board-token")), "display-capture", media(["video"]))).toEqual([false]);
    // The screen switch gives no camera.
    expect(ask(on.held.request!, contentsWith(PAGE), "media", media(["video"]))).toEqual([false]);
    // Where macOS's picker is missing, the handler picks nothing.
    expect(on.held.choose!()).toBe(true);
    const got: object[] = [];
    on.held.display!({}, (s) => got.push(s));
    expect(got).toEqual([{}]);
  });

  it("a page that asks for the screen by the older call, which opens no picker, is closed at once", () => {
    const { session, held } = fakeSession();
    const { surfaces, close } = fakeHost(PAGE);
    installMediaHandlers({ session, surfaces, grants: fakeGrants({ "media-probe": ["screen"] }) });
    const contents = contentsWith(PAGE);
    // One that went through the picker first changes nothing for the next.
    ask(held.request!, contents, "display-capture", media(["video"]), held.choose);
    expect(contents.close).not.toHaveBeenCalled();
    ask(held.request!, contents, "display-capture", media(["video"]));
    // Outright: no waiting for its unload handlers, and its tab goes too.
    expect(vi.mocked(contents.close).mock.calls).toEqual([[]]);
    expect(close.mock.calls).toEqual([["media-probe"]]);
    // A request that was refused closes nothing.
    const off = contentsWith(PAGE);
    ask(held.request!, off, "display-capture", media(["video", "audio"]));
    expect(off.close).not.toHaveBeenCalled();
  });

  it("a request that is not from the full page's main frame is refused", () => {
    const { session, held } = fakeSession();
    installMediaHandlers({ session, surfaces: fakeHost(PAGE).surfaces, grants: fakeGrants({ "media-probe": ["camera", "microphone"] }) });
    expect(ask(held.request!, contentsWith(PAGE), "media", media(["video"], false))).toEqual([false]);
    expect(ask(held.request!, contentsWith(PAGE), "media", media(["video"]))).toEqual([true]);
  });

  it("the check handler refuses everything, media from a full page with both switches on included", () => {
    const { session, held } = fakeSession();
    installMediaHandlers({ session, surfaces: fakeHost(PAGE).surfaces, grants: fakeGrants({ "media-probe": ["camera", "microphone"] }) });
    for (const permission of ["media", "mediaKeySystem", "display-capture", "speaker-selection", "notifications", "clipboard-read", "unknown"]) {
      expect(held.check!(contentsWith(PAGE), permission, "lobby-app://m-media-probe", { isMainFrame: true, mediaType: "video" }), permission).toBe(false);
    }
    expect(held.check!(null, "media", "", {})).toBe(false);
  });

  it("with the real grants, an empty id and an id not installed hold nothing although grants.json says true", async () => {
    await writeFile(join(dir, "grants.json"), JSON.stringify({ "": { camera: true, microphone: true }, "not-installed": { camera: true, microphone: true } }));
    const grants = await loadGrants(dir, await folderRegistry(fixtures), { firstSightGrant: () => true });
    for (const id of ["", "not-installed"]) {
      expect(grants.has(id, "camera"), id).toBe(false);
      expect(grants.has(id, "microphone"), id).toBe(false);
      // A host that names the page as that id is refused too.
      const { session, held } = fakeSession();
      const surfaces = { microappOf: () => id, where: () => "inside", close: vi.fn(async () => undefined) } as unknown as SurfaceHost;
      installMediaHandlers({ session, surfaces, grants });
      expect(ask(held.request!, contentsWith(PAGE), "media", media(["video", "audio"])), id).toEqual([false]);
    }
    // The installed fixture holds both at first sight, so the refusals above are the ids'.
    expect(grants.has("media-probe", "camera")).toBe(true);
  });

  it("another permission, a lookup that throws and destroyed contents are each refused, with one answer", () => {
    const { session, held } = fakeSession();
    installMediaHandlers({ session, surfaces: fakeHost(PAGE).surfaces, grants: fakeGrants({ "media-probe": ["camera", "microphone"] }) });
    for (const permission of ["notifications", "display-capture", "geolocation"]) {
      expect(ask(held.request!, contentsWith(PAGE), permission, media(["video"])), permission).toEqual([false]);
    }
    expect(ask(held.request!, contentsWith(PAGE, true), "media", media(["video"]))).toEqual([false]);
    const throwing = { get mainFrame(): WebFrameMain { throw new Error("gone"); }, isDestroyed: () => false } as unknown as WebContents;
    expect(ask(held.request!, throwing, "media", media(["video"]))).toEqual([false]);
    // No media types in the details: refused.
    expect(ask(held.request!, contentsWith(PAGE), "media", { isMainFrame: true })).toEqual([false]);

    const failing = fakeSession();
    const surfaces = { microappOf: () => { throw new Error("lookup failed"); } } as unknown as SurfaceHost;
    installMediaHandlers({ session: failing.session, surfaces, grants: fakeGrants({ "media-probe": ["camera"] }) });
    expect(ask(failing.held.request!, contentsWith(PAGE), "media", media(["video"]))).toEqual([false]);
  });

  it("switching camera or microphone off closes the open full page, and nothing else closes it", async () => {
    const registry = await folderRegistry(fixtures);
    for (const p of ["camera", "microphone"] as const) {
      await rm(join(dir, "grants.json"), { force: true });
      const grants = await loadGrants(dir, registry, { firstSightGrant: () => true });
      const { surfaces, close } = fakeHost(PAGE);
      installMediaHandlers({ session: fakeSession().session, surfaces, grants });

      await grants.set("media-probe", p, true);
      await grants.set("full-manifest", "sessions", false);
      await grants.set("full-manifest", "agent-read", false);
      await grants.set("full-manifest", "camera", true);
      expect(close, p).not.toHaveBeenCalled();

      await grants.set("media-probe", p, false);
      expect(close.mock.calls, p).toEqual([["media-probe"]]);

      // The page is no longer open: switching off again closes nothing. The rule is the same for another microapp.
      await grants.set("media-probe", p === "camera" ? "microphone" : "camera", false);
      await grants.set("full-manifest", "camera", false);
      expect(close.mock.calls, p).toEqual([["media-probe"], ["full-manifest"]]);
    }
  });

  it("a close that fails does not turn the switch's change into a failure", async () => {
    const grants = await loadGrants(dir, await folderRegistry(fixtures), { firstSightGrant: () => true });
    const surfaces = { microappOf: () => undefined, where: () => "inside", close: vi.fn(async () => { throw new Error("no"); }) } as unknown as SurfaceHost;
    installMediaHandlers({ session: fakeSession().session, surfaces, grants });
    await expect(grants.set("media-probe", "camera", false)).resolves.toBeUndefined();
    expect(grants.has("media-probe", "camera")).toBe(false);
  });
});
