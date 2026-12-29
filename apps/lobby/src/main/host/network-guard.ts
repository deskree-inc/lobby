// The second guard on outside addresses, behind each page's policy. The policy is fixed when the page loads; this
// is asked on every request, so a domain switched off is refused at the next one. A request is named by its
// frame's place and token, never by an address (the Task 50 probe showed onBeforeRequest gives the frame for a
// fetch, a WebSocket, an image, a font and a media load, from a widget and from a full page). A named microapp
// reaches only its granted domains over https or wss. Any other outside request reaches nothing: one from a
// microapp's frame that cannot be named, a nested frame, the board or the settings view (none of Lobby's own pages
// uses an outside address), and one that carries neither a frame nor a contents id. A microapp page with an opaque
// origin cannot start a worker (the probe got a SecurityError). Since Task 52 the full page of a microapp that
// declares the camera or the microphone has an origin of its own, and Task 52's security review probed it: its
// dedicated worker's requests carry the page's own main frame, so they are named as that page and held to its
// granted domains; a SharedWorker's carry no frame and are refused for that reason; and a service worker cannot
// register, as the scheme does not allow them. A socket or a streaming response opened before a domain is switched
// off is not cut here: domains.ts loads the page and the widget again, which ends it. A name looked up without a request
// is never seen here either: the engine's own list in scheme.ts stops it (ADR 0110).
//
// Every outside request it lets through is also looked up first, and refused unless each address the name gives
// is global unicast, so a granted domain cannot be pointed at a service on this machine or its network. Electron
// gives the connected address only once the server already has the request, and behind a proxy it is the
// proxy's, so the lookup is the check: an answer that changes between this lookup and the connection (DNS
// rebinding) is not defended, and behind a proxy the proxy's own answer is not seen.
import { BlockList, isIP } from "node:net";
import type { WebFrameMain } from "electron";
import { isAllowedDomain } from "../microapps/manifest";

const OUTSIDE = new Set(["http:", "https:", "ws:", "wss:"]);
const SECURE = new Set(["https:", "wss:"]);

// The IPv4 addresses that are not global unicast: this network, private, shared (CGNAT), loopback, link-local,
// IETF protocol assignments (where a 464XLAT or DS-Lite host keeps its own IPv4 address), benchmarking, multicast,
// reserved and broadcast.
const NOT_GLOBAL_V4 = new BlockList();
for (const [network, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) {
  NOT_GLOBAL_V4.addSubnet(network, prefix, "ipv4");
}

// The eight 16-bit groups of a valid IPv6 address, a trailing dotted IPv4 address read as the last two.
function groups(address: string): number[] {
  let text = address;
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number) as [number, number, number, number];
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const part = (s: string) => (s === "" ? [] : s.split(":").map((h) => parseInt(h, 16)));
  const [head, tail] = text.split("::") as [string, string | undefined];
  if (tail === undefined) return part(head);
  const front = part(head);
  const back = part(tail);
  return [...front, ...new Array<number>(8 - front.length - back.length).fill(0), ...back];
}

const v4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;

// True only for a global unicast address. An IPv6 address that carries an IPv4 one, mapped (::ffff:0:0/96),
// NAT64 (64:ff9b::/96) or 6to4 (2002::/16), is judged by the IPv4 address it carries. Teredo (2001::/32), whose
// client address is hidden, and documentation (2001:db8::/32) are refused outright. Any other IPv6 address must be
// in 2000::/3, so ::/96, 64:ff9b:1::/48, fc00::/7, fe80::/10, fec0::/10 and ff00::/8 are refused, as is anything
// that is not an address or carries a zone.
export function isGlobalUnicast(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !NOT_GLOBAL_V4.check(address, "ipv4");
  if (family !== 6 || address.includes("%")) return false;
  const g = groups(address);
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isGlobalUnicast(v4(g[6]!, g[7]!));
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isGlobalUnicast(v4(g[6]!, g[7]!));
  if (g[0] === 0x2002) return isGlobalUnicast(v4(g[1]!, g[2]!));
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return false;
  return (g[0]! & 0xe000) === 0x2000;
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
      id = undefined;
    }
    if (id === undefined) return true;
    // host, not hostname: a port the domain does not carry is refused, as the policy refuses it.
    if (!(SECURE.has(url.protocol) && isAllowedDomain(url.host) && deps.domainsOf(id).includes(url.host))) return true;
    let addresses: string[];
    try {
      addresses = await deps.resolve(url.hostname);
    } catch {
      return true;
    }
    return addresses.length === 0 || !addresses.every(isGlobalUnicast);
  };
}
