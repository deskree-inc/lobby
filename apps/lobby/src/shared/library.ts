// The library's shape, types only. This file is the one source of templates/microapp/lobby.d.ts: after any
// change here, run `node apps/lobby/scripts/library-types.mjs` and commit what it writes.
import type { HarnessId, HookState, SessionRecord } from "./types";

export interface SessionsFeed {
  granted: boolean;                                        // false: the lists are empty
  records: SessionRecord[];
  harnesses: { id: HarnessId; state: HookState }[];
}

/** window.lobby in a microapp's frame. */
export interface LobbyLibrary {
  sessions: {
    /** Reads the sessions and each harness's hook state; granted is false without the sessions permission. */
    read(): Promise<SessionsFeed>;
    /** Calls cb with the new feed on every change; the function it returns stops the calls. */
    onChange(cb: (feed: SessionsFeed) => void): () => void;
    /** Copies the command that resumes the session with this key; resolves to false when nothing was copied. */
    copyResumeCommand(key: string): Promise<boolean>;
  };
  /** Opens Lobby's settings view. */
  openSettings(): Promise<void>;
}
