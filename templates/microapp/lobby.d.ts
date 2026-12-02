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

type JsonValue = null | boolean | number | string | JsonValue[] | {
    [k: string]: JsonValue;
};
interface SessionsFeed {
    granted: boolean;
    records: SessionRecord[];
    harnesses: {
        id: HarnessId;
        state: HookState;
    }[];
}
/** What a microapp hears of an agent task it started: its text, then its end. Never a permission ask. */
type MicroappTaskEvent = {
    type: "text";
    text: string;
} | {
    type: "done";
    outcome: "completed" | "failed" | "cancelled";
};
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
    /** One-turn tasks on the person's agent, in this microapp's own folder. Each task uses the person's plan. */
    agent: {
        /** Starts a task: read-only unless mode is "acting", and data only in a read-only one. Resolves with the task's id, or with the reason it was refused; onEvent gets its text and then its end. */
        run(req: {
            prompt: string;
            data?: string;
            mode?: "read-only" | "acting";
        }, onEvent: (e: MicroappTaskEvent) => void): Promise<{
            ok: true;
            taskId: string;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Cancels a running task this microapp started; any other id does nothing. */
        cancel(taskId: string): Promise<void>;
    };
    /** Programs run on the person's Mac, each in this microapp's own folder. Lobby asks the person before each run, unless they chose to always run that exact command. */
    commands: {
        /** Runs argv[0] with the rest as its arguments, never through a shell. Resolves with its exit code and output, or with the reason it did not run or was ended. */
        run(argv: string[], opts?: {
            timeoutMs?: number;
        }): Promise<{
            ok: true;
            code: number;
            stdout: string;
            stderr: string;
            truncated: boolean;
        } | {
            ok: false;
            reason: string;
        }>;
    };
}

interface Window {
    lobby: LobbyLibrary;
}
