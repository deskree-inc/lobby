// A microapp's own peer connections (ADR 0096). Whether a page may make any is said once, in the header its document is
// served with (connectionsFor in scheme.ts), so a switch that changes while the page is open needs a new document. On,
// the page loads again. Off, the page is closed, as for the camera: a connection it already has cannot be taken back.
import type { Grants } from "../microapps/grants";
import type { SurfaceHost } from "./surfaces";

export function renewOnPeers(deps: { surfaces: Pick<SurfaceHost, "where" | "close" | "reload">; grants: Pick<Grants, "onChange"> }): () => void {
  const { surfaces, grants } = deps;
  return grants.onChange((id, p, on) => {
    if (p !== "peer-connections" || surfaces.where(id) === "no") return;
    if (on) surfaces.reload(id);
    else surfaces.close(id).catch(() => undefined);
  });
}
