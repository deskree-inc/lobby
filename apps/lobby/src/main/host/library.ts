// The library behind window.lobby in a microapp's frame. Every call is a microapp caller's, and the sessions
// permission is checked on every call and every push. State needs no permission: each call reads and writes
// only the caller's own. An agent task is started and cancelled as the caller, and its events go to its frames only.
// A direct command is run as the caller. A tool is registered by name only, from the caller's own widget, open full
// page or background page, and a call to another microapp's tool is the registry's to allow. Shared sessions are the
// caller's own: shared is refused from a host page's frame and host from any other, a host call acts only on the
// session of the frame that sent it, and nothing that crosses holds the session's id, key, invitation or relay.
import { clipboard, type WebFrameMain } from "electron";
import {
  LOBBY_AGENT_CANCEL, LOBBY_AGENT_END, LOBBY_AGENT_EVENT, LOBBY_AGENT_FOLLOW_UP, LOBBY_AGENT_RUN, LOBBY_CHOOSE_FOLDER, LOBBY_FOLDERS_ENTRIES, LOBBY_FOLDERS_LIST, LOBBY_FOLDERS_MOVE, LOBBY_FOLDERS_PICK, LOBBY_FOLDERS_READ, LOBBY_FOLDERS_TRASH, LOBBY_FOLDERS_WRITE, LOBBY_OPEN_LINK, LOBBY_LOCAL_FETCH, LOBBY_COMMANDS_RUN, LOBBY_COPY_RESUME, LOBBY_EVENTS_PUBLISH, LOBBY_HOST_PROJECT, LOBBY_NOTIFY, LOBBY_PREVIEW_OPEN, LOBBY_SURFACE, LOBBY_HOST_END, LOBBY_HOST_EVENT, LOBBY_HOST_PEOPLE,
  LOBBY_HOST_REMOVE, LOBBY_HOST_SEND, LOBBY_OPEN_PAGE, LOBBY_OPEN_SETTINGS, LOBBY_PERMISSIONS_REQUEST, LOBBY_SERVERS_BOARD, LOBBY_SERVERS_START, LOBBY_SERVERS_STOP, LOBBY_SERVERS_STOP_ALL, LOBBY_SESSIONS_CHANGED, LOBBY_SESSIONS_PROJECTS, LOBBY_SESSIONS_READ, LOBBY_SHARED_CURRENT, LOBBY_SHARED_EVENT,
  LOBBY_SPEECH_AUDIO, LOBBY_SPEECH_CLOSE, LOBBY_SPEECH_EVENT, LOBBY_SPEECH_HUSH, LOBBY_SPEECH_OPEN, LOBBY_SPEECH_PREPARE, LOBBY_SPEECH_SAY, LOBBY_SPEECH_STATUS, LOBBY_SPEECH_TERMS,
  LOBBY_SPEECH_VOICE_PREPARE, LOBBY_SPEECH_VOICE_STATUS,
  LOBBY_SHARED_COPY_INVITATION, LOBBY_SHARED_JOIN, LOBBY_SHARED_LEAVE, LOBBY_SHARED_OPEN, LOBBY_SHARED_SEND, LOBBY_SHOW_FOLDER, LOBBY_STATE_GET, LOBBY_STATE_KEYS, LOBBY_STATE_REMOVE, LOBBY_STATE_SET, LOBBY_TOOL_CALL,
  LOBBY_TOOL_REGISTER, LOBBY_TOOL_REPLY, LOBBY_TOOL_UNREGISTER,
} from "../../shared/ipc";
import type { JsonValue, MicroappTaskEvent, SessionsFeed, SharedNow } from "../../shared/library";
import type { SessionRecord } from "../../shared/types";
import type { MicroappTasks } from "../microapps/agent";
import type { FolderFiles } from "../microapps/folder-files";
import type { Grants } from "../microapps/grants";
import { isLocalPort, permissionsOf, type Microapp, type PermissionName } from "../microapps/manifest";
import type { MicroappState, StateResult } from "../microapps/state";
import type { Servers } from "../servers";
import type { Projects } from "../servers/projects";
import type { ToolRegistry } from "../microapps/tools";
import type { SessionsService, SessionsState } from "../sessions";
import type { Person, SessionEvent, Sessions } from "../sessions/service";
import type { SessionSettings } from "../sessions/settings";
import type { Kind, SessionId } from "../sessions/wire";
import { handleFor, handleFrameFor, type CallerCheck } from "./callers";
import type { Desk } from "../desk/desk";
import { LOBBY_DESK_STATUS, LOBBY_DESK_CHANGED, LOBBY_DESK_ADD, LOBBY_DESK_JOIN, LOBBY_DESK_TURN, LOBBY_DESK_PLACE, LOBBY_DESK_CHANGE, LOBBY_DESK_REMOVE, LOBBY_DESK_LEAVE, LOBBY_DESK_CLIPBOARD, LOBBY_DESK_ACCESS } from "../../shared/ipc";
import type { EventBus } from "./events";
import type { Notifier } from "./notify";
import type { Voice } from "./speak";
import type { Speech } from "./speech";
import type { Previews } from "./preview";
import type { FrameIdentity } from "./frames";
import { handleForHost, type HostPages } from "./host-page";
import { localInit, localPath, sendLocal, type LocalResult } from "./local-port";
import type { DirectCommands } from "./run-command";

// The resume command's one argument is a plain id, so pasting it into a terminal runs nothing else.
const PLAIN_ID = /^[A-Za-z0-9_-]{1,64}$/;

const BAD_KEY = "The key is not valid.";
const NOT_JSON = "The value is not JSON.";
const NOT_SERVING = "Only the microapp's own widget or page can serve a tool.";
const BAD_NAME = "The tool's name is not valid.";
const NOT_ALLOWED = "This call is not allowed from this page.";
const BAD_OPTIONS = "The options are not valid.";
const BAD_PARTICIPANT = "A message goes to a participant's number or to \"all\".";
const DECLINED = "Opening a session was not allowed.";
const ASKING = "Lobby is already asking the person about opening a session.";
const NOT_IN_A_SESSION = "This microapp is not in a session.";
const ONLY_THE_HOST = "Only the session's host can copy its invitation.";
const ALREADY_IN = "That microapp is already in a session.";
const JOIN_SHOWN = "Lobby's join box is already open.";
const JOIN_FAILED = "Lobby's join box could not be shown.";   // not Cancel's words, so a page can tell the two apart

// JSON: null, a boolean, a finite number, a string, an array of JSON, or a plain object of JSON with no cycle.
// The same rule is written out again in the preload, which may require nothing but electron.
export function isJson(value: unknown, path: Set<object> = new Set()): value is JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || path.has(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return false;
  path.add(value);
  const ok = Object.values(value).every((v) => isJson(v, path));
  path.delete(value);
  return ok;
}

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

// Built field by field: nothing else the service holds is copied, the session's id least of all.
const personOf = (p: Person) => ({ participant: p.participant, name: p.name });
const resultOf = (r: { ok: true } | { ok: false; reason: string }): { ok: true } | { ok: false; reason: string } =>
  r.ok ? { ok: true } : { ok: false, reason: r.reason };

// A message's options: none, or a plain object whose fast is a boolean or missing.
function kindOf(opts: unknown): Kind | undefined {
  if (opts === undefined) return "reliable";
  if (typeof opts !== "object" || opts === null || Array.isArray(opts)) return undefined;
  const { fast } = opts as { fast?: unknown };
  if (fast !== undefined && typeof fast !== "boolean") return undefined;
  return fast === true ? "fast" : "reliable";
}

// The names a microapp may ask for in place: every named permission but shared sessions.
const ASKABLE: ReadonlySet<string> = new Set<PermissionName>(["sessions", "agent-read", "agent-act", "agent-projects", "commands", "servers", "outside-tools", "camera", "microphone", "screen", "peer-connections", "speech", "desk", "notifications", "background"]);

// start's options: none, or a plain object with a port from 1 to 65535 and replace as a boolean, each optional.
function startOptions(opts: unknown): { port?: number; replace?: boolean } | undefined {
  if (opts === undefined) return {};
  if (typeof opts !== "object" || opts === null || Array.isArray(opts)) return undefined;
  const { port, replace } = opts as { port?: unknown; replace?: unknown };
  if (port !== undefined && !(Number.isInteger(port) && (port as number) > 0 && (port as number) < 65_536)) return undefined;
  if (replace !== undefined && typeof replace !== "boolean") return undefined;
  return { ...(port !== undefined ? { port: port as number } : {}), ...(replace !== undefined ? { replace } : {}) };
}

const isParticipant = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

export function startLibrary(deps: {
  check: CallerCheck;
  grants: Grants;
  sessions: SessionsService;
  identity: Pick<FrameIdentity, "microappOf">;
  manifestOf?(id: string): Microapp | undefined;
  widgets(): WebFrameMain[];                               // the board's direct children, the open full pages', host pages' and background pages' main frames
  surfaceOf?(frame: WebFrameMain): "widget" | "page" | "background" | "host";
  openSettings(): void;
  openPage(id: string): Promise<boolean>;               // this microapp's own full page, inside, in front; false when it has none
  showFolder(path: unknown): Promise<boolean>;          // a folder in a Finder window; false for anything that is not a folder
  chooseFolder?(): Promise<string | null>;              // the system's folder dialog; the folder picked, or null
  openLink?(url: unknown): Promise<boolean>;            // an https page in the default browser; false for any other address
  state: MicroappState;
  // Files in the folders the person picked for the caller (ADR 0094), and Lobby's folder dialog for one of them.
  folderFiles?: FolderFiles;
  pickFolder?(id: string, index: number): Promise<{ ok: true } | { ok: false; reason: string }>;
  events?: EventBus;
  notifier?: Notifier;
  speech?: Speech;
  voice?: Voice;
  desk?: { service: Desk; nameOf(id: string): string; openAccess(): Promise<{ ok: true } | { ok: false; reason: string }> };
  previews?: Previews;
  agent?: MicroappTasks;
  commands?: DirectCommands;
  projects?: Pick<Projects, "list">;
  // Asks the person about these permissions in Lobby's own dialog (ADR 0037).
  askPermission?(id: string, names: PermissionName[]): Promise<"allow" | "dont-allow" | "settings">;
  openMicroappSettings?(id: string): void;
  servers?: Servers;
  tools?: {
    registry: ToolRegistry;
    servesTools(frame: WebFrameMain, id: string): boolean;  // this microapp's widget, open full page or background page, by node and token
    registered(frame: WebFrameMain, id: string): void;      // a name from that frame was accepted
    reply(from: WebFrameMain, requestId: string, outcome: { ok: true; value: unknown } | { ok: false }): void;
  };
  shared?: {
    sessions: Sessions;
    settings: Pick<SessionSettings, "relay" | "openAllowed" | "allowOpen" | "relayOnly" | "hostNoticeSeen" | "sawHostNotice">;
    hostPages: Pick<HostPages, "sessionOf" | "frames">;
    background: { microappOf(frame: WebFrameMain | null): string | undefined };   // pages loaded unseen for tool calls
    removing(id: string): boolean;
    installOf(id: string): string | undefined;               // changes with each update, so a yes is for one install
    ask(id: string, needs: { open: boolean; notice: boolean }): Promise<"allow" | "not-now">;   // the first-open dialog
    join(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;   // Lobby's join box, start to end (ADR 0062)
  };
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

  handleFrameFor("microapp", LOBBY_SURFACE, check, (_caller, frame) => deps.surfaceOf?.(frame) ?? "page");

  // The project a host chose when it opened its session (ADR 0068), by microapp, while that session lasts. host.js may
  // give it to a read-only task with no click, as the host clicked to open the session with it.
  const sessionProjects = new Map<string, string>();
  const hostFrame = (frame: WebFrameMain) => deps.shared?.hostPages.sessionOf(frame) !== undefined;

  // Opens the settings view and does nothing else: no grant changes and nothing comes back.
  handleFor("microapp", LOBBY_OPEN_SETTINGS, check, () => {
    deps.openSettings();
  });

  // Opens the caller's own page, never another microapp's: the id is the check's, not the page's. The preload sends it
  // only right after a click or key press in the frame.
  handleFor("microapp", LOBBY_OPEN_PAGE, check, (caller) => deps.openPage(caller.id));

  // Shows a folder in Finder for any microapp, with no permission: it can only show a folder, never open a file or
  // launch anything (see show-folder.ts). The preload sends it only right after a click or key press in the frame.
  handleFor("microapp", LOBBY_SHOW_FOLDER, check, (_caller, path) => deps.showFolder(path));

  // Opens the system's folder dialog for any microapp, with no permission: the microapp names nothing and is given
  // only the folder the person picked (see choose-folder.ts). The preload sends it only right after a click or key press.
  handleFor("microapp", LOBBY_CHOOSE_FOLDER, check, () => deps.chooseFolder?.() ?? null);
  handleFor("microapp", LOBBY_OPEN_LINK, check, (_caller, url) => deps.openLink?.(url) ?? false);

  // A request to a program on this Mac, sent by main (see local-port.ts): only to a port the caller's manifest declares
  // in "local" and the person switched on, asked again when the answer is back, so a switch turned off meanwhile
  // returns nothing.
  handleFor("microapp", LOBBY_LOCAL_FETCH, check, async (caller, port, path, init): Promise<LocalResult> => {
    const off: LocalResult = { ok: false, reason: "Talking to programs on this Mac is switched off for this microapp." };
    if (!isLocalPort(port) || !deps.manifestOf?.(caller.id)?.local?.includes(port) || !grants.has(caller.id, "local")) return off;
    const at = localPath(path), sent = localInit(init);
    if (at === undefined || sent === undefined) return { ok: false, reason: "That request isn't one Lobby sends." };
    const result = await sendLocal(port, at, sent);
    return grants.has(caller.id, "local") ? result : off;
  });

  // Each state call is the caller's own: nothing in the arguments names whose state it is. The store's result
  // goes back as it is, so the preload rejects with exactly its reason.
  const keyed = <T>(key: unknown, work: (key: string) => Promise<StateResult<T>>): Promise<StateResult<T>> =>
    typeof key === "string" ? work(key) : Promise.resolve({ ok: false, reason: BAD_KEY });
  handleFor("microapp", LOBBY_STATE_GET, check, (caller, key) => keyed(key, (k) => deps.state.get(caller.id, k)));
  handleFor("microapp", LOBBY_STATE_SET, check, (caller, key, value) => keyed(key, (k) =>
    isJson(value) ? deps.state.set(caller.id, k, value) : Promise.resolve({ ok: false, reason: NOT_JSON })));
  handleFor("microapp", LOBBY_STATE_REMOVE, check, (caller, key) => keyed(key, (k) => deps.state.remove(caller.id, k)));
  handleFor("microapp", LOBBY_STATE_KEYS, check, (caller) => deps.state.keys(caller.id));

  // Files in a folder the person picked for the caller (ADR 0094). The id is the check's; the folder is read again
  // from the grants at every call, so a switch turned off refuses the next one. Results go back as they are, so the
  // preload rejects with exactly their reason. pick is sent by the preload only right after a click or key press.
  if (deps.folderFiles) {
    const files = deps.folderFiles;
    handleFor("microapp", LOBBY_FOLDERS_LIST, check, (caller) => files.list(caller.id));
    handleFor("microapp", LOBBY_FOLDERS_ENTRIES, check, (caller, index, dir) => files.entries(caller.id, index, dir));
    handleFor("microapp", LOBBY_FOLDERS_READ, check, (caller, index, path, opts) => files.read(caller.id, index, path, opts));
    handleFor("microapp", LOBBY_FOLDERS_WRITE, check, (caller, index, path, data, opts) => files.write(caller.id, index, path, data, opts));
    handleFor("microapp", LOBBY_FOLDERS_TRASH, check, (caller, index, path) => files.trash(caller.id, index, path));
    handleFor("microapp", LOBBY_FOLDERS_MOVE, check, (caller, index, from, to) => files.move(caller.id, index, from, to));
  }
  if (deps.pickFolder) {
    const pick = deps.pickFolder;
    handleFor("microapp", LOBBY_FOLDERS_PICK, check, (caller, index) => Number.isInteger(index) && (index as number) >= 0
      ? pick(caller.id, index as number)
      : { ok: false, reason: "That microapp does not declare that folder." });
  }

  // A preview window (ADR 0068). The preload sends it only right after a click or key press in the frame.
  if (deps.previews) {
    const previews = deps.previews;
    handleFor("microapp", LOBBY_PREVIEW_OPEN, check, (caller, port, path) => previews.open(caller.id, port, path));
  }

  if (deps.notifier) {
    const notifier = deps.notifier;
    handleFor("microapp", LOBBY_NOTIFY, check, (caller, req) => notifier.notify(caller.id, req));
  }

  // Speech turned into text (ADR 0090). A stream's lines go only to the frame that opened it, and a frame that has
  // gone closes its stream; the id is the check's, never the page's.
  if (deps.speech) {
    const speech = deps.speech;
    handleFor("microapp", LOBBY_SPEECH_STATUS, check, (caller) => speech.status(caller.id));
    handleFor("microapp", LOBBY_SPEECH_PREPARE, check, (caller) => speech.prepare(caller.id));
    handleFrameFor("microapp", LOBBY_SPEECH_OPEN, check, (caller, frame, opts) => speech.open(caller.id, opts, (event) => {
      try {
        if (frame.isDestroyed() || identity.microappOf(frame) !== caller.id) return false;
        frame.send(LOBBY_SPEECH_EVENT, event.kind === "line" ? { line: event.line } : { closed: { stream: event.stream, reason: event.reason } });
        return true;
      } catch {
        return false;
      }
    }));
    handleFor("microapp", LOBBY_SPEECH_AUDIO, check, (caller, stream, samples) => { speech.audio(caller.id, stream, samples); });
    handleFor("microapp", LOBBY_SPEECH_TERMS, check, (caller, terms) => speech.terms(caller.id, terms));
    handleFor("microapp", LOBBY_SPEECH_CLOSE, check, (caller, stream) => { speech.close(caller.id, stream); });
  }
  // Text into speech, under the same switch. The sound goes only to the frame that asked, which plays it: main
  // opens no speaker.
  if (deps.voice) {
    const voice = deps.voice;
    handleFor("microapp", LOBBY_SPEECH_VOICE_STATUS, check, (caller) => voice.status(caller.id));
    handleFor("microapp", LOBBY_SPEECH_VOICE_PREPARE, check, (caller) => voice.prepare(caller.id));
    handleFrameFor("microapp", LOBBY_SPEECH_SAY, check, (caller, frame, text, opts) => voice.say(caller.id, text, opts, (event) => {
      try {
        if (frame.isDestroyed() || identity.microappOf(frame) !== caller.id) return false;
        frame.send(LOBBY_SPEECH_EVENT, event.kind === "sound"
          ? { sound: { say: event.say, rate: event.rate, pcm: event.pcm } }
          : { said: event.reason === undefined ? { say: event.say, ok: event.ok } : { say: event.say, ok: event.ok, reason: event.reason } });
        return true;
      } catch {
        return false;
      }
    }));
    handleFor("microapp", LOBBY_SPEECH_HUSH, check, (caller) => { voice.hush(caller.id); });
  }

  // An event the caller publishes (ADR 0068): the bus checks the name against the caller's own manifest, and the id is
  // the check's, never the page's.
  if (deps.events) {
    const events = deps.events;
    handleFor("microapp", LOBBY_EVENTS_PUBLISH, check, (caller, event, data) => events.publish(caller.id, event, data));
  }

  if (deps.agent) {
    const agent = deps.agent;
    // A task's events go to each frame of the microapp that started it, checked again just before each send.
    const sendEvent = (id: string, taskId: string, event: MicroappTaskEvent): void => {
      for (const frame of deps.widgets()) {
        try {
          if (identity.microappOf(frame) === id) frame.send(LOBBY_AGENT_EVENT, { taskId, event });
        } catch {
          // A frame that went away never stops the send to the others.
        }
      }
    };
    // The task's id is known only once start resolves, so the events that come first wait for it. The request
    // is checked by start, and nothing in it names who the caller is.
    const started = async (id: string, begin: (onEvent: (e: MicroappTaskEvent) => void) => Promise<{ ok: true; taskId: string } | { ok: false; reason: string }>) => {
      let taskId: string | undefined;
      const early: MicroappTaskEvent[] = [];
      const result = await begin((event) => {
        if (taskId === undefined) early.push(event);
        else sendEvent(id, taskId, event);
      });
      if (result.ok) {
        taskId = result.taskId;
        for (const event of early) sendEvent(id, taskId, event);
      }
      return result;
    };
    // From a host page, a project is taken only when it is the one the host opened the session with (ADR 0068); any
    // other frame's preload sent it only right after a click.
    handleFrameFor("microapp", LOBBY_AGENT_RUN, check, (caller, frame, req) => {
      const project = typeof req === "object" && req !== null ? (req as { project?: unknown }).project : undefined;
      if (project !== undefined && hostFrame(frame) && (sessionProjects.get(caller.id) !== project || deps.shared?.sessions.of(caller.id)?.role !== "host")) {
        return { ok: false, reason: "host.js may give a task only the project its session was opened with." };
      }
      return started(caller.id, (onEvent) => agent.start(caller.id, req as Parameters<MicroappTasks["start"]>[1], onEvent));
    });
    // A kept task's next turn (ADR 0068): only the caller's own task, by the id of its last turn.
    handleFor("microapp", LOBBY_AGENT_FOLLOW_UP, check, (caller, taskId, req) =>
      typeof taskId === "string"
        ? started(caller.id, (onEvent) => agent.followUp(caller.id, taskId, req as { prompt: string; data?: string }, onEvent))
        : { ok: false, reason: "That task is not kept open, or its session has closed." });
    handleFor("microapp", LOBBY_AGENT_END, check, async (caller, taskId) => {
      if (typeof taskId === "string") await agent.end(caller.id, taskId);
    });
    handleFor("microapp", LOBBY_AGENT_CANCEL, check, async (caller, taskId) => {
      if (typeof taskId === "string") await agent.cancel(caller.id, taskId);
    });
  }

  if (deps.commands) {
    const commands = deps.commands;
    // run checks the arguments, and nothing in them names who the caller is.
    handleFor("microapp", LOBBY_COMMANDS_RUN, check, (caller, argv, opts) =>
      commands.run(caller.id, argv as string[], opts as { timeoutMs?: number; purpose?: string } | undefined));
  }

  // A permission asked for on the person's click, in Lobby's own dialog (ADR 0037). Only named permissions the caller's
  // manifest declares; never shared sessions or a folder, which keep their own ways. Agent edits and programs are not
  // asked here while shared sessions is on, since that pair is said only in settings with its warning. One ask at a time
  // per microapp; Allow turns on exactly the switches settings shows, and nothing else changes.
  if (deps.askPermission && deps.manifestOf) {
    const askPermission = deps.askPermission;
    const manifestOf = deps.manifestOf;
    const asking = new Set<string>();
    handleFor("microapp", LOBBY_PERMISSIONS_REQUEST, check, async (caller, names) => {
      const m = manifestOf(caller.id);
      if (m === undefined || !Array.isArray(names) || names.length === 0 || names.length > 8) return false;
      const declared: string[] = permissionsOf(m);
      const wanted = [...new Set(names)];
      if (!wanted.every((n): n is PermissionName => typeof n === "string" && ASKABLE.has(n) && declared.includes(n))) return false;
      const missing = wanted.filter((n) => !grants.has(caller.id, n));
      if (missing.length === 0) return true;
      if (grants.has(caller.id, "shared-sessions") && missing.some((n) => n === "agent-act" || n === "commands")) return false;
      if (asking.has(caller.id)) return false;
      asking.add(caller.id);
      try {
        const answer = await askPermission(caller.id, missing);
        if (answer === "settings") deps.openMicroappSettings?.(caller.id);
        if (answer !== "allow") return false;
        for (const n of missing) await grants.set(caller.id, n, true);
        return true;
      } catch {
        return false;
      } finally {
        asking.delete(caller.id);
      }
    });
  }

  // One mouse and keyboard for several computers (ADR 0095). Every call is under the desk switch, asked again each time.
  // The preload sends add, join, turn on, remove, leave and access only right after a click or key press in the frame.
  // What a frame is told holds no key, click, clipboard, code or address.
  if (deps.desk) {
    const { service, nameOf, openAccess } = deps.desk;
    const NOT_ON = { ok: false, reason: "Sharing the mouse and keyboard is switched off for this microapp." } as const;
    const on = (id: string) => grants.has(id, "desk");
    handleFor("microapp", LOBBY_DESK_STATUS, check, (caller) => (on(caller.id) ? service.status() : { state: "off" }));
    handleFor("microapp", LOBBY_DESK_ADD, check, (caller) => (on(caller.id) ? service.add(nameOf(caller.id)) : NOT_ON));
    handleFor("microapp", LOBBY_DESK_JOIN, check, (caller) => (on(caller.id) ? service.join(nameOf(caller.id)) : NOT_ON));
    handleFor("microapp", LOBBY_DESK_TURN, check, (caller, to) => (on(caller.id) ? service.turn(to === true) : NOT_ON));
    handleFor("microapp", LOBBY_DESK_PLACE, check, (caller, id, at) => (on(caller.id) ? service.place(id, at) : NOT_ON));
    handleFor("microapp", LOBBY_DESK_CHANGE, check, (caller, id, to) => (on(caller.id) ? service.change(id, to) : NOT_ON));
    handleFor("microapp", LOBBY_DESK_REMOVE, check, (caller, id) => (on(caller.id) ? service.remove(id) : NOT_ON));
    handleFor("microapp", LOBBY_DESK_LEAVE, check, (caller) => (on(caller.id) ? service.leave() : NOT_ON));
    handleFor("microapp", LOBBY_DESK_CLIPBOARD, check, (caller, to) => (on(caller.id) ? service.setClipboard(to) : NOT_ON));
    handleFor("microapp", LOBBY_DESK_ACCESS, check, (caller) => (on(caller.id) ? openAccess() : NOT_ON));
    const tell = (only?: string) => {
      for (const frame of deps.widgets()) {
        try {
          const id = identity.microappOf(frame);
          if (id === undefined || (only !== undefined && id !== only) || frame.isDestroyed()) continue;
          frame.send(LOBBY_DESK_CHANGED, on(id) ? service.status() : { state: "off" });
        } catch {
          // The frame went away.
        }
      }
    };
    service.onChange(() => tell());
    grants.onChange((id, p) => { if (p === "desk") tell(id); });
  }

  // Lobby's project list, under sessions: the folders it holds are the ones each session's record already shows. Under
  // agent-projects too, whose tasks read a project only from this list (ADR 0058).
  if (deps.projects) {
    const projects = deps.projects;
    handleFor("microapp", LOBBY_SESSIONS_PROJECTS, check, (caller) =>
      grants.has(caller.id, "sessions") || grants.has(caller.id, "agent-projects") ? projects.list() : Promise.resolve([]));
  }

  // The servers (ADR 0036), each call under the switch, asked again on every call. The preload sends start, stop and
  // stopAll only right after a click or key press in the frame. start takes a project folder and an entry's name, and
  // the service starts only an entry of that folder's own launch.json, in a folder on Lobby's list. A start Lobby has
  // no approval for is asked about in Lobby's own dialog first (issue #294). The board is told which microapp asks, from
  // the check, so only that microapp's own runs come with their command line and folder (ADR 0049).
  if (deps.servers) {
    const servers = deps.servers;
    const on = (id: string) => grants.has(id, "servers");
    handleFor("microapp", LOBBY_SERVERS_BOARD, check, (caller) => (on(caller.id) ? servers.board(caller.id) : Promise.resolve(null)));
    handleFor("microapp", LOBBY_SERVERS_START, check, async (caller, folder, name, opts) => {
      if (!on(caller.id)) return { ok: false, reason: "off" };
      const o = startOptions(opts);
      if (typeof folder !== "string" || typeof name !== "string" || o === undefined) return { ok: false, reason: "not-found" };
      return servers.start(caller.id, folder, name, o);
    });
    handleFor("microapp", LOBBY_SERVERS_STOP, check, (caller, pid) =>
      on(caller.id) && Number.isInteger(pid) && (pid as number) > 1 ? servers.stop(pid as number) : Promise.resolve(false));
    handleFor("microapp", LOBBY_SERVERS_STOP_ALL, check, (caller) => (on(caller.id) ? servers.stopAll() : Promise.resolve(false)));
  }

  if (deps.tools) {
    const tools = deps.tools;
    // Only the name crosses: the definition listed is always the manifest's. A tool is served only from the
    // microapp's widget frame, its open full page's main frame or its background page's main frame, never from a
    // frame nested in any of them.
    handleFrameFor("microapp", LOBBY_TOOL_REGISTER, check, (caller, frame, name) => {
      if (!tools.servesTools(frame, caller.id)) return { ok: false, reason: NOT_SERVING };
      if (typeof name !== "string") return { ok: false, reason: BAD_NAME };
      const result = tools.registry.register(caller.id, name);
      if (!result.ok) return result;
      tools.registered(frame, caller.id);
      return { ok: true };
    });
    handleFrameFor("microapp", LOBBY_TOOL_UNREGISTER, check, (caller, frame, name) => {
      if (tools.servesTools(frame, caller.id) && typeof name === "string") tools.registry.unregister(caller.id, name);
    });
    // The caller is always the sending frame's microapp; the registry checks the tool and the caller's use of it.
    handleFor("microapp", LOBBY_TOOL_CALL, check, (caller, microapp, tool, input) =>
      typeof microapp === "string" && typeof tool === "string"
        ? tools.registry.call({ kind: "microapp", id: caller.id }, microapp, tool, input)
        : { ok: false, reason: BAD_NAME });
    // The runner settles a call only from the frame it sent the call to. Anything but a plain success is a failure.
    handleFrameFor("microapp", LOBBY_TOOL_REPLY, check, (_caller, frame, requestId, outcome) => {
      if (typeof requestId !== "string") return;
      const ok = typeof outcome === "object" && outcome !== null && (outcome as { ok?: unknown }).ok === true;
      tools.reply(frame, requestId, ok ? { ok: true, value: (outcome as { value?: unknown }).value } : { ok: false });
    });
  }

  if (deps.shared) {
    const { sessions, settings, hostPages, background } = deps.shared;
    const shared = deps.shared;
    // Refused from a host page's frame: host.js has the host calls instead. Any other call starts the microapp's pushes,
    // so a page whose session was joined from settings, and never opened here, hears it too.
    const handleShared = (channel: string, fn: (id: string, frame: WebFrameMain, ...args: unknown[]) => unknown) =>
      handleFrameFor("microapp", channel, check, (caller, frame, ...args) => {
        if (hostPages.sessionOf(frame) !== undefined) throw new Error(NOT_ALLOWED);
        watch(caller.id);
        return fn(caller.id, frame, ...args);
      });

    const nowOf = (id: string): SharedNow | undefined => {
      const s = sessions.of(id);
      return s === undefined ? undefined : { role: s.role, you: s.you, state: s.state, people: s.people.map(personOf), path: s.path };
    };

    // To the microapp's own widget and full-page frames, never a host page's, each checked again just before the send.
    const toPages = (id: string, message: { t: "message"; data: JsonValue } | { t: "change"; now?: SharedNow }) => {
      for (const frame of deps.widgets()) {
        try {
          if (hostPages.sessionOf(frame) === undefined && identity.microappOf(frame) === id) frame.send(LOBBY_SHARED_EVENT, message);
        } catch {
          // A frame that went away never stops the send to the others.
        }
      }
    };
    // One listener for each microapp that ever made a shared call, for as long as Lobby runs.
    const watched = new Set<string>();
    const watch = (id: string) => {
      if (watched.has(id)) return;
      watched.add(id);
      sessions.onPage(id, (e: SessionEvent) => {
        if (e.t === "message") toPages(id, { t: "message", data: e.data });
        else if (e.t === "ended") {
          sessionProjects.delete(id);
          toPages(id, { t: "change" });
        }
        else toPages(id, { t: "change", now: nowOf(id) });
      });
    };

    // To the session's own host page only, checked again just before the send.
    const toHost = (session: SessionId, message: { t: "join"; person: Person } | { t: "leave"; participant: number } | { t: "message"; from: number; data: JsonValue }) => {
      for (const frame of hostPages.frames()) {
        try {
          if (hostPages.sessionOf(frame) === session) frame.send(LOBBY_HOST_EVENT, message);
        } catch {
          // A host page that went away gets nothing.
        }
      }
    };
    // From the moment open resolves: anyone already in the session is in host.people().
    const watchHost = (session: SessionId) => {
      sessions.onHost(session, (e: SessionEvent) => {
        if (e.t === "joined") toHost(session, { t: "join", person: personOf(e.person) });
        else if (e.t === "left") toHost(session, { t: "leave", participant: e.participant });
        else if (e.t === "message") toHost(session, { t: "message", from: e.from, data: e.data });
      });
    };

    const open = async (id: string): Promise<{ ok: true } | { ok: false; reason: string }> => {
      watch(id);
      const opened = await sessions.open(id);
      if (!opened.ok) return { ok: false, reason: opened.reason };
      watchHost(opened.session);
      return { ok: true };
    };

    // Asked once per install (decision 17). Refusals that need no dialog come first, in the service's own words: open
    // refuses each of them before it awaits anything, so it is asked in the same tick they are checked in. With
    // relay-only off, the address notice for hosts is asked once, beside the first-open question in the same dialog
    // (issue #305), and kept only on Allow.
    const asking = new Set<string>();
    handleShared(LOBBY_SHARED_OPEN, async (id, frame, opts) => {
      if (background.microappOf(frame) !== undefined) throw new Error(NOT_ALLOWED);
      // A project for host.js (ADR 0068): one on Lobby's list, under agent-projects. The preload sent it only right
      // after a click.
      const project = typeof opts === "object" && opts !== null ? (opts as { project?: unknown }).project : undefined;
      if (project !== undefined) {
        const listed = typeof project === "string" && grants.has(id, "agent-projects")
          && (await deps.projects?.list() ?? []).some((p) => p.places.some((pl) => pl.folder === project));
        if (!listed) return { ok: false, reason: "That folder is not a project on Lobby's list, or reading projects is switched off for this microapp." };
      }
      const opened = await openAsked(id, frame);
      if (opened.ok && typeof project === "string") sessionProjects.set(id, project);
      return opened;
    });
    const openAsked = async (id: string, _frame: WebFrameMain): Promise<{ ok: true } | { ok: false; reason: string }> => {
      if (!grants.has(id, "shared-sessions") || shared.removing(id) || sessions.inSession(id) || settings.relay() === undefined) {
        return resultOf(await sessions.open(id));
      }
      const install = shared.installOf(id);
      const needs = { open: !(install !== undefined && settings.openAllowed(id, install)), notice: !settings.relayOnly() && !settings.hostNoticeSeen() };
      if (!needs.open && !needs.notice) return open(id);
      if (asking.has(id)) return { ok: false, reason: ASKING };
      asking.add(id);
      let answer: "allow" | "not-now";
      try {
        answer = await shared.ask(id, needs);
      } catch {
        answer = "not-now";
      } finally {
        asking.delete(id);
      }
      if (answer !== "allow") return { ok: false, reason: DECLINED };
      // Kept only for the install the person was asked about, and only while it may still open sessions.
      if (needs.open && install !== undefined && grants.has(id, "shared-sessions") && !shared.removing(id)) await settings.allowOpen(id, install);
      if (needs.notice) await settings.sawHostNotice();
      return open(id);
    };
    handleShared(LOBBY_SHARED_CURRENT, (id) => nowOf(id));
    handleShared(LOBBY_SHARED_SEND, (id, _frame, data, opts) => {
      const kind = kindOf(opts);
      if (!isJson(data)) return { ok: false, reason: NOT_JSON };
      if (kind === undefined) return { ok: false, reason: BAD_OPTIONS };
      return resultOf(sessions.fromPage(id, data, kind));
    });
    // The host's own page puts the invitation on the clipboard from a button of its own, right after the person's click
    // (the preload checks it): the invitation goes from the service to the clipboard, and the page only learns whether
    // it did. A guest's page, or one in no session, is told why not (ADR 0052).
    handleShared(LOBBY_SHARED_COPY_INVITATION, (id, frame) => {
      if (background.microappOf(frame) !== undefined) throw new Error(NOT_ALLOWED);
      const now = sessions.of(id);
      if (now === undefined) return { ok: false, reason: NOT_IN_A_SESSION };
      const text = sessions.invitation(now.session);
      if (text === undefined) return { ok: false, reason: ONLY_THE_HOST };
      clipboard.writeText(text);
      return { ok: true };
    });
    // Lobby's join box for this microapp's session, right after the person's click (the preload checks it; ADR 0062).
    // What they paste stays in the main process; the page learns only whether they joined. One box per microapp.
    const joining = new Set<string>();
    handleShared(LOBBY_SHARED_JOIN, async (id, frame) => {
      if (background.microappOf(frame) !== undefined) throw new Error(NOT_ALLOWED);
      if (sessions.inSession(id)) return { ok: false, reason: ALREADY_IN };
      if (joining.has(id)) return { ok: false, reason: JOIN_SHOWN };
      joining.add(id);
      try {
        return await shared.join(id);
      } catch {
        return { ok: false, reason: JOIN_FAILED };
      } finally {
        joining.delete(id);
      }
    });
    handleShared(LOBBY_SHARED_LEAVE, async (id) => {
      await sessions.leave(id);
    });

    // Each acts on the session of the host page that sent it, and on nothing its arguments name.
    const ownSession = (id: string, session: SessionId) => sessions.of(id)?.session === session;
    handleForHost(LOBBY_HOST_PROJECT, check, hostPages, (session, caller) =>
      ownSession(caller.id, session) ? sessionProjects.get(caller.id) ?? null : null);
    handleForHost(LOBBY_HOST_PEOPLE, check, hostPages, (session, caller) =>
      ownSession(caller.id, session) ? sessions.of(caller.id)!.people.map(personOf) : []);
    handleForHost(LOBBY_HOST_SEND, check, hostPages, (session, _caller, to, data, opts) => {
      const kind = kindOf(opts);
      if (to !== "all" && !isParticipant(to)) return { ok: false, reason: BAD_PARTICIPANT };
      if (!isJson(data)) return { ok: false, reason: NOT_JSON };
      if (kind === undefined) return { ok: false, reason: BAD_OPTIONS };
      return resultOf(sessions.fromHost(session, to, data, kind));
    });
    handleForHost(LOBBY_HOST_REMOVE, check, hostPages, (session, _caller, participant) => {
      if (isParticipant(participant)) sessions.remove(session, participant);
    });
    handleForHost(LOBBY_HOST_END, check, hostPages, async (session, caller) => {
      if (ownSession(caller.id, session)) await sessions.leave(caller.id);
    });
  }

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
