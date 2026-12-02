import type { WebFrameMain } from "electron";
import { describe, expect, it } from "vitest";
import { networkGuard } from "./network-guard";

// Stand-in frames, told apart by object identity only: one a widget's, one a full page's, one nobody named.
const widgetFrame = { name: "widget" } as unknown as WebFrameMain;
const pageFrame = { name: "page" } as unknown as WebFrameMain;
const strayFrame = { name: "stray" } as unknown as WebFrameMain;
const goneFrame = new Proxy({}, { get() { throw new Error("Render frame was disposed"); } }) as WebFrameMain;

const held: Record<string, string[]> = { "net-probe": ["granted.example.com"], "other": ["other.example.com"] };
const cancels = networkGuard({
  microappOf: (frame) => (frame === widgetFrame ? "net-probe" : frame === pageFrame ? "other" : undefined),
  domainsOf: (id) => held[id] ?? [],
});

describe("networkGuard", () => {
  it("a granted https or wss host passes, from a widget and from a full page alike", () => {
    expect(cancels({ url: "https://granted.example.com/data", frame: widgetFrame })).toBe(false);
    expect(cancels({ url: "wss://granted.example.com/feed", frame: widgetFrame })).toBe(false);
    expect(cancels({ url: "https://other.example.com/data", frame: pageFrame })).toBe(false);
    expect(cancels({ url: "wss://other.example.com/feed", frame: pageFrame })).toBe(false);
  });

  it("a declared host switched off, an undeclared host, 127.0.0.1 and plain http or ws to a granted host are each cancelled", () => {
    for (const frame of [widgetFrame, pageFrame]) {
      for (const url of ["https://off.example.com/", "https://undeclared.example.com/", "https://127.0.0.1/", "https://127.0.0.1:8443/",
        "http://granted.example.com/", "ws://granted.example.com/", "https://granted.example.com:8443/", "http://other.example.com/"]) {
        expect(cancels({ url, frame }), url).toBe(true);
      }
    }
    // One microapp's domain is not another's.
    expect(cancels({ url: "https://other.example.com/", frame: widgetFrame })).toBe(true);
    expect(cancels({ url: "https://granted.example.com/", frame: pageFrame })).toBe(true);
  });

  it("a domain switched off is cancelled at the next request", () => {
    let on = true;
    const live = networkGuard({ microappOf: () => "net-probe", domainsOf: () => (on ? ["granted.example.com"] : []) });
    expect(live({ url: "https://granted.example.com/", frame: widgetFrame })).toBe(false);
    on = false;
    expect(live({ url: "https://granted.example.com/", frame: widgetFrame })).toBe(true);
  });

  it("a name isAllowedDomain refuses is never let through, even when domainsOf gives it", () => {
    const loose = networkGuard({ microappOf: () => "net-probe", domainsOf: () => ["localhost", "127.0.0.1", "printer.local"] });
    for (const url of ["https://localhost/", "https://127.0.0.1/", "https://printer.local/"]) {
      expect(loose({ url, frame: widgetFrame }), url).toBe(true);
    }
  });

  it("a request whose frame it cannot name passes, as does any request of another scheme", () => {
    for (const frame of [strayFrame, goneFrame, null, undefined]) {
      expect(cancels({ url: "https://undeclared.example.com/", frame })).toBe(false);
    }
    expect(cancels({ url: "lobby-app://m-net-probe/main.js", frame: widgetFrame })).toBe(false);
    expect(cancels({ url: "not a url", frame: widgetFrame })).toBe(false);
  });
});
