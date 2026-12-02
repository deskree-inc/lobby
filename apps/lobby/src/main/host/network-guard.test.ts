import type { WebFrameMain } from "electron";
import { describe, expect, it } from "vitest";
import { isLocalAddress, networkGuard } from "./network-guard";

// Stand-in frames, told apart by object identity only: one a widget's, one a full page's, one nobody named.
const widgetFrame = { name: "widget" } as unknown as WebFrameMain;
const pageFrame = { name: "page" } as unknown as WebFrameMain;
const strayFrame = { name: "stray" } as unknown as WebFrameMain;
const goneFrame = new Proxy({}, { get() { throw new Error("Render frame was disposed"); } }) as WebFrameMain;

// Every granted name here answers with a public documentation address unless a test says otherwise.
const PUBLIC = ["203.0.113.7"];
const held: Record<string, string[]> = { "net-probe": ["granted.example.com"], "other": ["other.example.com"] };
const looked: string[] = [];
const cancels = networkGuard({
  microappOf: (frame) => (frame === widgetFrame ? "net-probe" : frame === pageFrame ? "other" : undefined),
  domainsOf: (id) => held[id] ?? [],
  resolve: async (host) => { looked.push(host); return PUBLIC; },
});

// A guard for net-probe's widget whose granted name answers as given.
const answering = (resolve: (host: string) => Promise<string[]>) =>
  networkGuard({ microappOf: () => "net-probe", domainsOf: () => ["granted.example.com"], resolve });

describe("networkGuard", () => {
  it("a granted https or wss host passes, from a widget and from a full page alike", async () => {
    expect(await cancels({ url: "https://granted.example.com/data", frame: widgetFrame })).toBe(false);
    expect(await cancels({ url: "wss://granted.example.com/feed", frame: widgetFrame })).toBe(false);
    expect(await cancels({ url: "https://other.example.com/data", frame: pageFrame })).toBe(false);
    expect(await cancels({ url: "wss://other.example.com/feed", frame: pageFrame })).toBe(false);
  });

  it("a declared host switched off, an undeclared host, 127.0.0.1 and plain http or ws to a granted host are each cancelled", async () => {
    for (const frame of [widgetFrame, pageFrame]) {
      for (const url of ["https://off.example.com/", "https://undeclared.example.com/", "https://127.0.0.1/", "https://127.0.0.1:8443/",
        "http://granted.example.com/", "ws://granted.example.com/", "https://granted.example.com:8443/", "http://other.example.com/"]) {
        expect(await cancels({ url, frame }), url).toBe(true);
      }
    }
    // One microapp's domain is not another's.
    expect(await cancels({ url: "https://other.example.com/", frame: widgetFrame })).toBe(true);
    expect(await cancels({ url: "https://granted.example.com/", frame: pageFrame })).toBe(true);
  });

  it("a domain switched off is cancelled at the next request", async () => {
    let on = true;
    const live = networkGuard({ microappOf: () => "net-probe", domainsOf: () => (on ? ["granted.example.com"] : []), resolve: async () => PUBLIC });
    expect(await live({ url: "https://granted.example.com/", frame: widgetFrame })).toBe(false);
    on = false;
    expect(await live({ url: "https://granted.example.com/", frame: widgetFrame })).toBe(true);
  });

  it("a name isAllowedDomain refuses is never let through, even when domainsOf gives it", async () => {
    const loose = networkGuard({ microappOf: () => "net-probe", domainsOf: () => ["localhost", "127.0.0.1", "printer.local"], resolve: async () => PUBLIC });
    for (const url of ["https://localhost/", "https://127.0.0.1/", "https://printer.local/"]) {
      expect(await loose({ url, frame: widgetFrame }), url).toBe(true);
    }
  });

  it("a granted name that answers with a local address is cancelled, and so is one whose lookup fails or gives nothing", async () => {
    const url = "https://granted.example.com/data";
    for (const answer of [["127.0.0.1"], ["10.1.2.3"], ["192.168.1.1"], ["::1"], ["203.0.113.7", "172.16.0.1"], ["::ffff:127.0.0.1"], []]) {
      expect(await answering(async () => answer)({ url, frame: widgetFrame }), answer.join()).toBe(true);
    }
    expect(await answering(async () => { throw new Error("no such name"); })({ url, frame: widgetFrame })).toBe(true);
    expect(await answering(async () => ["203.0.113.7", "2001:db8::1"])({ url, frame: widgetFrame })).toBe(false);
  });

  it("only a request that passes the name and grant check is looked up, by its host name", async () => {
    looked.length = 0;
    await cancels({ url: "https://off.example.com/", frame: widgetFrame });
    await cancels({ url: "https://granted.example.com/", frame: strayFrame });
    await cancels({ url: "lobby-app://m-net-probe/main.js", frame: widgetFrame });
    expect(looked).toEqual([]);
    await cancels({ url: "wss://granted.example.com/feed", frame: widgetFrame });
    expect(looked).toEqual(["granted.example.com"]);
  });

  it("a request whose frame it cannot name passes, as does any request of another scheme", async () => {
    for (const frame of [strayFrame, goneFrame, null, undefined]) {
      expect(await cancels({ url: "https://undeclared.example.com/", frame })).toBe(false);
    }
    expect(await cancels({ url: "lobby-app://m-net-probe/main.js", frame: widgetFrame })).toBe(false);
    expect(await cancels({ url: "not a url", frame: widgetFrame })).toBe(false);
  });
});

describe("isLocalAddress", () => {
  it("loopback, private, link-local, shared and unspecified addresses are local", () => {
    for (const address of ["127.0.0.1", "127.255.0.9", "::1", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.0.1", "fc00::1",
      "fd12:3456::1", "169.254.169.254", "fe80::1", "100.64.0.1", "100.127.255.255", "0.0.0.0", "::", "::ffff:127.0.0.1",
      "::ffff:10.0.0.1", "not an address", ""]) {
      expect(isLocalAddress(address), address).toBe(true);
    }
  });

  it("a public address is not", () => {
    for (const address of ["203.0.113.7", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1", "::ffff:203.0.113.7"]) {
      expect(isLocalAddress(address), address).toBe(false);
    }
  });
});
