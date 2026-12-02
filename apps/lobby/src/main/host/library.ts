// The library behind window.lobby in a microapp's frame. Every call is a microapp caller's, and the sessions
// permission is checked on every call and every push.
import { clipboard, type WebFrameMain } from "electron";
import { LOBBY_COPY_RESUME, LOBBY_OPEN_SETTINGS, LOBBY_SESSIONS_CHANGED, LOBBY_SESSIONS_READ } from "../../shared/ipc";
import type { HarnessId, HookState, SessionRecord } from "../../shared/types";
import type { Grants } from "../microapps/grants";
import type { SessionsService, SessionsState } from "../sessions";
import { handleFor, type CallerCheck } from "./callers";
import type { FrameIdentity } from "./frames";

export interface SessionsFeed {
  granted: boolean;                                        // false: the lists are empty
  records: SessionRecord[];
  harnesses: { id: HarnessId; state: HookState }[];
}

// The resume command's one argument is a plain id, so pasting it into a terminal runs nothing else.
const PLAIN_ID = /^[A-Za-z0-9_-]{1,64}$/;

const NOT_GRANTED = (): SessionsFeed => ({ granted: false, records: [], harnesses: [] });

// Built field by field: nothing else from the state is copied, and a harness's reason never leaves here.
function feedOf(state: SessionsState): SessionsFeed {
  return {
    granted: true,
    records: state.records.map((r) => {
      const record: SessionRecord = {
        key: r.key, harness: r.harness, sessionId: r.sessionId, cwd: r.cwd, origin: r.origin, status: r.status,
        lastEventAt: r.lastEventAt,
      };
      if (r.title !== undefined) record.title = r.title;
      if (r.waitingTool !== undefined) record.waitingTool = r.waitingTool;
      return record;
    }),
    harnesses: state.harnesses.map((h) => ({ id: h.id, state: h.hooks })),
  };
}

export function startLibrary(deps: {
  check: CallerCheck;
  grants: Grants;
  sessions: SessionsService;
  identity: Pick<FrameIdentity, "microappOf">;
  widgets(): WebFrameMain[];                               // the board's direct children and the open full pages' main frames
  openSettings(): void;
}): () => void {
  const { check, grants, sessions, identity } = deps;

  const feedFor = async (id: string): Promise<SessionsFeed> =>
    grants.has(id, "sessions") ? feedOf(await sessions.state()) : NOT_GRANTED();

  handleFor("microapp", LOBBY_SESSIONS_READ, check, (caller) => feedFor(caller.id));

  handleFor("microapp", LOBBY_COPY_RESUME, check, async (caller, key) => {
    if (typeof key !== "string" || !grants.has(caller.id, "sessions")) return false;
    const record = (await sessions.state()).records.find((r) => r.key === key);
    if (record === undefined || record.harness !== "claude-code" || !PLAIN_ID.test(record.sessionId)) return false;
    // Asked again after the wait, so a grant switched off meanwhile writes nothing.
    if (!grants.has(caller.id, "sessions")) return false;
    clipboard.writeText(`claude --resume ${record.sessionId}`);
    return true;
  });

  // Opens the settings view and does nothing else: no grant changes and nothing comes back.
  handleFor("microapp", LOBBY_OPEN_SETTINGS, check, () => {
    deps.openSettings();
  });

  // Pushed on each change, one push at a time, to each widget frame that is a known microapp.
  let queue: Promise<void> = Promise.resolve();
  const push = async (): Promise<void> => {
    for (const frame of deps.widgets()) {
      const id = identity.microappOf(frame);
      if (id === undefined) continue;
      try {
        const feed = await feedFor(id);
        if (identity.microappOf(frame) === id) frame.send(LOBBY_SESSIONS_CHANGED, feed);
      } catch {
        // A frame that went away, or a state that failed, never stops the push to the others.
      }
    }
  };
  const schedule = () => {
    queue = queue.then(push, push);
  };
  const stopSessions = sessions.onChange(schedule);
  // A grant switched in settings reaches the widget at once, not at the next session change.
  const stopGrants = grants.onChange(schedule);
  return () => {
    stopSessions();
    stopGrants();
  };
}
