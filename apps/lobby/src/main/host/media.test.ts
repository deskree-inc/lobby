import { describe, expect, it } from "vitest";
import { mediaDecision } from "./media";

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
