// Components (ADR 0091): what microapps need downloaded to this Mac, which Lobby knows by name. Each is fetched only
// when the person says Download in Lobby's own sheet, from an address written here, and each file is kept only when
// its size and SHA-256 are the ones written here. A microapp can name none of its own.
//
// Two today, sharing Moonshine Voice's library, which comes from Moonshine's own package on PyPI: Speech to text (the
// library and Moonshine's English model) and Agent voice (the library and Gradium's Phonon). The library is fetched
// with the first of them and deleted with the last, and Lobby's own 74 KB lobby-speech is copied beside it, since the
// program looks for the library in its own folder. Lobby hosts nothing.
import { SPEECH_MODEL, type SpeechModelFile, type SpeechResult } from "../host/speech";
import { VOICE_MODEL } from "../host/speak";

export type ComponentId = "speech" | "voice";
const IDS: readonly ComponentId[] = ["speech", "voice"];

// Moonshine Voice 0.1.6 as published on PyPI for Apple silicon and macOS 15: the two libraries Lobby keeps of it.
const MOONSHINE = {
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
const PROGRAM = "lobby-speech";
const WHEEL = "moonshine_voice.whl";

interface Model { folder: string; base: string; files: readonly SpeechModelFile[] }
// What each component is called, what it costs to run, and who made it, in the person's words for Lobby's sheet.
const ABOUT: Record<ComponentId, { name: string; memory: string; by: string; note?: string; model: Model; modelName: string }> = {
  speech: { name: "Speech to text", memory: "830 MB", by: "From Moonshine.", note: "Audio never leaves this Mac.", model: SPEECH_MODEL, modelName: "Moonshine Medium" },
  voice: { name: "Agent voice", memory: "490 MB", by: "Phonon, by Gradium.", model: VOICE_MODEL, modelName: "Phonon" },
};
const modelBytes = (m: Model) => m.files.reduce((n, f) => n + f.bytes, 0);

export interface ComponentView {
  id: ComponentId;
  name: string;
  parts: { name: string; bytes: number; shared: boolean }[];
  // unavailable: this Mac or this build cannot run it. partial: a download that did not finish, or a file deleted by
  // hand, left some of it here; a microapp that asks is still told it is missing.
  state: "unavailable" | "missing" | "partial" | "downloading" | "ready";
  here: number;                                             // bytes of its own on this Mac, without the shared library
  progress?: { bytes: number; of: number };
}
export interface ComponentsView { folder: string; bytes: number; list: ComponentView[] }

export interface Components {
  dir(id: ComponentId): string;
  program(): string | undefined;                            // the copy beside the library; undefined where none can run
  ready(id: ComponentId): boolean;
  progress(id: ComponentId): { bytes: number; of: number } | undefined;
  // For a microapp, right after its click: Lobby's sheet first, then the download.
  get(id: ComponentId, asker: string): Promise<SpeechResult>;
  remove(id: ComponentId): Promise<SpeechResult>;
  view(): ComponentsView;
  onChange(cb: () => void): () => void;
  start(): Promise<void>;                                   // copies a newer Lobby's program over the one there
}

const NOT_HERE = "This Mac cannot run it: it needs Apple silicon and macOS 15 or later.";
const SAID_NO = "Not downloaded.";
const FAILED = "It could not be downloaded. Try again.";
const DOWNLOADING = "It is downloading.";
const DELETING = "It is being deleted.";

export function createComponents(deps: {
  root: string;                                             // the components folder in Lobby's data folder
  runs: boolean;                                            // Apple silicon, macOS 15 or later, and a build with the program
  program: string | undefined;                              // Lobby's own lobby-speech
  has(path: string): boolean;
  download(url: string, dest: string, expect: { bytes: number; sha256: string }, onBytes: (n: number) => void): Promise<void>;
  // Takes the named entries out of a zip archive into dir, without their folders.
  unpack(archive: string, entries: string[], dir: string): Promise<void>;
  sha256(path: string): Promise<string>;
  sizeOf(path: string): number;
  copyProgram(from: string, to: string): Promise<void>;     // only when it differs, and executable
  mark(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  // Lobby's sheet: Download (true) or Not now.
  ask(asker: string, about: { name: string; download: number; memory: string; by: string; note?: string }): Promise<boolean>;
  unload(id: ComponentId, reason: string): void;            // stop whatever runs on it, now that it is gone
  join(...parts: string[]): string;
}): Components {
  const lib = deps.join(deps.root, MOONSHINE.folder);
  const libMark = deps.join(lib, "checked");
  const dirOf = (id: ComponentId) => deps.join(deps.root, ABOUT[id].model.folder);
  const markOf = (id: ComponentId) => deps.join(dirOf(id), "checked");
  const fileOf = (id: ComponentId, name: string) => deps.join(dirOf(id), ...name.split("/"));
  // A download in progress: whether it waits on the library's own fetch, and how far its model is.
  const jobs = new Map<ComponentId, { library: boolean; model: number; of: number; done: Promise<SpeechResult> }>();
  const asking = new Map<ComponentId, Promise<SpeechResult>>();
  const removing = new Set<ComponentId>();
  const listeners = new Set<() => void>();
  let library: { bytes: number; done: Promise<void> } | undefined;
  let dropping: Promise<void> | undefined;                  // the library being deleted
  let tick: ReturnType<typeof setTimeout> | undefined;

  const changed = (): void => { for (const cb of listeners) cb(); };
  // Progress is told at most every half second.
  const soon = (): void => {
    if (tick !== undefined) return;
    tick = setTimeout(() => { tick = undefined; changed(); }, 500);
  };

  // Here only while every file still is: one deleted by hand in Finder makes it missing, and its download then
  // fetches only what is gone.
  const libraryChecked = () => deps.has(libMark) && MOONSHINE.files.every((f) => deps.has(deps.join(lib, f.name)));
  const hasLibrary = () => libraryChecked() && deps.has(deps.join(lib, PROGRAM));
  const modelHere = (id: ComponentId) => deps.has(markOf(id)) && ABOUT[id].model.files.every((f) => deps.has(fileOf(id, f.name)));
  // A file is moved into place only once it is checked, so one that is here is whole.
  const bytesHere = (id: ComponentId) => ABOUT[id].model.files.reduce((n, f) => n + (deps.has(fileOf(id, f.name)) ? f.bytes : 0), 0);
  const ready = (id: ComponentId) => deps.runs && !removing.has(id) && hasLibrary() && modelHere(id);

  async function fetchLibrary(onBytes: (n: number) => void): Promise<void> {
    if (!libraryChecked()) {
      const wheel = deps.join(lib, WHEEL);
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
      const dest = fileOf(id, file.name);
      if (!deps.has(dest)) {
        const at = before;
        await deps.download(m.base + file.name, dest, { bytes: file.bytes, sha256: file.sha256 }, (n) => onBytes(at + Math.min(n, file.bytes)));
      }
      before += file.bytes;
      onBytes(before);
    }
    await deps.mark(markOf(id));
  }

  // What a download fetches: the library's package only when its files are not here yet.
  const needsLibrary = () => dropping !== undefined || !libraryChecked();
  const downloadBytes = (id: ComponentId) => modelBytes(ABOUT[id].model) + (needsLibrary() ? MOONSHINE.bytes : 0);

  // Deletes the library. A download that starts meanwhile waits for it, then fetches the library again.
  function dropLibrary(): Promise<void> {
    const gone = deps.remove(lib).finally(() => { if (dropping === gone) dropping = undefined; });
    dropping = gone;
    return gone;
  }
  // The library with no model of either component beside it: nothing in Settings would say it is here.
  const orphaned = () => jobs.size === 0 && dropping === undefined && deps.has(libMark) && IDS.every((id) => bytesHere(id) === 0);

  function download(id: ComponentId): Promise<SpeechResult> {
    const running = jobs.get(id);
    if (running) return running.done;
    const job = { library: needsLibrary(), model: 0, of: downloadBytes(id), done: Promise.resolve<SpeechResult>({ ok: true }) };
    job.done = (async (): Promise<SpeechResult> => {
      try {
        await dropping?.catch(() => undefined);
        // Two components may start at once: the library is fetched once, and both show how far it is.
        if (!hasLibrary()) {
          if (!library) {
            const l = { bytes: 0, done: Promise.resolve() };
            l.done = fetchLibrary((n) => { l.bytes = n; soon(); }).finally(() => { if (library === l) library = undefined; });
            library = l;
          }
          await library.done;
        }
        await fetchModel(id, (n) => { job.model = n; soon(); });
        return { ok: true };
      } catch {
        return { ok: false, reason: FAILED };
      } finally {
        jobs.delete(id);
        if (orphaned()) await dropLibrary().catch(() => undefined);
        changed();
      }
    })();
    jobs.set(id, job);
    changed();
    return job.done;
  }

  const progress = (id: ComponentId) => {
    const j = jobs.get(id);
    if (!j) return undefined;
    return { bytes: (j.library ? (library?.bytes ?? MOONSHINE.bytes) : 0) + j.model, of: j.of };
  };

  return {
    dir: dirOf,
    program: () => (deps.runs ? deps.join(lib, PROGRAM) : undefined),
    ready,
    progress,

    get(id, asker) {
      if (!deps.runs) return Promise.resolve({ ok: false, reason: NOT_HERE });
      if (removing.has(id)) return Promise.resolve({ ok: false, reason: DELETING });
      if (ready(id)) return Promise.resolve({ ok: true });
      const running = jobs.get(id);
      if (running) return running.done;
      // Several asks from one click show one sheet, and each gets its answer.
      const open = asking.get(id);
      if (open) return open;
      const about = ABOUT[id];
      const answer = deps.ask(asker, { name: about.name, download: downloadBytes(id), memory: about.memory, by: about.by, ...(about.note ? { note: about.note } : {}) })
        .then((yes) => (yes ? download(id) : { ok: false as const, reason: SAID_NO }))
        .finally(() => { asking.delete(id); });
      asking.set(id, answer);
      return answer;
    },

    async remove(id) {
      if (jobs.has(id)) return { ok: false, reason: DOWNLOADING };
      if (removing.has(id)) return { ok: false, reason: DELETING };
      removing.add(id);
      try {
        // The mark goes first, so nothing starts on a folder being deleted; then whatever runs on it stops.
        await deps.remove(markOf(id));
        deps.unload(id, `${ABOUT[id].name} was deleted.`);
        await deps.remove(dirOf(id));
        // The library goes with the last component that needs it.
        const other = IDS.find((x) => x !== id)!;
        if (!modelHere(other) && !jobs.has(other)) await dropLibrary();
      } finally {
        removing.delete(id);
        changed();
      }
      return { ok: true };
    },

    view() {
      const list = IDS.map((id): ComponentView => {
        const about = ABOUT[id];
        const p = progress(id);
        return {
          id, name: about.name,
          parts: [
            { name: "Moonshine library", bytes: LIBRARY_BYTES, shared: true },
            { name: about.modelName, bytes: modelBytes(about.model), shared: false },
          ],
          state: !deps.runs ? "unavailable" : p ? "downloading" : ready(id) ? "ready" : bytesHere(id) > 0 && !removing.has(id) ? "partial" : "missing",
          here: bytesHere(id),
          ...(p ? { progress: p } : {}),
        };
      });
      const bytes = (deps.has(libMark) ? LIBRARY_BYTES : 0) + IDS.reduce((n, id) => n + bytesHere(id), 0);
      return { folder: deps.root, bytes, list };
    },

    onChange(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },

    async start() {
      // What a download cut short by Lobby quitting left half-written.
      const halves = [deps.join(lib, `${WHEEL}.part`), deps.join(lib, WHEEL), ...IDS.flatMap((id) => ABOUT[id].model.files.map((f) => `${fileOf(id, f.name)}.part`))];
      for (const half of halves) if (jobs.size === 0 && deps.has(half)) await deps.remove(half).catch(() => undefined);
      if (orphaned()) await dropLibrary().catch(() => undefined);
      // A newer Lobby brings a newer program: it is copied over the one beside the library.
      if (deps.runs && libraryChecked() && deps.program !== undefined) await deps.copyProgram(deps.program, deps.join(lib, PROGRAM)).catch(() => undefined);
      changed();
    },
  };
}
