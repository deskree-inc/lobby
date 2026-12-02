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
/** A tool the page serves. Only its name and execute are used: the manifest's description and inputSchema are the ones listed. */
interface ModelContextTool {
    name: string;
    description?: string;
    inputSchema?: object;
    execute(input: unknown): unknown;
}
/** document.modelContext in a microapp's widget, at the WebMCP draft of 2026-11-24, supplied by Lobby. */
interface ModelContext {
    /** Serves a tool the manifest lists; any other name is refused and never runs. Registering a name again replaces its execute. */
    registerTool(tool: ModelContextTool): void;
    /** Stops serving the tool with this name. */
    unregisterTool(name: string): void;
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
    /** Programs run on the person's Mac, each in this microapp's own folder. Lobby asks the person before each run. */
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
    /** Other microapps' tools. Each call needs uses:<microapp> and the tool in this microapp's manifest's uses. */
    tools: {
        /** Runs the tool in the microapp's open page, else its widget, else a page loaded for the call; resolves with its value, or rejects with the reason it was refused or failed. */
        call(microapp: string, tool: string, input: unknown): Promise<unknown>;
    };
}

interface Window {
    lobby: LobbyLibrary;
}

interface Document {
    modelContext: ModelContext;
}
