// The library's shape, types only. This file is the one source of templates/microapp/lobby.d.ts: after any
// change here, run `node apps/lobby/scripts/library-types.mjs` and commit what it writes.
import type { HarnessId, HookState, SessionRecord } from "./types";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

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
  /** This microapp's own saved state, key to JSON value. A call that is refused rejects with the reason. */
  state: {
    /** Reads the value saved under the key; resolves to undefined when there is none. */
    get(key: string): Promise<JsonValue | undefined>;
    /** Saves the value under the key; a value that is not JSON is refused before it is sent. */
    set(key: string, value: JsonValue): Promise<void>;
    /** Removes the key and its value. */
    remove(key: string): Promise<void>;
    /** Lists the keys saved. */
    keys(): Promise<string[]>;
  };
  /** Opens Lobby's settings view. */
  openSettings(): Promise<void>;
}
