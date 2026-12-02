// The second guard on a microapp's outside addresses, behind its page's policy. The policy is fixed when the page
// loads; this is asked on every request, so a domain switched off is refused at the next one. A request is named
// by its frame's place and token, never by an address (the Task 50 probe showed onBeforeRequest gives the frame
// for a fetch from a widget and from a full page). A request whose frame cannot be named passes: the page's
// policy still holds it, so this guard only ever narrows.
import type { WebFrameMain } from "electron";
import { isAllowedDomain } from "../microapps/manifest";

const OUTSIDE = new Set(["http:", "https:", "ws:", "wss:"]);
const SECURE = new Set(["https:", "wss:"]);

// True when the request is to be cancelled.
export function networkGuard(deps: {
  microappOf(frame: WebFrameMain | null): string | undefined;
  domainsOf(id: string): string[];
}): (details: { url: string; frame?: WebFrameMain | null }) => boolean {
  return (details) => {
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
    return !(SECURE.has(url.protocol) && isAllowedDomain(url.host) && deps.domainsOf(id).includes(url.host));
  };
}
