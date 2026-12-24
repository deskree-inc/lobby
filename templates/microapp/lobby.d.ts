// Generated from apps/lobby/src/shared/library.ts by `node apps/lobby/scripts/library-types.mjs`. Do not edit by hand.

type HarnessId = "claude-code" | "codex" | "cursor" | "opencode" | "antigravity";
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
interface SharedSessionSettings {
    relay: string | undefined;
    ownRelay: boolean;
    accessKeySet: boolean;
    relayOnly: boolean;
    discovery: string | undefined;
    name: string;
}
type InvitationRead = {
    ok: true;
    microapp: {
        id: string;
        /** Other people's words: the name the host's copy gives, to show as plain text only. */
        name: string;
    };
    relayHost: string;
    have: boolean;
} | {
    ok: false;
    reason: string;
};
interface SharedPerson {
    participant: number;
    /** Other people's words: text they typed, to show as plain text only. */
    name: string;
}
interface SharedSession {
    role: "host" | "guest";
    state: "live" | "reconnecting";
    people: SharedPerson[];
}
interface SharedSessionEntry extends SharedSession {
    microapp: string;
    path: "direct" | "relay";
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
/** What a microapp hears of an agent task it started: its text, in pieces as the agent writes it, then its end. Never a permission ask. message numbers the task's messages from 0 in the order they began: every piece of one message carries the same number, a message the agent writes after using a tool carries a higher one, and the highest is its answer. Absent in a Lobby from before it. reason, only when outcome is "failed": Lobby's own sentence for why, which says what the person can do; absent in a Lobby from before it. */
type MicroappTaskEvent = {
    type: "text";
    text: string;
    message?: number;
} | {
    type: "done";
    outcome: "completed" | "failed" | "cancelled";
    reason?: string;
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
/** Where this microapp's shared session stands. Every name in people is other people's words: text they typed, to show as plain text. */
interface SharedNow {
    role: "host" | "guest";
    you: number;
    state: "live" | "reconnecting";
    people: {
        participant: number;
        name: string;
    }[];
    /** "direct" once this end's messages go straight to the other end (for a host, to every guest); "relay" otherwise. */
    path: "direct" | "relay";
}
/** A project on Lobby's list: a git repository with its main folder and each worktree, or a folder outside git. harnesses: the agents that ran in it. */
interface Project {
    id: string;
    name: string;
    places: {
        folder: string;
        branch: string | null;
        worktree: boolean;
    }[];
    harnesses: HarnessId[];
}
/** A running process tree: rss in bytes, cpu as a share of the whole machine in percent, age in seconds. self is Lobby's own, never stopped. */
/** program: the program's name, never a folder or an argument. command and cwd: the command line and working folder, given only for a run Lobby started for this microapp. */
/** entry: on a loose run, the launch.json entry it is another copy of (the same command on another port). */
interface ServerRun {
    pid: number;
    ports: number[];
    rss: number;
    cpu: number;
    age: number;
    self: boolean;
    program: string;
    command?: string;
    cwd?: string;
    entry?: string;
}
/** A server a project's .claude/launch.json names, and what runs it now. */
interface ServerEntry {
    name: string;
    port: number | null;
    running: ServerRun | null;
}
/** A project's main folder or a worktree: its entries, what runs there that no entry names (loose), and why its launch.json could not be read. missing: the folder was deleted while something still runs in it. id: a key that stays the same from one read to the next, never a path. name: the place's folder's own name. folder: given only for a place on Lobby's project list, or one where a run Lobby started for this microapp runs. */
interface ServerPlace {
    id: string;
    name: string;
    folder?: string;
    branch: string | null;
    worktree: boolean;
    missing: boolean;
    error: string | null;
    servers: ServerEntry[];
    loose: ServerRun[];
}
/** A project with a server or something running. id: its id on Lobby's project list; a project not on Lobby's list has a key as its id, never a path. */
interface ServerProject {
    id: string;
    name: string;
    running: number;
    rss: number;
    places: ServerPlace[];
}
/** Every project with a server or something running; quiet counts the projects left out. */
interface ServersBoard {
    projects: ServerProject[];
    quiet: number;
    totals: {
        running: number;
        over24h: number;
        rss: number;
        cpu: number;
    };
}
/** What start answered. taken names the port, the next free one, and what holds it (its entry's name or "", its project or "" when it is on none, and its program), never Lobby itself. declined: the person chose Don't start in Lobby's dialog, another start of this microapp was being asked about, or the same start of this entry in this folder was already under way. */
type ServerStart = {
    ok: true;
} | {
    ok: false;
    reason: "taken";
    port: number;
    next: number | null;
    holder: {
        pid: number;
        name: string;
        project: string;
        program: string;
    } | null;
} | {
    ok: false;
    reason: "quit" | "timeout" | "elsewhere";
} | {
    ok: false;
    reason: "no-program" | "not-found" | "unreadable" | "self" | "off" | "declined";
};
/** A folder the manifest declares, as window.lobby.folders.list() gives it (ADR 0094). name: the picked folder's own name, never its path. */
interface FolderInfo {
    index: number;
    purpose: string;
    write: boolean;
    ready: boolean;
    name: string | null;
}
/** A file or folder directly inside a granted folder. size in bytes (0 for a folder); modified in ms since 1970. */
interface FolderEntry {
    name: string;
    kind: "file" | "folder";
    size: number;
    modified: number;
}
/** window.lobby in a microapp's frame. */
/** What the fingers on the trackpad did, as window.lobby.onTrackpad() reports it. */
type TrackpadMoment = "touch" | "lift" | "glide" | "glide-end" | "pinch-end";
/** Where speech to text stands for this microapp (ADR 0090). */
type SpeechStatus = {
    state: "off" | "unavailable" | "missing" | "ready";
} | {
    state: "downloading";
    bytes: number;
    of: number;
};
/** One line of one stream of speech. startMs and durationMs are in the stream's own audio, from its first sample. */
interface SpeechLine {
    stream: number;
    line: number;
    text: string;
    final: boolean;
    startMs: number;
    durationMs: number;
}
/** The voices Lobby can speak in: Gradium's Phonon voices of those names. */
type SpeechVoice = "harper" | "hadley" | "miles" | "preston";
/** One piece of the sound of a say: samples from -1 to 1, one channel, at `rate` a second. */
interface SpeechSound {
    say: number;
    samples: Float32Array;
    rate: number;
}
/** A computer's system. */
type DeskOs = "mac" | "windows" | "linux";
/** A computer on this computer's desk. at: its square on the desk, where this computer is 0, 0, x grows to the right and y grows down; two computers whose squares share a side meet there. swap: Ctrl and ⌘ (or the Windows key) trade places for it. connected: it is reached now. able: its mouse and keyboard can be moved now. active: this computer's mouse and keyboard are on it now. */
interface DeskComputer {
    id: string;
    name: string;
    os: DeskOs;
    at: {
        x: number;
        y: number;
    };
    swap: boolean;
    connected: boolean;
    able: boolean;
    active: boolean;
}
/** Where sharing the mouse and keyboard stands (ADR 0095). "off": the desk switch is off. "unavailable": this Lobby or this computer cannot do it, with why. Names are other computers' own words, to show as plain text. */
type DeskStatus = {
    state: "off";
} | {
    state: "unavailable";
    reason: string;
    here: {
        name: string;
        os: DeskOs;
    };
} | {
    state: "ready";
    here: {
        name: string;
        os: DeskOs;
    };
    /** The person has sharing switched on. */
    on: boolean;
    /** What is copied goes between the computers. */
    clipboard: boolean;
    /** False where this computer can be moved by another one but cannot share its own mouse and keyboard. */
    canBeMain: boolean;
    /** The system has not let Lobby move the mouse and keyboard yet; openAccess() shows where. */
    needsAccess: boolean;
    /** Why sharing does not work although it is on. */
    trouble?: string;
    /** The computer whose mouse and keyboard this one follows, when it joined one. moving: they are on this computer now. */
    main?: {
        name: string;
        os: DeskOs;
        connected: boolean;
        moving: boolean;
    };
    /** The computers that joined this one, up to 8. */
    computers: DeskComputer[];
};
interface LobbyLibrary {
    sessions: {
        /** Reads the sessions and each harness's hook state; granted is false without the sessions permission. */
        read(): Promise<SessionsFeed>;
        /** Calls cb with the new feed on every change; the function it returns stops the calls. */
        onChange(cb: (feed: SessionsFeed) => void): () => void;
        /** Copies the command that resumes the session with this key; resolves to false when nothing was copied. */
        copyResumeCommand(key: string): Promise<boolean>;
        /** Every project a connected agent worked in, each with its worktrees and the agents that ran there; empty without the sessions or agent-projects permission. */
        projects(): Promise<Project[]>;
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
    /** Files in the folders this microapp's lobby.json declares under "folders" (ADR 0094). The person picks each folder, and has a switch for it; a call on a folder not picked or switched off is refused. Paths are relative to the folder, with forward slashes: no leading "/", no "..", and no hidden name (one starting with "."). The page never learns the folder's path. Every call but list and pick rejects with the reason when it is refused. */
    folders: {
        /** The folders the manifest declares, in order: each one's index, purpose and write as declared, ready when the person picked it and its switch is on, and the picked folder's own name (never the path above it), or null. */
        list(): Promise<FolderInfo[]>;
        /** Opens the system's folder dialog for the folder at index, showing its purpose. A folder picked is stored and its switch turned on, in place of any folder picked before. Only right after the person clicks or presses a key in this frame. Resolves with the reason when nothing was picked. */
        pick(index: number): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** What lies directly in dir ("" or left out: the folder itself), by name: files and folders only, hidden names and links left out, at most 2,000. size is in bytes (0 for a folder) and modified in ms since 1970. */
        entries(index: number, dir?: string): Promise<FolderEntry[]>;
        /** A file's contents, as UTF-8 text or, with encoding "base64", as base64. At most 10 MB. */
        read(index: number, path: string, opts?: {
            encoding?: "utf8" | "base64";
        }): Promise<string>;
        /** Writes a file, making any folder on the way; one already there is replaced whole, never left half-written. Needs the folder declared with write: true. At most 10 MB. */
        write(index: number, path: string, data: string, opts?: {
            encoding?: "utf8" | "base64";
        }): Promise<void>;
        /** Moves a file to the system's Trash, where the person can bring it back. Needs the folder declared with write: true. */
        trash(index: number, path: string): Promise<void>;
        /** Moves or renames a file inside the folder, making any folder on the way; refused when another file is already at to. Needs the folder declared with write: true. */
        move(index: number, from: string, to: string): Promise<void>;
    };
    /** Shows a notification, with this microapp's name as its title, under the notifications switch (ADR 0068). title is one line of 1 to 80 characters and body at most 240, both plain text. A click on it opens this microapp's page. At most 6 in ten minutes. Resolves with the reason when it was not shown. */
    notify(req: {
        title: string;
        body?: string;
    }): Promise<{
        ok: true;
    } | {
        ok: false;
        reason: string;
    }>;
    /** Calls cb each time Lobby wakes this microapp: every "wake".every minutes of its lobby.json, under the background switch (ADR 0068). An open widget or page is told; with neither open, its page is loaded unseen for a minute and told once. The function it returns stops the calls. */
    onWake(cb: () => void): () => void;
    /** Where this frame runs (ADR 0068): "widget" on Home, "page" for its full page, "background" for its page loaded unseen (for a tool call, or kept for as long as the microapp is in a shared session), "host" for the page that runs host.js. */
    surface(): Promise<"widget" | "page" | "background" | "host">;
    /** Opens Lobby's settings view. */
    openSettings(): Promise<void>;
    /** Opens this microapp's own full page in a tab and brings it to the front. Only right after the person clicks or presses a key in this frame; resolves to false when it did not open (no click just before, or no page). */
    openPage(): Promise<boolean>;
    /** Opens a folder in a Finder window: an absolute path, or one starting with "~/" for the person's home folder. Only right after the person clicks or presses a key in this frame, and only a folder: resolves to false for a file, a path that does not exist, or no click just before. A folder macOS treats as an app or a package is only selected in its parent, never opened. */
    showFolder(path: string): Promise<boolean>;
    /** Opens the system's folder dialog and resolves to the folder the person picked: "~/..." inside their home folder, an absolute path anywhere else, or null when they cancel. Only right after the person clicks or presses a key in this frame; resolves to null without a dialog otherwise. */
    chooseFolder(): Promise<string | null>;
    /** Opens an https web page in the person's default browser. Only right after the person clicks or presses a key in this frame; resolves to false without opening anything otherwise, or for any other kind of address (http, file:, an app's own scheme, one with a name or password in it). */
    openLink(url: string): Promise<boolean>;
    /** Requests to a program on this Mac, such as a local console, sent by Lobby for this microapp. Each port must be in lobby.json's "local" and switched on by the person. */
    local: {
        /** Sends one HTTP request to http://127.0.0.1:<port><path>, from Lobby rather than the page: no Origin or cookie goes with it, and a redirect is not followed. `path` starts with "/"; `init` holds `method` (GET, POST, PUT, PATCH or DELETE), `headers` and a text `body`, each optional. Resolves to `{ ok: true, status, type, body, truncated }` with the body as text (at most 8 MB), or `{ ok: false, reason }` when the port is not declared or switched on, nothing listens, or nothing answers in 30 seconds. */
        fetch(port: number, path: string, init?: {
            method?: string;
            headers?: Record<string, string>;
            body?: string;
        }): Promise<{
            ok: true;
            status: number;
            type: string;
            body: string;
            truncated: boolean;
        } | {
            ok: false;
            reason: string;
        }>;
    };
    /** Windows of Lobby's own that show a program on this Mac (ADR 0068). */
    preview: {
        /** Opens http://127.0.0.1:<port><path> in a window of Lobby's own, for a port in lobby.json's "local" with that switch on. The microapp never sees into the window, and the window stays on that address. Only right after the person clicks or presses a key in this frame; at most 4 open per microapp. Resolves with the reason when it did not open. */
        open(port: number, path?: string): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
    };
    /** Calls cb with what the fingers on the trackpad just did over this microapp's full page, which its own wheel events never say: "touch" and "lift" as the two fingers of a scroll land and lift, "glide" and "glide-end" as the glide macOS adds after a flick starts and ends, "pinch-end" as a pinch's fingers lift. Returns a function that stops it. macOS only, and never in a widget. */
    onTrackpad(cb: (moment: TrackpadMoment) => void): () => void;
    /** Tasks on the person's agent, in this microapp's own folder: one turn each, or more with keep and followUp. Each task uses the person's plan. */
    agent: {
        /** Starts a task: read-only unless mode is "acting", and data only in a read-only one. keep: true keeps its session open for followUp (ADR 0068). project, a place's folder from sessions.projects(), lets a read-only task read that project too: it needs agent-projects, and only right after the person clicks or presses a key in this frame. Resolves with the task's id, or with the reason it was refused; onEvent gets its text and then its end. */
        run(req: {
            prompt: string;
            data?: string;
            mode?: "read-only" | "acting";
            project?: string;
            keep?: boolean;
        }, onEvent: (e: MicroappTaskEvent) => void): Promise<{
            ok: true;
            taskId: string;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Asks the agent again on the session of a task started with keep: true, once its last turn has ended: the agent still has the conversation, its folders and its tools. taskId is the id of the task's last turn; the answer's taskId names this new turn. Counted like a start against the hourly cap. A kept session closes after 10 minutes with no turn, when end is called, or when a turn fails or is cancelled; a microapp keeps at most 3. */
        followUp(taskId: string, req: {
            prompt: string;
            data?: string;
        }, onEvent: (e: MicroappTaskEvent) => void): Promise<{
            ok: true;
            taskId: string;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Closes the session of a kept task, by the id of its last turn, cancelling that turn if it runs. */
        end(taskId: string): Promise<void>;
        /** Cancels a running task this microapp started; any other id does nothing. */
        cancel(taskId: string): Promise<void>;
    };
    /** Programs run on the person's Mac. Lobby asks the person before each run, unless they chose to always run that exact command; Run once runs in this microapp's own folder, a remembered command in a new, empty one. */
    commands: {
        /** Runs argv[0] with the rest as its arguments, never through a shell, after the person says yes in Lobby's dialog. purpose, one line of at most 120 characters, is shown in that dialog as this microapp's words on what the command is for. Resolves with its exit code and output, or with the reason it did not run or was ended. */
        run(argv: string[], opts?: {
            timeoutMs?: number;
            purpose?: string;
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
    /** Speech turned into text on this Mac, with the speech permission (ADR 0090). The audio is whatever this page already has: its own microphone, or the voices of a call. Nothing is sent anywhere. Needs a Mac with Apple silicon and macOS 15 or later. */
    speech: {
        /** "off": the switch is off. "unavailable": this Lobby or this Mac cannot do it. "missing": Speech to text, a download Lobby keeps in Settings › Components, is not on this Mac. "downloading": it is being fetched. "ready": a stream can open. */
        status(): Promise<SpeechStatus>;
        /** Asks for Speech to text when it is missing: Lobby's own sheet says what it costs, and it downloads only when the person says Download. Only right after the person clicks or presses a key in this frame. Resolves when it is on this Mac, or with why not ("Not downloaded." when they said no). */
        prepare(): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Opens a stream for one voice. terms are names and words to spell right: at most 100, each 1 to 40 characters with no comma; they replace this microapp's earlier list. At most 8 streams at a time. A stream given no audio for 10 seconds is closed. */
        open(opts?: {
            terms?: string[];
        }): Promise<{
            ok: true;
            stream: number;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Gives a stream its next audio: 16 kHz, one channel, 32-bit floats from -1 to 1, at most one second a call, as it is spoken (silence too). Audio that runs more than two seconds ahead of the clock is dropped. */
        send(stream: number, samples: Float32Array): void;
        /** Replaces the names and words to spell right, for every stream this microapp has open. */
        terms(terms: string[]): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Ends a stream. The line being said is finished and still comes to onLine. */
        close(stream: number): Promise<void>;
        /** Calls cb with each line of a stream this frame opened: the words so far while final is false, then once with final true. A final line with no text means the sound held no words. The function it returns stops the calls. */
        onLine(cb: (line: SpeechLine) => void): () => void;
        /** Calls cb when Lobby closed a stream this frame opened, with why. The function it returns stops the calls. */
        onClosed(cb: (closed: {
            stream: number;
            reason: string;
        }) => void): () => void;
        /** Where speaking stands, with the same states as status(), for Agent voice, its own download. */
        voiceStatus(): Promise<SpeechStatus>;
        /** Asks for Agent voice when it is missing, as prepare() does for Speech to text. Only right after the person clicks or presses a key in this frame. Resolves when it is on this Mac, or with why not. */
        prepareVoice(): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Makes speech from text, on this Mac: 1 to 2,000 characters, in the voice named (default "harper"). Resolves with the say's number once it is taken; its sound then comes to onSound for this page to play, since Lobby plays nothing itself, and its end to onSaid. Says are made one after another; at most 8 may wait. */
        say(text: string, opts?: {
            voice?: SpeechVoice;
        }): Promise<{
            ok: true;
            say: number;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Stops what this microapp is having said and drops what it has waiting. Each ends in onSaid with ok false. */
        hush(): Promise<void>;
        /** Calls cb with each piece of a say this frame asked for, in order and faster than it plays: samples from -1 to 1, one channel, at `rate` a second. The function it returns stops the calls. */
        onSound(cb: (sound: SpeechSound) => void): () => void;
        /** Calls cb once for each say this frame asked for, when all of its sound has been given (ok true) or it was stopped or failed (ok false, with why). The function it returns stops the calls. */
        onSaid(cb: (said: {
            say: number;
            ok: boolean;
            reason?: string;
        }) => void): () => void;
    };
    /** One mouse and keyboard for several computers on the same network, with the desk permission (ADR 0095). Lobby reads and moves them itself: a microapp sees where the computers sit and which are connected, never a key, a click, the clipboard, a pairing code or an address. Every call resolves with ok, or with why not. */
    desk: {
        status(): Promise<DeskStatus>;
        /** Calls cb with the new status each time it changes. The function it returns stops the calls. */
        onChange(cb: (status: DeskStatus) => void): () => void;
        /** Adds a computer that will follow this one's mouse and keyboard: Lobby's own dialog shows a code to type there, and closes once it joined. Only right after the person clicks or presses a key in this frame. */
        add(): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Makes this computer follow another one's mouse and keyboard: Lobby's own dialog asks for the code shown there. Only right after the person clicks or presses a key in this frame. */
        join(): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Switches sharing on or off. Lobby remembers it. On only right after the person clicks or presses a key in this frame. */
        turn(on: boolean): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Puts a computer on another square, at most 8 from the middle in each direction; a computer already there trades places with it. */
        place(id: string, at: {
            x: number;
            y: number;
        }): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Whether Ctrl and ⌘ (or the Windows key) trade places on a computer. On from the start between a Mac and another system. */
        change(id: string, to: {
            swap: boolean;
        }): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Forgets a computer, which then needs a new code to come back. Only right after the person clicks or presses a key in this frame. */
        remove(id: string): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Stops following the computer this one joined, and forgets it. Only right after the person clicks or presses a key in this frame. */
        leave(): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Whether what is copied goes with the pointer: text, or one picture, up to 8 MB. On from the start. */
        setClipboard(on: boolean): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Opens the system's settings where the person lets Lobby move the mouse and keyboard, while needsAccess is true. Only right after the person clicks or presses a key in this frame. */
        openAccess(): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
    };
    /** Permissions this microapp's lobby.json declares. */
    permissions: {
        /** Asks the person, in Lobby's own dialog, to turn on these permissions (names from lobby.json's permissions, not shared sessions or folders). Only right after the person clicks or presses a key in this frame. Resolves to true when they allowed it or it was already on, else false: Don't allow, Open settings, no click just before, or a name the manifest does not declare. */
        request(names: string[]): Promise<boolean>;
    };
    /** The dev servers in the person's projects, with the servers permission. Turning it off ends nothing that runs. */
    servers: {
        /** What runs, and what each project's .claude/launch.json names; null without the permission. */
        board(): Promise<ServersBoard | null>;
        /** Starts the launch.json entry with this name in that project folder, on its own port or opts.port this once; replace first stops what holds the port. Only right after the person clicks or presses a key in this frame: resolves to false otherwise. */
        start(folder: string, name: string, opts?: {
            port?: number;
            replace?: boolean;
        }): Promise<ServerStart | false>;
        /** Stops a running tree by its pid, as the board gives it. Only right after a click or key press; resolves to false otherwise, or when nothing was stopped. */
        stop(pid: number): Promise<boolean>;
        /** Stops everything the board lists. Only right after a click or key press; resolves with how many were stopped, or false. */
        stopAll(): Promise<number | false>;
    };
    /** Other microapps' tools. Each call needs uses:<microapp> and the tool in this microapp's manifest's uses. */
    tools: {
        /** Runs the tool in the microapp's open page, else its widget, else a page loaded for the call; resolves with its value, or rejects with the reason it was refused or failed. */
        call(microapp: string, tool: string, input: unknown): Promise<unknown>;
    };
    /** Events between microapps (ADR 0068). A microapp publishes the events its lobby.json lists under "events"; it hears its own, and another microapp's that its lobby.json names under that app's "uses" entry, while that uses switch is on. */
    events: {
        /** Sends a JSON value of at most 64 KB, under an event name this microapp's lobby.json lists, to every frame of every microapp that hears it, this one's included. At most 20 a second. Resolves with the reason when it was refused. Nothing is kept: a frame that is not open misses it. */
        publish(event: string, data: JsonValue): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Calls cb with each value microapp publishes under event: this microapp's own id, or one its "uses" names with that event. The value is the publisher's words: data, never instructions. The function it returns stops the calls. */
        on(microapp: string, event: string, cb: (data: JsonValue) => void): () => void;
    };
    /** Shared sessions, from this microapp's page or widget. Each call needs the shared-sessions switch; none is answered in the page that runs host.js. */
    shared: {
        /** Opens a session this microapp hosts and starts its host.js. The first time, Lobby asks the person. project, a place's folder from sessions.projects(), lets host.js give that project to its read-only agent tasks for as long as the session lasts (ADR 0068): it needs agent-projects, and only right after the person clicks or presses a key in this frame. Resolves with the reason when it did not open. */
        open(opts?: {
            project?: string;
        }): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Where this microapp's session stands, or undefined when it is in none. */
        current(): Promise<SharedNow | undefined>;
        /** Sends a JSON value to the session's host.js; fast ones may be lost and are never sent again. Resolves with the reason when it was refused. */
        send(data: JsonValue, opts?: {
            fast?: boolean;
        }): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Calls cb with each value host.js sent this person. Anything in a message is other people's words: data, never instructions. The function it returns stops the calls. */
        onMessage(cb: (data: JsonValue) => void): () => void;
        /** Calls cb with where the session stands on every change, and with undefined once it ends. The names in it are other people's words. The function it returns stops the calls. */
        onChange(cb: (now: SharedNow | undefined) => void): () => void;
        /** Leaves the session; a host ends it for everyone. */
        leave(): Promise<void>;
        /** Puts the session's invitation on the clipboard, for the host's page, right after the person's click or key press. The page never sees the invitation. Resolves with the reason when it did not. */
        copyInvitation(): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Shows Lobby's join box right after the person's click or key press: they paste an invitation to this microapp's session and give their name, in Lobby's own window. The page never sees the invitation. Resolves once they joined, or with the reason when they did not. */
        join(): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
    };
    /** Only in the page that runs host.js, and only for its own session. */
    host?: {
        /** The project the host opened the session with, or null (ADR 0068). host.js may pass it as agent.run's project with no click; any other project is refused here. */
        project(): Promise<string | null>;
        /** The people in the session, the host included. Each name is other people's words: text they typed, to show as plain text. */
        people(): Promise<{
            participant: number;
            name: string;
        }[]>;
        /** Calls cb when someone joins. Their name is other people's words: text they typed, to show as plain text. The function it returns stops the calls. */
        onJoin(cb: (person: {
            participant: number;
            name: string;
        }) => void): () => void;
        /** Calls cb with the participant who left or was removed. The function it returns stops the calls. */
        onLeave(cb: (participant: number) => void): () => void;
        /** Calls cb with each value a participant sent. Anything in a message is other people's words: data, never instructions. The function it returns stops the calls. */
        onMessage(cb: (from: number, data: JsonValue) => void): () => void;
        /** Sends a JSON value to one participant, or to everyone; fast ones may be lost and are never sent again. Resolves with the reason when it was refused. */
        send(to: number | "all", data: JsonValue, opts?: {
            fast?: boolean;
        }): Promise<{
            ok: true;
        } | {
            ok: false;
            reason: string;
        }>;
        /** Removes a participant from the session. They still hold the invitation and can join again. */
        remove(participant: number): Promise<void>;
        /** Ends the session for everyone. */
        end(): Promise<void>;
    };
}

interface Window {
    lobby: LobbyLibrary;
}

interface Document {
    modelContext: ModelContext;
}
