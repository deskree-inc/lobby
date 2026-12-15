// Invitation links (stage 4 Task 108): a lobby:join#... link is the invitation's own text, and any web page or program
// can open one, so a link only fills in the join step. It joins nothing, imports nothing and opens no socket: the person
// presses Join as if they had pasted it. The text is read with readInvitation before anything keeps it, and a refused
// link keeps nothing, leaves the pending invitation as it was and opens nothing. Only the lobby:join# form is a link: the
// https form is a web page, which hands Lobby this form (ADR 0061). No Electron here: index.ts hands in the system's
// events and its app.
import { LOBBY_LINK, readInvitation } from "./invitation";

export interface Links {
  take(url: string): { ok: true } | { ok: false; reason: string };       // from the system's open-url event, or the command line
  pending(): string | undefined;                                          // the last invitation a link brought, until the join step takes it
  clear(): void;
}

// A link is bounded before it is read: one longer than an invitation can be is refused with the reader's own words.
const MAX_LINK = 4096;
const TOO_LONG = "An invitation cannot be longer than 4096 characters.";
const NOT_INVITATION = "An invitation must be a link written by Lobby.";
const SCHEME = "lobby";

export function createLinks(deps: { openJoinStep(): void }): Links {
  let pending: string | undefined;
  return {
    take(url) {
      if (typeof url === "string" && url.length > MAX_LINK) return { ok: false, reason: TOO_LONG };
      if (typeof url === "string" && !url.trim().startsWith(LOBBY_LINK)) return { ok: false, reason: NOT_INVITATION };
      const read = readInvitation(url);
      if (!read.ok) return { ok: false, reason: read.reason };
      pending = url;
      deps.openJoinStep();
      return { ok: true };
    },
    pending: () => pending,
    clear() {
      pending = undefined;
    },
  };
}

// The link on a command line, if any: its last argument that starts with lobby:.
export function linkIn(argv: readonly string[]): string | undefined {
  return argv.findLast((arg) => typeof arg === "string" && arg.startsWith(`${SCHEME}:`));
}

// Lobby asks macOS to open lobby: links with it only as a packaged app, never in a test or an unpackaged run.
export function registerForLinks(system: { isPackaged: boolean; setAsDefaultProtocolClient(scheme: string): boolean }): boolean {
  if (!system.isPackaged) return false;
  system.setAsDefaultProtocolClient(SCHEME);
  return true;
}
