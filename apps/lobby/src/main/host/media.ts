// Whether a page gets the camera or the microphone (decision 16). Pure: only `media` can be allowed, only for
// a full page's main frame, and only for media types whose switches are on. The answer is for the whole request.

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
