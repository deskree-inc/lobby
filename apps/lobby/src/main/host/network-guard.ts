// The second guard on a microapp's outside addresses, behind its page's policy. The policy is fixed when the page
// loads; this is asked on every request, so a domain switched off is refused at the next one. A request is named
// by its frame's place and token, never by an address (the Task 50 probe showed onBeforeRequest gives the frame
// for a fetch from a widget and from a full page). A request whose frame cannot be named passes: the page's
// policy still holds it, so this guard only ever narrows.
//
// A granted name is also looked up before the request is made, and refused when any address it gives is on this
// machine or a local network, so a granted domain cannot be pointed at a service there. Electron gives the
// connected address only once the server already has the request, and behind a proxy it is the proxy's, so the
// lookup is the check: an answer that changes between this lookup and the connection (DNS rebinding) is not
// defended, and behind a proxy the proxy's own answer is not seen.
import { BlockList, isIP } from "node:net";
import type { WebFrameMain } from "electron";
import { isAllowedDomain } from "../microapps/manifest";

const OUTSIDE = new Set(["http:", "https:", "ws:", "wss:"]);
const SECURE = new Set(["https:", "wss:"]);

// Loopback, private, link-local, shared (CGNAT) and unspecified addresses. An IPv4 address written as IPv6
// (::ffff:127.0.0.1) is checked as the IPv4 address it is.
const LOCAL = new BlockList();
for (const [network, prefix] of [["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16],
  ["169.254.0.0", 16], ["100.64.0.0", 10]] as const) LOCAL.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [["fc00::", 7], ["fe80::", 10]] as const) LOCAL.addSubnet(network, prefix, "ipv6");
LOCAL.addAddress("0.0.0.0", "ipv4");
LOCAL.addAddress("::", "ipv6");
LOCAL.addAddress("::1", "ipv6");

// True for an address on this machine or a local network, and for anything that is not an address.
export function isLocalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  return LOCAL.check(address, family === 4 ? "ipv4" : "ipv6");
}

// Resolves to true when the request is to be cancelled.
export function networkGuard(deps: {
  microappOf(frame: WebFrameMain | null): string | undefined;
  domainsOf(id: string): string[];
  resolve(host: string): Promise<string[]>;
}): (details: { url: string; frame?: WebFrameMain | null }) => Promise<boolean> {
  return async (details) => {
    let url: URL;
    try {
      url = new URL(details.url);
    } catch {
      return false;
    }
    if (!OUTSIDE.has(url.protocol)) return false;
    let id: string | undefined;
    try {
      id = deps.microappOf(details.frame ?? null);
    } catch {
      return false;
    }
    if (id === undefined) return false;
    // host, not hostname: a port the domain does not carry is refused, as the policy refuses it.
    if (!(SECURE.has(url.protocol) && isAllowedDomain(url.host) && deps.domainsOf(id).includes(url.host))) return true;
    let addresses: string[];
    try {
      addresses = await deps.resolve(url.hostname);
    } catch {
      return true;
    }
    return addresses.length === 0 || addresses.some(isLocalAddress);
  };
}
