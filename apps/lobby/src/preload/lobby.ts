// The one preload, run in the window's page and in every frame inside it. The board's own page gets
// window.lobbyBoard and every other frame gets window.lobby. That split is a convenience: the main process
// checks the sending frame of every call. A sandboxed preload cannot import src/shared/ipc.ts, so the channel
// names are repeated here as literals. The shared/library import is type-only, so the build erases it.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { DeskStatus, FolderEntry, FolderInfo, JsonValue, LobbyLibrary, MicroappTaskEvent, SessionsFeed, SharedNow, SpeechLine, SpeechSound, SpeechStatus, TrackpadMoment } from "../shared/library";

const NOT_JSON = "The value is not JSON.";

// The main process's JSON rule, written out again because this preload may require nothing but electron.
function isJson(value: unknown, path: Set<object> = new Set()): value is JsonValue {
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

// A state call resolves to the store's value, or rejects with exactly the store's reason.
async function stateCall<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = await ipcRenderer.invoke(channel, ...args) as { ok: true; value: T } | { ok: false; reason: string };
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

// A push channel's listener for one callback. A callback that throws stops neither the others nor later pushes.
function listen<T>(channel: string, deliver: (message: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, message: T) => {
    try {
      deliver(message);
    } catch {
      // The page's own error is the page's.
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

type Sent = { ok: true } | { ok: false; reason: string };
type Person = { participant: number; name: string };
type SharedEvent = { t: "message"; data: JsonValue } | { t: "change"; now?: SharedNow };
type HostEvent = { t: "join"; person: Person } | { t: "leave"; participant: number } | { t: "message"; from: number; data: JsonValue };

// A message that is not JSON is refused here, before it is sent, as the main process would refuse it.
const notJson = (): Promise<Sent> => Promise.resolve({ ok: false, reason: NOT_JSON });

type AgentResult = { ok: true; taskId: string } | { ok: false; reason: string };
type AgentMessage = { taskId: string; event: MicroappTaskEvent };

// Each task's events go to the onEvent of the run that started it, until its done. Every frame of the microapp
// gets them, so an id not known yet is held only while a run of this frame waits for its own id.
const agentRuns = new Map<string, (e: MicroappTaskEvent) => void>();
let agentStarting = 0;
let agentEarly: AgentMessage[] = [];
let agentListening = false;

function agentDeliver({ taskId, event }: AgentMessage): void {
  const onEvent = agentRuns.get(taskId);
  if (onEvent === undefined) return;
  if (event.type === "done") agentRuns.delete(taskId);
  try {
    onEvent(event);
  } catch {
    // The page's own error never stops the events of its other tasks.
  }
}

// A task that reads a project starts only right after a click or key press in this frame (ADR 0058), so a microapp
// cannot go through the person's projects on its own. The activation is read here, where the page cannot reach it.
const PROJECT_NEEDS_CLICK = "A task that reads a project starts only right after a click or key press.";

async function agentRun(req: unknown, onEvent: (e: MicroappTaskEvent) => void): Promise<AgentResult> {
  // host.js gives only its session's project, which main checks (ADR 0068): there is no click in a host page.
  if (!onHost && req !== null && typeof req === "object" && (req as { project?: unknown }).project !== undefined && !navigator.userActivation.isActive) {
    return { ok: false, reason: PROJECT_NEEDS_CLICK };
  }
  return agentStart(() => ipcRenderer.invoke("lobby:agent-run", req) as Promise<AgentResult>, onEvent);
}

// A kept task's next turn (ADR 0068): its events go to this onEvent, by the new turn's id.
const agentFollowUp = (taskId: unknown, req: unknown, onEvent: (e: MicroappTaskEvent) => void): Promise<AgentResult> =>
  agentStart(() => ipcRenderer.invoke("lobby:agent-follow-up", taskId, req) as Promise<AgentResult>, onEvent);

async function agentStart(invoke: () => Promise<AgentResult>, onEvent: (e: MicroappTaskEvent) => void): Promise<AgentResult> {
  if (!agentListening) {
    agentListening = true;
    ipcRenderer.on("lobby:agent-event", (_event: IpcRendererEvent, message: AgentMessage) => {
      if (agentRuns.has(message.taskId)) agentDeliver(message);
      else if (agentStarting > 0) agentEarly.push(message);
    });
  }
  agentStarting += 1;
  try {
    const result = await invoke();
    if (result.ok) {
      agentRuns.set(result.taskId, onEvent);
      const held = agentEarly.filter((m) => m.taskId === result.taskId);
      agentEarly = agentEarly.filter((m) => m.taskId !== result.taskId);
      for (const message of held) agentDeliver(message);
    }
    return result;
  } finally {
    agentStarting -= 1;
    if (agentStarting === 0) agentEarly = [];
  }
}

// document.modelContext is Lobby's own, at one pinned draft: the WebMCP draft community group report of 2026-11-24
// (https://webmachinelearning.github.io/webmcp), entry point document.modelContext. The engine's own is never used.
// Each execute stays here, in this world, and the main process hears the tool's name only: the manifest owns the
// name, description and input schema. A name the main process refuses has its execute dropped, so it never runs.
type Execute = (input: unknown) => unknown;
type ToolOutcome = { ok: true; value: unknown } | { ok: false };
const served = new Map<string, Execute>();

function registerTool(name: unknown, execute: unknown): void {
  if (typeof name !== "string" || typeof execute !== "function") return;
  const fn = execute as Execute;
  served.set(name, fn);
  const drop = () => {
    if (served.get(name) === fn) served.delete(name);
  };
  ipcRenderer.invoke("lobby:tool-register", name).then((result: { ok: boolean }) => {
    if (result.ok !== true) drop();
  }, drop);
}

function unregisterTool(name: unknown): void {
  if (typeof name !== "string") return;
  served.delete(name);
  ipcRenderer.invoke("lobby:tool-unregister", name).catch(() => undefined);
}

// Runs one tool the main process asked for and answers with its value. Any failure, a value that cannot be sent
// included, is answered { ok: false } and nothing else: no error's name, message, stack or path leaves the page.
// It never rejects.
async function runTool(_event: IpcRendererEvent, requestId: unknown, name: unknown, input: unknown): Promise<void> {
  let outcome: ToolOutcome = { ok: false };
  try {
    const execute = typeof name === "string" ? served.get(name) : undefined;
    if (execute !== undefined) outcome = { ok: true, value: await execute(input) };
  } catch {
    outcome = { ok: false };
  }
  try {
    await ipcRenderer.invoke("lobby:tool-reply", requestId, outcome);
  } catch {
    if (outcome.ok) ipcRenderer.invoke("lobby:tool-reply", requestId, { ok: false }).catch(() => undefined);
  }
}

// A tool call resolves to the tool's value, or rejects with exactly the main process's reason.
async function toolCall(microapp: unknown, tool: unknown, input: unknown): Promise<unknown> {
  const result = await ipcRenderer.invoke("lobby:tool-call", microapp, tool, input) as { ok: true; text: string } | { ok: false; reason: string };
  if (!result.ok) throw new Error(result.reason);
  return JSON.parse(result.text) as unknown;
}

const onBoard = window.top === window && location.href.startsWith("lobby-app://board/");
// The page that runs a microapp's host.js is started with this argument (stage 4 Task 89). It only decides what the
// page is given here: the main process accepts a host-only call only from a host page's own frame.
const onHost = process.argv.includes("--lobby-surface=host");

// A widget on Home (a frame whose parent is the board) is a tile, not a document (the product owner, 2026-12-04): its
// text is not selected by a drag or a right-click, and nothing in it is dragged out. Its page's policy refuses inline
// styles, so this is done here, in the capture phase before the page's own handlers; a text field still selects.
const onHome = window.top !== window && location.ancestorOrigins?.[0] === "lobby-app://board";
if (onHome) {
  const editable = (target: EventTarget | null) =>
    target instanceof Element && target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") !== null;
  window.addEventListener("selectstart", (event) => { if (!editable(event.target)) event.preventDefault(); }, true);
  window.addEventListener("dragstart", (event) => event.preventDefault(), true);
  // macOS selects the word under a right-click before the menu shows; that selection is cleared.
  window.addEventListener("contextmenu", (event) => {
    if (!editable(event.target)) window.getSelection()?.removeAllRanges();
  }, true);
  const unselectable = () => document.documentElement?.style.setProperty("user-select", "none");
  if (document.documentElement) unselectable();
  else document.addEventListener("DOMContentLoaded", unselectable, { once: true });
  // A page open over Home leaves the board's document visible, so a widget gets no visibilitychange when Home comes
  // back in front. Lobby says so, and the widget gets one then, as it would for the window coming back into view.
  ipcRenderer.on("lobby:home-shown", () => {
    if (document.visibilityState === "visible") document.dispatchEvent(new Event("visibilitychange"));
  });
}

if (onBoard) {
  contextBridge.exposeInMainWorld("lobbyBoard", {
    run: (name: unknown, input?: unknown) => ipcRenderer.invoke("board:run", name, input),
    onBoard(cb: (layout: unknown) => void): () => void {
      const listener = (_event: IpcRendererEvent, layout: unknown) => cb(layout);
      ipcRenderer.on("board:changed", listener);
      return () => {
        ipcRenderer.removeListener("board:changed", listener);
      };
    },
    microapps: () => ipcRenderer.invoke("board:microapps"),
    openSettings(section?: "microapps" | "add-folder" | "add-git" | "add-artifact"): void {
      ipcRenderer.invoke("board:open-settings", section).catch(() => undefined);
    },
    community: () => ipcRenderer.invoke("board:community"),
    // Which of an agent, git and gh are on this computer, and Lobby's version (ADR 0098).
    communityHere: () => ipcRenderer.invoke("board:community-here"),
    // A request for an app no one has made, with Lobby's guide, to the clipboard: main writes it.
    copyRequest: (words: string) => ipcRenderer.invoke("board:community-request", words),
    // Making an app from the person's words (ADR 0104): what there is, each thing they can press, and the list as it changes.
    making: () => ipcRenderer.invoke("board:making"),
    makeApp: (words: string) => ipcRenderer.invoke("board:making-start", words),
    changeMaking: (id: string, words: string) => ipcRenderer.invoke("board:making-change", id, words),
    fixMaking: (id: string) => ipcRenderer.invoke("board:making-fix", id),
    retryMaking: (id: string) => ipcRenderer.invoke("board:making-retry", id),
    stopMaking: (id: string) => ipcRenderer.invoke("board:making-stop", id),
    deleteMaking: (id: string) => ipcRenderer.invoke("board:making-delete", id),
    tryMaking: (id: string) => ipcRenderer.invoke("board:making-try", id),
    addMaking(id: string): void {
      ipcRenderer.invoke("board:making-add", id).catch(() => undefined);
    },
    makingAgent(): void {
      ipcRenderer.invoke("board:making-agent").catch(() => undefined);
    },
    onMaking(cb: (list: unknown) => void): () => void {
      const listener = (_event: IpcRendererEvent, list: unknown) => cb(list);
      ipcRenderer.on("board:making-changed", listener);
      return () => {
        ipcRenderer.removeListener("board:making-changed", listener);
      };
    },
    // The Community tab from settings: on its list (null), on an app's page (its id), or where it was (undefined).
    onOpenCommunity(cb: (view: string | null | undefined) => void): () => void {
      const listener = (_event: unknown, view: unknown) => cb(typeof view === "string" || view === null ? view : undefined);
      ipcRenderer.on("board:open-community", listener);
      return () => {
        ipcRenderer.removeListener("board:open-community", listener);
      };
    },
    addFromCommunity(id: string): void {
      ipcRenderer.invoke("board:community-add", id).catch(() => undefined);
    },
    communityTab(place: number | null): void {
      ipcRenderer.invoke("board:community-tab", place).catch(() => undefined);
    },
    // The Docs tab (ADR 0061): its text, that text to the clipboard, where the tab is (null when closed), and settings
    // bringing it to the front (true) or closing it (false).
    docs: () => ipcRenderer.invoke("board:docs"),
    copyDocs: () => ipcRenderer.invoke("board:docs-copy"),
    docsTab(place: number | null): void {
      ipcRenderer.invoke("board:docs-tab", place).catch(() => undefined);
    },
    onOpenDocs(cb: (open: boolean) => void): () => void {
      const listener = (_event: unknown, open: unknown) => cb(open !== false);
      ipcRenderer.on("board:open-docs", listener);
      return () => {
        ipcRenderer.removeListener("board:open-docs", listener);
      };
    },
    // Home in settings' bar: Home comes to the front, as the board's own Home tab brings it.
    onGoHome(cb: () => void): () => void {
      const listener = () => cb();
      ipcRenderer.on("board:go-home", listener);
      return () => {
        ipcRenderer.removeListener("board:go-home", listener);
      };
    },
    prepareSettings(on: boolean): void {
      ipcRenderer.invoke("board:prepare-settings", on === true).catch(() => undefined);
    },
    homeMenu(): void {
      ipcRenderer.invoke("board:home-menu").catch(() => undefined);
    },
    editing(on: boolean): void {
      ipcRenderer.invoke("board:editing", on === true).catch(() => undefined);
    },
    onEditLayout(cb: () => void): () => void {
      const listener = () => cb();
      ipcRenderer.on("board:edit-layout", listener);
      return () => {
        ipcRenderer.removeListener("board:edit-layout", listener);
      };
    },
    onSurface(cb: (open: { tabs: { id: string; name: string }[]; front: string | null; outside: string[] }) => void): () => void {
      const listener = (_event: IpcRendererEvent, open: { tabs: { id: string; name: string }[]; front: string | null; outside: string[] }) => cb(open);
      ipcRenderer.on("board:surface", listener);
      return () => {
        ipcRenderer.removeListener("board:surface", listener);
      };
    },
    surfaceMenu(id: string): void {
      ipcRenderer.invoke("board:surface-menu", id).catch(() => undefined);
    },
    showHome(): void {
      ipcRenderer.invoke("board:show-home").catch(() => undefined);
    },
    openBehind(id: string): void {
      ipcRenderer.invoke("board:open-behind", id).catch(() => undefined);
    },
    splitHover: (id: string, x: number | null, y: number) => ipcRenderer.invoke("board:split-hover", id, x, y).catch(() => null),
    splitDrop(id: string): void {
      ipcRenderer.invoke("board:split-drop", id).catch(() => undefined);
    },
    separate(id: string): void {
      ipcRenderer.invoke("board:separate", id).catch(() => undefined);
    },
    splitRatio(ratio: number): void {
      ipcRenderer.invoke("board:split-ratio", ratio).catch(() => undefined);
    },
    moveTab(id: string, to: number): void {
      ipcRenderer.invoke("board:move-tab", id, to).catch(() => undefined);
    },
    chrome: () => ipcRenderer.invoke("board:chrome"),
    // The side panels' width: dragged here, or in settings, which this page then follows.
    setPanelWidth(width: number): void {
      ipcRenderer.invoke("board:panel-width", width).catch(() => undefined);
    },
    onPanelWidth(cb: (width: number) => void): () => void {
      const listener = (_event: unknown, width: unknown) => { if (typeof width === "number") cb(width); };
      ipcRenderer.on("board:panel-width-changed", listener);
      return () => {
        ipcRenderer.removeListener("board:panel-width-changed", listener);
      };
    },
    onFullScreen(cb: (full: boolean) => void): () => void {
      const listener = (_event: IpcRendererEvent, full: boolean) => cb(full === true);
      ipcRenderer.on("board:full-screen", listener);
      return () => {
        ipcRenderer.removeListener("board:full-screen", listener);
      };
    },
    // What has an update (ADR 0074), when it changes, and Settings on Updates ("lobby") or on a microapp's page.
    updates: () => ipcRenderer.invoke("board:updates"),
    onUpdates(cb: (notice: unknown) => void): () => void {
      const listener = (_event: IpcRendererEvent, notice: unknown) => cb(notice);
      ipcRenderer.on("board:updates-changed", listener);
      return () => {
        ipcRenderer.removeListener("board:updates-changed", listener);
      };
    },
    openUpdate(which: string): void {
      ipcRenderer.invoke("board:open-update", which).catch(() => undefined);
    },
    // An open microapp's shared session (stage 4 Task 93). copyInvitation resolves to nothing: the main process writes
    // the clipboard.
    session: (microapp: unknown) => ipcRenderer.invoke("board:session", microapp),
    copyInvitation: (microapp: unknown) => ipcRenderer.invoke("board:session-copy-invitation", microapp),
    removeFromSession: (microapp: unknown, participant: unknown) => ipcRenderer.invoke("board:session-remove", microapp, participant),
    leaveSession: (microapp: unknown) => ipcRenderer.invoke("board:session-leave", microapp),
  });
} else {
  // Defined in the page's own world before its scripts run. The function runs from its source text there, so it
  // uses only its arguments: only a tool's name and execute cross, never its description or input schema.
  contextBridge.executeInMainWorld({
    func: (register: (name: string, execute: (input: unknown) => unknown) => void, unregister: (name: string) => void) => {
      const modelContext = Object.freeze({
        registerTool(tool: { name: string; execute(input: unknown): unknown }): void {
          const name = typeof tool === "object" && tool !== null ? tool.name : undefined;
          const execute = typeof tool === "object" && tool !== null ? tool.execute : undefined;
          if (typeof name !== "string" || typeof execute !== "function") throw new TypeError("A tool needs a name and an execute function.");
          register(name, (input) => execute.call(tool, input));
        },
        unregisterTool(name: string): void {
          unregister(String(name));
        },
      });
      Object.defineProperty(document, "modelContext", { value: modelContext, enumerable: true });
    },
    args: [registerTool, unregisterTool],
  });
  ipcRenderer.on("lobby:tool-run", runTool);

  // A host page says once, at its load, whether host.js ran without an error: one it threw, or a host.js that did not
  // load. The listeners are in the page's own world, where its errors are seen, and are added before its scripts run.
  if (onHost) {
    contextBridge.executeInMainWorld({
      func: (report: (ok: boolean) => void) => {
        let failed = false;
        let sent = false;
        addEventListener("error", (e) => {
          if (e.isTrusted) failed = true;
        }, true);
        addEventListener("load", (e) => {
          if (!e.isTrusted || sent) return;
          sent = true;
          report(!failed);
        });
      },
      args: [(ok: boolean) => {
        ipcRenderer.invoke("lobby:host-started", ok === true).catch(() => undefined);
      }],
    });
  }

  const deskOnClick = (channel: string, ...args: unknown[]): Promise<Sent> => navigator.userActivation.isActive
    ? ipcRenderer.invoke(channel, ...args) as Promise<Sent>
    : Promise.resolve({ ok: false, reason: "Only right after the person clicks or presses a key." } as const);

  const library = {
    sessions: {
      read: () => ipcRenderer.invoke("lobby:sessions-read"),
      onChange(cb: (feed: SessionsFeed) => void): () => void {
        const listener = (_event: IpcRendererEvent, feed: SessionsFeed) => cb(feed);
        ipcRenderer.on("lobby:sessions-changed", listener);
        return () => {
          ipcRenderer.removeListener("lobby:sessions-changed", listener);
        };
      },
      copyResumeCommand: (key: unknown) => ipcRenderer.invoke("lobby:copy-resume", key),
      projects: () => ipcRenderer.invoke("lobby:sessions-projects"),
    },
    openSettings: () => ipcRenderer.invoke("lobby:open-settings"),
    // Speech turned into text on this Mac (ADR 0090). The model is fetched only right after a click or key press here.
    speech: {
      status: () => ipcRenderer.invoke("lobby:speech-status") as Promise<SpeechStatus>,
      prepare: () => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:speech-prepare") as Promise<Sent>
        : Promise.resolve({ ok: false, reason: "The model is fetched only right after the person clicks or presses a key." } as const),
      open: (opts?: unknown) => ipcRenderer.invoke("lobby:speech-open", opts) as Promise<{ ok: true; stream: number } | { ok: false; reason: string }>,
      send: (stream: unknown, samples: unknown) => {
        // Copied to plain bytes here, so main is given nothing but the samples.
        if (!(samples instanceof Float32Array) || samples.length === 0 || samples.length > 16_000) return;
        ipcRenderer.invoke("lobby:speech-audio", stream, samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength)).catch(() => undefined);
      },
      terms: (terms: unknown) => ipcRenderer.invoke("lobby:speech-terms", terms) as Promise<Sent>,
      close: (stream: unknown) => ipcRenderer.invoke("lobby:speech-close", stream).then(() => undefined),
      onLine: (cb: (line: SpeechLine) => void) => listen<{ line?: SpeechLine }>("lobby:speech-event", (m) => { if (m.line) cb(m.line); }),
      onClosed: (cb: (closed: { stream: number; reason: string }) => void) =>
        listen<{ closed?: { stream: number; reason: string } }>("lobby:speech-event", (m) => { if (m.closed) cb(m.closed); }),
      voiceStatus: () => ipcRenderer.invoke("lobby:speech-voice-status") as Promise<SpeechStatus>,
      prepareVoice: () => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:speech-voice-prepare") as Promise<Sent>
        : Promise.resolve({ ok: false, reason: "The voice is fetched only right after the person clicks or presses a key." } as const),
      say: (text: unknown, opts?: unknown) => ipcRenderer.invoke("lobby:speech-say", text, opts) as Promise<{ ok: true; say: number } | { ok: false; reason: string }>,
      hush: () => ipcRenderer.invoke("lobby:speech-hush").then(() => undefined),
      // Main sends 16-bit samples; the page is given the floats an AudioBuffer takes.
      onSound: (cb: (sound: SpeechSound) => void) =>
        listen<{ sound?: { say: number; rate: number; pcm: Uint8Array } }>("lobby:speech-event", (m) => {
          if (!m.sound) return;
          const bytes = m.sound.pcm;
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength - (bytes.byteLength % 2));
          const samples = new Float32Array(view.byteLength / 2);
          for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
          cb({ say: m.sound.say, samples, rate: m.sound.rate });
        }),
      onSaid: (cb: (said: { say: number; ok: boolean; reason?: string }) => void) =>
        listen<{ said?: { say: number; ok: boolean; reason?: string } }>("lobby:speech-event", (m) => { if (m.said) cb(m.said); }),
    },
    // One mouse and keyboard for several computers (ADR 0095). What opens a dialog, switches it on or forgets a computer
    // goes only right after a click or key press in this frame.
    desk: {
      status: () => ipcRenderer.invoke("lobby:desk-status") as Promise<DeskStatus>,
      onChange: (cb: (status: DeskStatus) => void) => listen<DeskStatus>("lobby:desk-changed", (status) => cb(status)),
      add: () => deskOnClick("lobby:desk-add"),
      join: () => deskOnClick("lobby:desk-join"),
      turn: (on: unknown) => on === true ? deskOnClick("lobby:desk-turn", true) : ipcRenderer.invoke("lobby:desk-turn", false) as Promise<Sent>,
      place: (id: unknown, at: unknown) => ipcRenderer.invoke("lobby:desk-place", id, at) as Promise<Sent>,
      change: (id: unknown, to: unknown) => ipcRenderer.invoke("lobby:desk-change", id, to) as Promise<Sent>,
      remove: (id: unknown) => deskOnClick("lobby:desk-remove", id),
      leave: () => deskOnClick("lobby:desk-leave"),
      setClipboard: (on: unknown) => ipcRenderer.invoke("lobby:desk-clipboard", on) as Promise<Sent>,
      openAccess: () => deskOnClick("lobby:desk-access"),
    },
    // A notification under the notifications switch, and the wakes of a microapp that runs on its own (ADR 0068).
    notify: (req: unknown) => ipcRenderer.invoke("lobby:notify", req) as Promise<Sent>,
    onWake: (cb: () => void) => listen<void>("lobby:wake", () => cb()),
    surface: () => ipcRenderer.invoke("lobby:surface") as Promise<"widget" | "page" | "background" | "host">,
    // Only right after the person clicked or pressed a key in this frame, so a widget cannot pull them away unasked.
    // The frame's activation is read here, in the preload, where the page cannot reach it.
    openPage: () => navigator.userActivation.isActive
      ? ipcRenderer.invoke("lobby:open-page") as Promise<boolean>
      : Promise.resolve(false),
    // The same: only right after a click or key press here, so a microapp cannot open Finder windows on its own.
    showFolder: (path: unknown) => navigator.userActivation.isActive
      ? ipcRenderer.invoke("lobby:show-folder", path) as Promise<boolean>
      : Promise.resolve(false),
    // The same: only right after a click or key press here, so a microapp cannot put the folder dialog up on its own.
    chooseFolder: () => navigator.userActivation.isActive
      ? ipcRenderer.invoke("lobby:choose-folder") as Promise<string | null>
      : Promise.resolve(null),
    // And a web page in the default browser, likewise only on the person's click; main opens only https addresses.
    openLink: (url: unknown) => navigator.userActivation.isActive
      ? ipcRenderer.invoke("lobby:open-link", url) as Promise<boolean>
      : Promise.resolve(false),
    // A preview window of a program on this Mac (ADR 0068), only right after a click or key press in this frame.
    preview: {
      open: (port: unknown, path?: unknown) => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:preview-open", port, path) as Promise<Sent>
        : Promise.resolve({ ok: false, reason: "A preview opens only right after the person clicks or presses a key." } as const),
    },
    // One request to a program on this Mac, sent by main to a port this microapp declares and the person switched on.
    local: {
      fetch: (port: unknown, path: unknown, init?: unknown) => ipcRenderer.invoke("lobby:local-fetch", port, path, init) as ReturnType<LobbyLibrary["local"]["fetch"]>,
    },
    // What the fingers on the trackpad did over a full page (ADR 0059): one word from main, passed on as it is.
    onTrackpad: (cb: (moment: TrackpadMoment) => void) => listen<TrackpadMoment>("lobby:trackpad", (moment) => cb(moment)),
    state: {
      get: (key: unknown) => stateCall<JsonValue | undefined>("lobby:state-get", key),
      set: (key: unknown, value: unknown) => isJson(value)
        ? stateCall<null>("lobby:state-set", key, value).then(() => undefined)
        : Promise.reject(new Error(NOT_JSON)),
      remove: (key: unknown) => stateCall<null>("lobby:state-remove", key).then(() => undefined),
      keys: () => stateCall<string[]>("lobby:state-keys"),
    },
    // Files in the folders the person picked for this microapp (ADR 0094). Each call resolves to main's value or rejects
    // with exactly its reason, as state does. pick only right after a click or key press here, so a microapp cannot
    // put the folder dialog up on its own.
    folders: {
      list: () => stateCall<FolderInfo[]>("lobby:folders-list"),
      pick: (index: unknown) => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:folders-pick", index) as Promise<Sent>
        : Promise.resolve({ ok: false, reason: "A folder is picked only right after the person clicks or presses a key." } as const),
      entries: (index: unknown, dir?: unknown) => stateCall<FolderEntry[]>("lobby:folders-entries", index, dir),
      read: (index: unknown, path: unknown, opts?: unknown) => stateCall<string>("lobby:folders-read", index, path, opts),
      write: (index: unknown, path: unknown, data: unknown, opts?: unknown) =>
        stateCall<null>("lobby:folders-write", index, path, data, opts).then(() => undefined),
      trash: (index: unknown, path: unknown) => stateCall<null>("lobby:folders-trash", index, path).then(() => undefined),
      move: (index: unknown, from: unknown, to: unknown) => stateCall<null>("lobby:folders-move", index, from, to).then(() => undefined),
    },
    agent: {
      run: agentRun,
      followUp: agentFollowUp,
      end: (taskId: unknown) => ipcRenderer.invoke("lobby:agent-end", taskId).then(() => undefined),
      cancel: (taskId: unknown) => ipcRenderer.invoke("lobby:agent-cancel", taskId).then(() => undefined),
    },
    commands: {
      run: (argv: unknown, opts?: unknown) => ipcRenderer.invoke("lobby:commands-run", argv, opts),
    },
    // Only right after a click or key press in this frame, so a microapp cannot put Lobby's dialog up on its own.
    permissions: {
      request: (names: unknown) => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:permissions-request", names) as Promise<boolean>
        : Promise.resolve(false),
    },
    // Reading needs no click; starting and stopping only right after a click or key press in this frame, read here
    // where the page cannot reach it, so a microapp never starts or stops a server on its own (ADR 0036).
    servers: {
      board: () => ipcRenderer.invoke("lobby:servers-board"),
      start: (folder: unknown, name: unknown, opts?: unknown) => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:servers-start", folder, name, opts)
        : Promise.resolve(false as const),
      stop: (pid: unknown) => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:servers-stop", pid) as Promise<boolean>
        : Promise.resolve(false),
      stopAll: () => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:servers-stop-all") as Promise<number | false>
        : Promise.resolve(false as const),
    },
    tools: {
      call: toolCall,
    },
    // Events between microapps (ADR 0068). main sends each frame only the events its microapp may hear; this only picks
    // the ones a callback asked for.
    events: {
      publish: (event: unknown, data: unknown) => isJson(data) ? ipcRenderer.invoke("lobby:events-publish", event, data) as Promise<Sent> : notJson(),
      on: (microapp: unknown, event: unknown, cb: (data: JsonValue) => void) => listen<{ from: string; event: string; data: JsonValue }>("lobby:event", (m) => {
        if (m.from === microapp && m.event === event) cb(m.data);
      }),
    },
    // In every frame; the main process refuses it from a host page.
    shared: {
      // With a project for host.js (ADR 0068), only right after a click or key press in this frame, as a task's project.
      open: (opts?: unknown) => opts !== null && typeof opts === "object" && (opts as { project?: unknown }).project !== undefined && !navigator.userActivation.isActive
        ? Promise.resolve({ ok: false, reason: "A session opens with a project only right after a click or key press." } as const)
        : ipcRenderer.invoke("lobby:shared-open", opts) as Promise<Sent>,
      current: () => ipcRenderer.invoke("lobby:shared-current") as Promise<SharedNow | undefined>,
      send: (data: unknown, opts?: unknown) => isJson(data) ? ipcRenderer.invoke("lobby:shared-send", data, opts) as Promise<Sent> : notJson(),
      onMessage: (cb: (data: JsonValue) => void) => listen<SharedEvent>("lobby:shared-event", (m) => {
        if (m.t === "message") cb(m.data);
      }),
      onChange: (cb: (now: SharedNow | undefined) => void) => listen<SharedEvent>("lobby:shared-event", (m) => {
        if (m.t === "change") cb(m.now);
      }),
      leave: () => ipcRenderer.invoke("lobby:shared-leave").then(() => undefined),
      // Only right after the person clicked or pressed a key in this frame, read here where the page cannot reach it:
      // a page cannot fill the clipboard on its own. The invitation itself never comes back to the page.
      copyInvitation: () => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:shared-copy-invitation") as Promise<Sent>
        : Promise.resolve({ ok: false, reason: "The invitation is copied only right after the person clicks or presses a key." } as const),
      // Lobby's join box, only right after the person clicked or pressed a key in this frame (ADR 0062): a page cannot
      // put a dialog up on its own. What the person pastes stays in Lobby; the page learns only whether they joined.
      join: () => navigator.userActivation.isActive
        ? ipcRenderer.invoke("lobby:shared-join") as Promise<Sent>
        : Promise.resolve({ ok: false, reason: "Lobby's join box opens only right after the person clicks or presses a key." } as const),
    },
  } satisfies LobbyLibrary;
  // A host page's own calls. The main process answers them only from a host page's own frame, for its own session.
  const host = {
    people: () => ipcRenderer.invoke("lobby:host-people") as Promise<Person[]>,
    project: () => ipcRenderer.invoke("lobby:host-project") as Promise<string | null>,
    onJoin: (cb: (person: Person) => void) => listen<HostEvent>("lobby:host-event", (m) => {
      if (m.t === "join") cb(m.person);
    }),
    onLeave: (cb: (participant: number) => void) => listen<HostEvent>("lobby:host-event", (m) => {
      if (m.t === "leave") cb(m.participant);
    }),
    onMessage: (cb: (from: number, data: JsonValue) => void) => listen<HostEvent>("lobby:host-event", (m) => {
      if (m.t === "message") cb(m.from, m.data);
    }),
    send: (to: unknown, data: unknown, opts?: unknown) => isJson(data) ? ipcRenderer.invoke("lobby:host-send", to, data, opts) as Promise<Sent> : notJson(),
    remove: (participant: unknown) => ipcRenderer.invoke("lobby:host-remove", participant).then(() => undefined),
    end: () => ipcRenderer.invoke("lobby:host-end").then(() => undefined),
  } satisfies NonNullable<LobbyLibrary["host"]>;
  contextBridge.exposeInMainWorld("lobby", onHost ? { ...library, host } : library);
}
