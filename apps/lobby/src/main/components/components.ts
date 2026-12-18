// Components (ADR 0070): what microapps need downloaded to this Mac, which Lobby knows by name. Each is fetched only
// when the person agrees, in Lobby's own sheet or with Download in Settings › Components, from an address written here,
// and each file is kept only when its size and SHA-256 are the ones written here. A microapp can name none of its own.
//
// Two today, sharing Moonshine Voice's library, which comes from Moonshine's own package on PyPI: Speech to text (the
// library and Moonshine's English model) and Agent voice (the library and Gradium's Phonon). The library is fetched
// with the first of them and deleted with the last, and Lobby's own 74 KB lobby-speech is copied beside it, since the
// program looks for the library in its own folder. Lobby hosts nothing.
import { SPEECH_MODEL, type SpeechModelFile, type SpeechResult } from "../host/speech";
import { VOICE_MODEL } from "../host/speak";

export type ComponentId = "speech" | "voice";
export const COMPONENT_IDS: readonly ComponentId[] = ["speech", "voice"];

// Moonshine Voice 0.1.6 as published on PyPI for Apple silicon and macOS 15: the two libraries Lobby keeps of it.
export const MOONSHINE = {
  folder: "moonshine-0.1.6",
  url: "https://files.pythonhosted.org/packages/25/ad/91ef5908f592faff47dd4e03073b3eb073ce88f984f6bc86031e02057a69/moonshine_voice-0.1.6-py3-none-macosx_15_0_arm64.whl",
  bytes: 18_670_056,
  sha256: "71f0fa9d0b01fa317f86a85e846e9faa247be985f92b50970817dd999e400ff4",
  files: [
    { name: "libmoonshine.dylib", entry: "moonshine_voice/libmoonshine.dylib", bytes: 10_355_408, sha256: "cbfcfb593cd265a59a070f15f8062e643e74e5524700683c45b76c61d4d2103b" },
    { name: "libonnxruntime.1.23.2.dylib", entry: "moonshine_voice/libonnxruntime.1.23.2.dylib", bytes: 27_623_992, sha256: "480790a978a48ad3e06ce86b6025e037bd70221637f5c104a8dde19617364cf4" },
  ],
} as const;
const LIBRARY_BYTES = MOONSHINE.files.reduce((n, f) => n + f.bytes, 0);
export const PROGRAM = "lobby-speech";

interface Model { folder: string; base: string; files: readonly SpeechModelFile[] }
// What each component is, in the person's words, and what it costs.
const ABOUT: Record<ComponentId, { name: string; detail: string; memory: string; note?: string; model: Model; modelName: string; from: string }> = {
  speech: {
    name: "Speech to text",
    detail: "Turns voices into text on this Mac, for transcripts and questions asked aloud. No audio leaves it.",
    memory: "830 MB",
    note: "Audio never leaves this Mac.",
    model: SPEECH_MODEL, modelName: "Moonshine Medium", from: "download.moonshine.ai",
  },
  voice: {
    name: "Agent voice",
    detail: "Lets an agent's answers be said aloud, made on this Mac.",
    memory: "490 MB",
    model: VOICE_MODEL, modelName: "Phonon", from: "download.moonshine.ai",
  },
};
const modelBytes = (m: Model) => m.files.reduce((n, f) => n + f.bytes, 0);

export interface ComponentPart { name: string; from: string; bytes: number; shared: boolean }
export interface ComponentView {
  id: ComponentId;
  name: string;
  detail: string;                                           // for Lobby's sheet
  memory: string;
  parts: ComponentPart[];
  // unavailable: this Mac or this build cannot run it.
  state: "unavailable" | "missing" | "downloading" | "ready";
  progress?: { bytes: number; of: number };
  usedBy: string[];
  problem?: string;
}
export interface ComponentsView { folder: string; bytes: number; list: ComponentView[] }

export interface Components {
  dir(id: ComponentId): string;
  program(): string | undefined;                            // the copy beside the library; undefined where none can run
  ready(id: ComponentId): boolean;
  progress(id: ComponentId): { bytes: number; of: number } | undefined;
  // From a microapp, right after its click: Lobby's sheet first. From Settings, the click on Download was the yes.
  get(id: ComponentId, asker?: string): Promise<SpeechResult>;
  remove(id: ComponentId): Promise<SpeechResult>;
  view(): ComponentsView;
  onChange(cb: () => void): () => void;
  start(): Promise<void>;                                   // moves files kept before components, and copies the program
}

const NOT_HERE = "This Mac cannot run it: it needs Apple silicon and macOS 15 or later.";
const SAID_NO = "Not downloaded.";
const FAILED = "It could not be downloaded. Try again in Settings › Components.";
const BUSY = "It is downloading.";

export function createComponents(deps: {
  root: string;                                             // the components folder in Lobby's data folder
  runs: boolean;                                            // Apple silicon, macOS 15 or later, and a build with the program
  program: string | undefined;                              // Lobby's own lobby-speech
  usedBy(): string[];                                       // the names of the microapps with the speech switch on
  has(path: string): boolean;
  download(url: string, dest: string, expect: { bytes: number; sha256: string }, onBytes: (n: number) => void): Promise<void>;
  // Takes the named entries out of a zip archive into dir, without their folders.
  unpack(archive: string, entries: string[], dir: string): Promise<void>;
  sha256(path: string): Promise<string>;
  sizeOf(path: string): number;
  copyProgram(from: string, to: string): Promise<void>;     // only when it differs, and executable
  mark(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
  // Lobby's sheet: Download (true) or Not now.
  ask(asker: string, about: { name: string; download: number; memory: string; note?: string }): Promise<boolean>;
  unload(id: ComponentId, reason: string): void;            // stop whatever runs on it, now that it is gone
  legacy: string;                                           // where ADR 0069 kept the model and the voice
  join(...parts: string[]): string;
}): Components {
  const lib = deps.join(deps.root, MOONSHINE.folder);
  const libMark = deps.join(lib, "checked");
  const dirOf = (id: ComponentId) => deps.join(deps.root, ABOUT[id].model.folder);
  const markOf = (id: ComponentId) => deps.join(dirOf(id), "checked");
  const jobs = new Map<ComponentId, { bytes: number; of: number; done: Promise<SpeechResult> }>();
  const problems = new Map<ComponentId, string>();
  const listeners = new Set<() => void>();
  let libraryJob: Promise<void> | undefined;
  let tick: ReturnType<typeof setTimeout> | undefined;

  const changed = (): void => { for (const cb of listeners) cb(); };
  // Progress is told at most every half second.
  const soon = (): void => {
    if (tick !== undefined) return;
    tick = setTimeout(() => { tick = undefined; changed(); }, 500);
  };

  const hasLibrary = () => deps.has(libMark) && deps.has(deps.join(lib, PROGRAM));
  const ready = (id: ComponentId) => deps.runs && hasLibrary() && deps.has(markOf(id));

  async function fetchLibrary(onBytes: (n: number) => void): Promise<void> {
    if (hasLibrary()) return;
    if (!deps.has(libMark)) {
      const wheel = deps.join(lib, "moonshine_voice.whl");
      await deps.download(MOONSHINE.url, wheel, { bytes: MOONSHINE.bytes, sha256: MOONSHINE.sha256 }, onBytes);
      try {
        await deps.unpack(wheel, MOONSHINE.files.map((f) => f.entry), lib);
        for (const f of MOONSHINE.files) {
          const path = deps.join(lib, f.name);
          if (deps.sizeOf(path) !== f.bytes || (await deps.sha256(path)) !== f.sha256) throw new Error("not the library expected");
        }
      } catch (e) {
        await deps.remove(lib);
        throw e;
      } finally {
        await deps.remove(wheel).catch(() => undefined);
      }
      await deps.mark(libMark);
    }
    await deps.copyProgram(deps.program!, deps.join(lib, PROGRAM));
  }

  async function fetchModel(id: ComponentId, onBytes: (n: number) => void): Promise<void> {
    const m = ABOUT[id].model;
    let before = 0;
    for (const file of m.files) {
      const dest = deps.join(dirOf(id), ...file.name.split("/"));
      if (!deps.has(dest)) {
        const at = before;
        await deps.download(m.base + file.name, dest, { bytes: file.bytes, sha256: file.sha256 }, (n) => onBytes(at + Math.min(n, file.bytes)));
      }
      before += file.bytes;
      onBytes(before);
    }
    await deps.mark(markOf(id));
  }

  function download(id: ComponentId): Promise<SpeechResult> {
    const running = jobs.get(id);
    if (running) return running.done;
    const needLibrary = !hasLibrary();
    const libraryBytes = deps.has(libMark) ? 0 : MOONSHINE.bytes;
    const job = { bytes: 0, of: (needLibrary ? libraryBytes : 0) + modelBytes(ABOUT[id].model), done: Promise.resolve<SpeechResult>({ ok: true }) };
    problems.delete(id);
    job.done = (async (): Promise<SpeechResult> => {
      try {
        // Two components may start at once: the library is fetched once.
        if (needLibrary) {
          libraryJob ??= fetchLibrary((n) => { job.bytes = n; soon(); }).finally(() => { libraryJob = undefined; });
          await libraryJob;
        }
        const after = needLibrary ? libraryBytes : 0;
        await fetchModel(id, (n) => { job.bytes = after + n; soon(); });
        return { ok: true };
      } catch {
        problems.set(id, FAILED);
        return { ok: false, reason: FAILED };
      } finally {
        jobs.delete(id);
        changed();
      }
    })();
    jobs.set(id, job);
    changed();
    return job.done;
  }

  const cost = (id: ComponentId) => {
    const needs = hasLibrary() ? 0 : 1;
    const model = modelBytes(ABOUT[id].model);
    return { download: model + needs * MOONSHINE.bytes, disk: model + needs * LIBRARY_BYTES };
  };

  return {
    dir: dirOf,
    program: () => (deps.runs ? deps.join(lib, PROGRAM) : undefined),
    ready,
    progress: (id) => { const j = jobs.get(id); return j ? { bytes: j.bytes, of: j.of } : undefined; },

    async get(id, asker) {
      if (!deps.runs) return { ok: false, reason: NOT_HERE };
      if (ready(id)) return { ok: true };
      const running = jobs.get(id);
      if (running) return running.done;
      if (asker !== undefined) {
        const about = ABOUT[id];
        const yes = await deps.ask(asker, { name: about.name, download: cost(id).download, memory: about.memory, ...(about.note ? { note: about.note } : {}) });
        if (!yes) return { ok: false, reason: SAID_NO };
      }
      return download(id);
    },

    async remove(id) {
      if (jobs.has(id)) return { ok: false, reason: BUSY };
      deps.unload(id, `${ABOUT[id].name} was deleted.`);
      await deps.remove(dirOf(id));
      problems.delete(id);
      // The library goes with the last component that needs it.
      const other = COMPONENT_IDS.find((x) => x !== id)!;
      if (!deps.has(markOf(other)) && !jobs.has(other)) await deps.remove(lib);
      changed();
      return { ok: true };
    },

    view() {
      const users = deps.usedBy();
      const list = COMPONENT_IDS.map((id): ComponentView => {
        const about = ABOUT[id];
        const job = jobs.get(id);
        const state = !deps.runs ? "unavailable" : job ? "downloading" : ready(id) ? "ready" : "missing";
        const problem = problems.get(id);
        return {
          id, name: about.name, detail: about.detail, memory: about.memory,
          parts: [
            { name: "Moonshine library", from: "files.pythonhosted.org", bytes: LIBRARY_BYTES, shared: true },
            { name: about.modelName, from: about.from, bytes: modelBytes(about.model), shared: false },
          ],
          state,
          ...(job ? { progress: { bytes: job.bytes, of: job.of } } : {}),
          usedBy: users,
          ...(problem ? { problem } : {}),
        };
      });
      const bytes = (deps.has(libMark) ? LIBRARY_BYTES : 0) + COMPONENT_IDS.reduce((n, id) => n + (deps.has(markOf(id)) ? modelBytes(ABOUT[id].model) : 0), 0);
      return { folder: deps.root, bytes, list };
    },

    onChange(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },

    async start() {
      // ADR 0069 kept the model and the voice in speech/: they move here rather than being fetched again.
      for (const id of COMPONENT_IDS) {
        const old = deps.join(deps.legacy, ABOUT[id].model.folder);
        if (deps.has(deps.join(old, "checked")) && !deps.has(markOf(id))) await deps.move(old, dirOf(id)).catch(() => undefined);
      }
      // A newer Lobby brings a newer program: it is copied over the one beside the library.
      if (deps.runs && deps.has(libMark) && deps.program !== undefined) await deps.copyProgram(deps.program, deps.join(lib, PROGRAM)).catch(() => undefined);
      changed();
    },
  };
}
