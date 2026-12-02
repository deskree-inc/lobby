import type { WebFrameMain } from "electron";
import { describe, expect, it } from "vitest";
import { isGlobalUnicast, networkGuard } from "./network-guard";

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
    expect(await answering(async () => ["203.0.113.7", "2001:4860:4860::8888"])({ url, frame: widgetFrame })).toBe(false);
    expect(await answering(async () => ["203.0.113.7", "2001:db8::1"])({ url, frame: widgetFrame })).toBe(true);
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

  it("an outside request from a frame that cannot be named is refused", async () => {
    looked.length = 0;
    for (const frame of [strayFrame, goneFrame]) {
      for (const url of ["https://granted.example.com/", "wss://granted.example.com/", "http://203.0.113.7/", "ws://other.example.com/"]) {
        expect(await cancels({ url, frame }), url).toBe(true);
      }
    }
    expect(looked).toEqual([]);
  });

  it("an outside request that carries neither a frame nor a contents id, as a worker's would, is refused", async () => {
    looked.length = 0;
    for (const frame of [null, undefined]) {
      for (const url of ["https://granted.example.com/", "wss://granted.example.com/", "http://203.0.113.7/"]) {
        expect(await cancels({ url, frame }), url).toBe(true);
      }
    }
    expect(looked).toEqual([]);
  });

  it("a request whose host resolves to a local address is refused even when no frame is named", async () => {
    // A request no frame names is refused before any look-up, whatever its name would answer.
    const asked: string[] = [];
    const outside = (answer: string[]) => networkGuard({ microappOf: () => undefined, domainsOf: () => ["service.example.com"],
      resolve: async (host) => { asked.push(host); return answer; } })({ url: "https://service.example.com/" });
    for (const answer of [["127.0.0.1"], ["10.0.0.2"], ["::1"], ["192.0.0.2"], ["203.0.113.7", "192.168.0.9"], [], ["203.0.113.7"]]) {
      expect(await outside(answer), answer.join()).toBe(true);
    }
    expect(asked).toEqual([]);
  });

  it("any request of another scheme passes", async () => {
    for (const frame of [widgetFrame, strayFrame, null]) {
      expect(await cancels({ url: "lobby-app://m-net-probe/main.js", frame })).toBe(false);
      expect(await cancels({ url: "not a url", frame })).toBe(false);
    }
  });
});

describe("isGlobalUnicast", () => {
  it("every IPv4 range that is not global unicast is refused", () => {
    for (const address of ["0.0.0.0", "0.1.2.3", "10.0.0.1", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.255.0.9",
      "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.0", "192.0.0.2", "192.0.0.255", "192.168.0.1", "198.18.0.1", "198.19.255.255", "224.0.0.1",
      "239.255.255.250", "240.0.0.1", "255.255.255.255"]) {
      expect(isGlobalUnicast(address), address).toBe(false);
    }
  });

  it("every IPv6 range that is not global unicast is refused, and one that carries IPv4 is judged by it", () => {
    for (const address of ["::", "::1", "::7f00:1", "::127.0.0.1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1",
      "::ffff:203.0.113.0:1", "64:ff9b::127.0.0.1", "64:ff9b::a00:1", "64:ff9b:1::203.0.113.7", "64:ff9b:1:ab::1",
      "2002:7f00:1::1", "2002:c0a8:1::", "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%en0", "febf::1", "fec0::1",
      "feff::1", "ff02::1", "ff0e::1", "2001::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:db8::1", "2001:db8:ffff::1", "4000::1", "1fff::1", "not an address", "", "203.0.113.07"]) {
      expect(isGlobalUnicast(address), address).toBe(false);
    }
  });

  it("a global unicast address passes, in each family", () => {
    for (const address of ["203.0.113.7", "8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "198.20.0.1", "223.255.255.255",
      "192.0.1.1", "2001:4860:4860::8888", "2001:1::1", "2001:db9::1", "2606:4700::1111", "3fff:ffff::1", "::ffff:203.0.113.7", "64:ff9b::203.0.113.7", "64:ff9b::808:808",
      "2002:cb00:7107::1"]) {
      expect(isGlobalUnicast(address), address).toBe(true);
    }
  });
});
