import { describe, expect, it } from "vitest";
import { noticeWords } from "./update-notice";

describe("noticeWords (ADR 0072)", () => {
  it("shows nothing when nothing has an update", () => {
    expect(noticeWords({ apps: [] })).toBeUndefined();
  });

  it("names one app, or counts several", () => {
    expect(noticeWords({ apps: [{ id: "rocket", name: "Rocket", to: "1.2.0" }] }))
      .toEqual({ label: "App update", detail: "Rocket 1.2.0 is available." });
    expect(noticeWords({ apps: [{ id: "a", name: "A", to: "2" }, { id: "b", name: "B", to: "3" }] }))
      .toEqual({ label: "2 app updates", detail: "2 app updates are available." });
  });

  it("puts Lobby first: ready to restart, or out to download", () => {
    expect(noticeWords({ lobby: { version: "0.2.0", action: "restart" }, apps: [] }))
      .toEqual({ label: "Restart to update", detail: "Lobby 0.2.0 is ready. Restart to update." });
    expect(noticeWords({ lobby: { version: "0.2.0", action: "download" }, apps: [{ id: "r", name: "Rocket", to: "1.1" }] }))
      .toEqual({ label: "Lobby update", detail: "Lobby 0.2.0 is out. Rocket 1.1 is available." });
  });
});
