// A microapp's outside addresses, switched off while it is open (ADR 0110). What a page may reach is said once, in the
// headers its document is served with (scheme.ts). The network guard refuses the next request to a domain switched off,
// but it sees neither a new WebTransport connection nor what goes over a socket already open. So the microapp's full page
// and its widget load again, which ends both. A host.js or a background page keeps what it has until it ends.
import type { Grants } from "../microapps/grants";
import type { SurfaceHost } from "./surfaces";

export function renewOnDomains(deps: { surfaces: Pick<SurfaceHost, "reload">; reloadWidget(id: string): void;
  grants: Pick<Grants, "onChange"> }): () => void {
  return deps.grants.onChange((id, p, on) => {
    if (on || !p.startsWith("domain:")) return;
    deps.surfaces.reload(id);
    deps.reloadWidget(id);
  });
}
