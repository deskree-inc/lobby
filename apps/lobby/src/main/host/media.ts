// Whether a page gets the camera, the microphone or a screen (decision 16). The rule is pure: only `media` can be allowed,
// only for a full page's main frame, and only for media types whose switches are on. The answer is for the whole
// request.
import type { Session } from "electron";
import type { Grants } from "../microapps/grants";
import type { SurfaceHost } from "./surfaces";

// The switch a media type needs. Any other type has none, and is refused.
const switchFor = (type: string) => (type === "video" ? "camera" : type === "audio" ? "microphone" : undefined);

// `surface` is the microapp whose full page made the request, or undefined.
export function mediaDecision(req: { surface: string | undefined; isMainFrame: boolean; permission: string; mediaTypes: string[] },
  has: (id: string, p: "camera" | "microphone") => boolean): boolean {
  const { surface } = req;
  if (req.permission !== "media" || surface === undefined || !req.isMainFrame || req.mediaTypes.length === 0) return false;
  return req.mediaTypes.every((type) => {
    const p = switchFor(type);
    return p !== undefined && has(surface, p);
  });
}

// Whether a page may show a screen or a window (Electron's `display-capture`): only a full page's main frame, with
// its screen switch on, and the picture only, never the sound. macOS's own picker then asks the person which one.
export function screenDecision(req: { surface: string | undefined; isMainFrame: boolean; mediaTypes: string[] },
  has: (id: string) => boolean): boolean {
  const { surface } = req;
  if (surface === undefined || !req.isMainFrame || req.mediaTypes.includes("audio")) return false;
  return has(surface);
}

// The session's permission handlers. Electron grants every web permission by default; these refuse them all but
// `media` to a full page's main frame. The page is named by its contents' own main frame, matched against the
// host's record of the full pages it opened, never by an address or anything the page says. The check handler
// refuses everything. Electron cannot stop a stream it has granted, so a camera or microphone switch turned off
// closes that microapp's open full page, which ends its tracks (decision 14).
export function installMediaHandlers(deps: { session: Session; surfaces: SurfaceHost; grants: Grants }): void {
  const { session, surfaces, grants } = deps;
  // How many times Electron has come to choose a screen for a getDisplayMedia, below.
  let chosen = 0;
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    let allow = false;
    let surface: string | undefined;
    try {
      if (!webContents.isDestroyed()) {
        surface = surfaces.microappOf(webContents.mainFrame);
        const mediaTypes = ("mediaTypes" in details ? details.mediaTypes : undefined) ?? [];
        allow = permission === "display-capture"
          ? screenDecision({ surface, isMainFrame: details.isMainFrame, mediaTypes }, (id) => grants.has(id, "screen"))
          : mediaDecision({ surface, isMainFrame: details.isMainFrame, permission, mediaTypes }, (id, p) => grants.has(id, p));
      }
    } catch {
      allow = false;
    }
    const before = chosen;
    callback(allow);
    // The older getUserMedia({ video: { mandatory: { chromeMediaSource: "desktop" } } }) asks for the very same
    // `display-capture` as getDisplayMedia, and once allowed it records the whole screen with no picker. Nothing in the
    // request tells them apart, but what follows does: for getDisplayMedia, Electron comes to choose the screen before
    // callback returns. When it did not, the page went round the picker, so it is closed outright, with no second for
    // its unload handlers, before a picture can reach it. Should a later Electron choose any later than this, every
    // screen request closes its page: it fails shut.
    if (permission !== "display-capture" || !allow || chosen !== before) return;
    if (!webContents.isDestroyed()) webContents.close();
    if (surface !== undefined) surfaces.close(surface).catch(() => undefined);
  });
  session.setPermissionCheckHandler(() => false);

  // Allowed above, a screen is picked in macOS's own picker (macOS 15 and later), which asks the person every time
  // and needs no answer from here. Where that picker is missing this handler is asked instead, and refuses: Lobby
  // never picks a screen for a page. Electron reads useSystemPicker each time it comes to choose, whether or not the
  // picker is there, which is how the handler above knows that it did.
  session.setDisplayMediaRequestHandler((_request, callback) => callback({}), {
    get useSystemPicker() {
      chosen += 1;
      return true;
    },
  });

  grants.onChange((id, p, on) => {
    if (on || (p !== "camera" && p !== "microphone" && p !== "screen")) return;
    try {
      if (surfaces.where(id) !== "no") surfaces.close(id).catch(() => undefined);
    } catch {
      // A page that cannot be looked up or closed now is left as it is.
    }
  });
}
