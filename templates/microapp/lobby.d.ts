// Generated from apps/lobby/src/shared/library.ts by `node apps/lobby/scripts/library-types.mjs`. Do not edit by hand.

type HarnessId = "claude-code" | "codex" | "cursor";
type SessionStatus = "running" | "waiting" | "idle" | "finished" | "stale";
interface SessionRecord {
    key: string;
    harness: HarnessId;
    sessionId: string;
    cwd: string;
    title?: string;
    origin: "outside" | "lobby";
    status: SessionStatus;
    waitingTool?: string;
    lastEventAt: number;
}
type HookState = "not-installed" | "installed-silent" | "receiving";
interface HarnessStatus {
    id: HarnessId;
    installed: boolean;
    version?: string;
    hooks: HookState;
    lastHookEventAt?: number;
    reason?: string;
}

interface SessionsFeed {
    granted: boolean;
    records: SessionRecord[];
    harnesses: {
        id: HarnessId;
        state: HookState;
    }[];
}
/** window.lobby in a microapp's frame. */
interface LobbyLibrary {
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

interface Window {
    lobby: LobbyLibrary;
}
