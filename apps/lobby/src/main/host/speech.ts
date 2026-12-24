// Speech turned into text on this Mac, for microapps (ADR 0090).
//
// A microapp gives Lobby audio it already has (its own microphone, or a call's incoming voices) and gets the words
// back. The work is done by native/speech's program, lobby-speech, which runs Moonshine Voice's medium streaming model;
// main starts one of it when the first stream opens and stops it a minute after the last one closed. The program opens
// no socket and no microphone: its only input is what main writes to its pipe. This file gives no microapp a
// microphone; that is the microphone switch's, in the page.
//
// Everything is under the speech switch, read at each call. Neither the program's library nor the model is shipped:
// they are the Speech to text component (ADR 0091), fetched by components.ts once the person says yes in Lobby's own
// sheet, each file checked against the size and SHA-256 written in SPEECH_MODEL below. A microapp may hold at most
// SPEECH_STREAMS_MAX streams, give a stream audio no faster than it is spoken, and name at most SPEECH_TERMS_MAX
// spellings to favour.

export const SPEECH_RATE = 16_000;
export const SPEECH_STREAMS_MAX = 8;
export const SPEECH_STREAMS_TOTAL = 12;
export const SPEECH_CHUNK_MAX = SPEECH_RATE;              // samples in one call: a second
export const SPEECH_TERMS_MAX = 100;
export const SPEECH_TERM_MAX = 40;
export const SPEECH_IDLE_MS = 60_000;
export const SPEECH_QUIET_MS = 10_000;
export const SPEECH_START_MS = 20_000;
const AHEAD = 2 * SPEECH_RATE;                            // how far ahead of the clock a stream's audio may run

export interface SpeechModelFile { name: string; bytes: number; sha256: string }
// Moonshine Voice's English medium streaming model, as published on 2026-11-02 (MIT).
export const SPEECH_MODEL: { arch: number; folder: string; base: string; files: readonly SpeechModelFile[] } = {
  arch: 5,
  folder: "medium-streaming-en-26-11-02",
  base: "https://download.moonshine.ai/model/medium-streaming-en/quantized_26_11_02/",
  files: [
    { name: "adapter.ort", bytes: 3_651_256, sha256: "cbc25da09b781d3c7e4519fe7e7869d47caa6659e73b7d6f3dcc00613a5947af" },
    { name: "cross_kv.ort", bytes: 11_643_720, sha256: "5a93856515ee2ba577ab968f1238a55b84e6d4cc55b005f7d82d618d7b2db0fc" },
    { name: "decoder_kv.ort", bytes: 147_137_432, sha256: "83916c35fe11999ab1034cbc840602268b4f054282d4d7e0376ff2e55dcd4810" },
    { name: "encoder.ort", bytes: 94_705_336, sha256: "29ceb7c83876b44a2c47200f5f864c602e4a91d80fd8a09b17246b5b64f2341d" },
    { name: "frontend.model.ort", bytes: 28_768, sha256: "70d3b8de94e3b8e3b81b0fbb019e32a67d3eb40a174292e0db2e3536bdd833ba" },
    { name: "frontend.weights.ort", bytes: 11_889_512, sha256: "627934b415c8db6f275a14e59ff419436b27279e00bbc8ea30a274973dfc6dec" },
    { name: "streaming_config.json", bytes: 513, sha256: "28e83b7a28e91472692a035e0dae3116422ae43aeb2bef5ed822c44ce89b88af" },
    { name: "tokenizer.bin", bytes: 249_974, sha256: "6884b35fd6377d4c4d32336a0bc152f36b64d1e45b6503683cdc238250a8472d" },
  ],
};
export const SPEECH_MODEL_BYTES = SPEECH_MODEL.files.reduce((n, f) => n + f.bytes, 0);

// off: the switch is off. unavailable: this build of Lobby, or this Mac, has no speech program. missing: the model is
// not on this Mac yet. downloading: it is being fetched, bytes of `of` so far. ready: a stream can open.
export type SpeechStatus = { state: "off" | "unavailable" | "missing" | "ready" } | { state: "downloading"; bytes: number; of: number };
export type SpeechResult = { ok: true } | { ok: false; reason: string };
// One line of one stream: the words so far while final is false, then once more, for good, with final true. A final
// line with no text means the sound held no words after all. startMs and durationMs are in the stream's own audio,
// counted from its first sample.
export interface SpeechLine { stream: number; line: number; text: string; final: boolean; startMs: number; durationMs: number }
export type SpeechEvent = { kind: "line"; line: SpeechLine } | { kind: "closed"; stream: number; reason: string };

// The running program, as this file needs it: bytes in, lines of text out.
export interface SpeechProcess {
  write(data: Buffer): void;
  onLine(cb: (line: string) => void): void;
  onExit(cb: () => void): void;
  kill(): void;
}

export interface Speech {
  status(id: string): SpeechStatus;
  prepare(id: string): Promise<SpeechResult>;
  // deliver returns false once the frame that opened the stream is gone, which closes the stream.
  open(id: string, opts: unknown, deliver: (event: SpeechEvent) => boolean): Promise<{ ok: true; stream: number } | { ok: false; reason: string }>;
  audio(id: string, stream: unknown, samples: unknown): void;
  terms(id: string, terms: unknown): SpeechResult;
  close(id: string, stream: unknown): void;
  closeAll(id: string, reason?: string): void;
  // Its component was deleted: every stream closes, saying so, and the program stops.
  unload(reason?: string): void;
  stop(): void;
}

const OFF = "Speech to text is switched off for this microapp.";
const UNAVAILABLE = "This Lobby cannot turn speech into text on this Mac.";
const MISSING = "The speech model is not on this Mac yet.";
const BAD_OPTIONS = "The options are not valid.";
const BAD_TERMS = `Terms are at most ${SPEECH_TERMS_MAX} pieces of text of 1 to ${SPEECH_TERM_MAX} characters, with no comma.`;
const TOO_MANY = "Too many streams are open.";
const NOT_STARTED = "The speech program did not start.";
const STOPPED = "The speech program stopped.";
const LOST = "The speech program could not go on with the stream.";
const QUIET = "The stream was given no audio.";
const SWITCHED_OFF = "Speech to text was switched off.";
const GONE = "The page that opened the stream is gone.";
const DELETED = "Speech to text was deleted.";

// A list of names and terms as the program takes it, or undefined when it is not one.
function termsOf(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > SPEECH_TERMS_MAX) return undefined;
  const out: string[] = [];
  for (const term of value) {
    if (typeof term !== "string") return undefined;
    const t = term.replace(/\s+/g, " ").trim();
    if (t === "" || t.length > SPEECH_TERM_MAX || t.includes(",")) return undefined;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

// The samples of one call as 32-bit floats, however the page's value arrived; undefined for anything else.
function samplesOf(value: unknown): Float32Array | undefined {
  let floats: Float32Array;
  if (value instanceof Float32Array) floats = value;
  else if (value instanceof ArrayBuffer) {
    if (value.byteLength % 4 !== 0) return undefined;
    floats = new Float32Array(value);
  } else if (ArrayBuffer.isView(value)) {
    if (value.byteLength % 4 !== 0) return undefined;
    // Copied, since a view over bytes may start where a float cannot.
    floats = new Float32Array(new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice().buffer);
  } else return undefined;
  return floats.length === 0 || floats.length > SPEECH_CHUNK_MAX ? undefined : floats;
}

const frame = (kind: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(5);
  head.write(kind, 0, "latin1");
  head.writeUInt32LE(body.length, 1);
  return Buffer.concat([head, body]);
};
const number = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};

interface Open { id: string; deliver(event: SpeechEvent): boolean; openedAt: number; lastAudioAt: number; samples: number }

export function createSpeech(deps: {
  allowed(id: string): boolean;                             // the speech switch
  program(): string | undefined;                            // lobby-speech's path; undefined when this build or Mac has none
  modelDir: string;                                         // the folder the model's files are kept in
  // The Speech to text component (ADR 0091): whether it is here, how far its download is, and asking for it, which
  // shows Lobby's sheet before anything is fetched.
  part: { ready(): boolean; progress(): { bytes: number; of: number } | undefined; get(id: string): Promise<SpeechResult> };
  start(program: string, args: string[]): SpeechProcess;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}): Speech {
  const streams = new Map<number, Open>();
  // Streams that were closed and whose last line the program has not sent yet.
  const closing = new Map<number, Open>();
  const termsBy = new Map<string, string[]>();
  let next = 1;
  let running: { proc: SpeechProcess; ready: Promise<boolean> } | undefined;
  let idle: unknown;
  let watch: unknown;

  const send = (data: Buffer): void => {
    try {
      running?.proc.write(data);
    } catch {
      // A program that went away says so through onExit.
    }
  };

  // Every microapp with a stream open shares the one model, so the spellings favoured are all of theirs together.
  const sendTerms = (): void => {
    const all: string[] = [];
    const open = new Set([...streams.values()].map((s) => s.id));
    for (const [id, terms] of termsBy) {
      if (!open.has(id)) continue;
      for (const t of terms) if (!all.includes(t) && all.length < SPEECH_TERMS_MAX) all.push(t);
    }
    send(frame("T", Buffer.from(all.join(","), "utf8")));
  };

  const rest = (): void => {
    if (streams.size > 0) return;
    if (watch !== undefined) { deps.clearTimer(watch); watch = undefined; }
    if (running && idle === undefined) {
      idle = deps.setTimer(() => {
        idle = undefined;
        if (streams.size === 0 && running) { const { proc } = running; running = undefined; proc.kill(); }
      }, SPEECH_IDLE_MS);
    }
  };

  const drop = (stream: number, reason: string | undefined, gone = false): void => {
    const s = streams.get(stream);
    if (!s) return;
    streams.delete(stream);
    // The program finishes the line being said and then says the stream closed; until then its lines still go out.
    if (running && !gone) closing.set(stream, s);
    send(frame("C", number(stream)));
    if (reason !== undefined && !gone) {
      try { s.deliver({ kind: "closed", stream, reason }); } catch { /* the frame is gone */ }
    }
    if (![...streams.values()].some((o) => o.id === s.id)) termsBy.delete(s.id);
    sendTerms();
    rest();
  };

  const watching = (): void => {
    if (watch !== undefined) return;
    const tick = (): void => {
      watch = undefined;
      const now = deps.now();
      for (const [stream, s] of [...streams]) {
        if (!deps.allowed(s.id)) drop(stream, SWITCHED_OFF);
        else if (now - s.lastAudioAt > SPEECH_QUIET_MS) drop(stream, QUIET);
      }
      if (streams.size > 0) watch = deps.setTimer(tick, 2_000);
    };
    watch = deps.setTimer(tick, 2_000);
  };

  const onLine = (text: string): void => {
    let e: { t?: unknown; s?: unknown; n?: unknown; text?: unknown; final?: unknown; start?: unknown; duration?: unknown };
    try {
      e = JSON.parse(text) as typeof e;
    } catch {
      return;
    }
    if (e.t === "closed" && typeof e.s === "number") { closing.delete(e.s); return; }
    // The program could not start the stream, or start it afresh: nothing more would come of it.
    if (e.t === "lost" && typeof e.s === "number") { drop(e.s, LOST); closing.delete(e.s); return; }
    if (e.t !== "line" || typeof e.s !== "number" || typeof e.n !== "number" || typeof e.text !== "string") return;
    const s = streams.get(e.s) ?? closing.get(e.s);
    if (!s) return;
    // The switch is read here too: the line being said when it went off is not given away.
    if (!deps.allowed(s.id)) { drop(e.s, SWITCHED_OFF); closing.delete(e.s); return; }
    const words = e.text.replace(/\s+/g, " ").trim();
    // A stretch of sound with no words in it finishes as an empty line, which is not passed on.
    if (words === "" && e.final !== true) return;
    const line: SpeechLine = {
      stream: e.s, line: e.n, text: words, final: e.final === true,
      startMs: Math.max(0, Math.round((typeof e.start === "number" ? e.start : 0) * 1000)),
      durationMs: Math.max(0, Math.round((typeof e.duration === "number" ? e.duration : 0) * 1000)),
    };
    let there = false;
    try { there = s.deliver({ kind: "line", line }); } catch { there = false; }
    if (!there) { closing.delete(e.s); drop(e.s, undefined, true); }
  };

  const ensure = (program: string): Promise<boolean> => {
    if (idle !== undefined) { deps.clearTimer(idle); idle = undefined; }
    if (running) return running.ready;
    let proc: SpeechProcess;
    try {
      proc = deps.start(program, [deps.modelDir, String(SPEECH_MODEL.arch)]);
    } catch {
      return Promise.resolve(false);
    }
    let settle: (ok: boolean) => void = () => undefined;
    const ready = new Promise<boolean>((resolve) => { settle = resolve; });
    const mine = { proc, ready };
    running = mine;
    const timer = deps.setTimer(() => { settle(false); if (running === mine) { running = undefined; proc.kill(); } }, SPEECH_START_MS);
    proc.onLine((text) => {
      if (text.startsWith("{\"t\":\"ready\"")) { deps.clearTimer(timer); settle(true); return; }
      if (running === mine) onLine(text);
    });
    proc.onExit(() => {
      deps.clearTimer(timer);
      settle(false);
      if (running !== mine) return;
      running = undefined;
      closing.clear();
      for (const stream of [...streams.keys()]) drop(stream, STOPPED);
    });
    return ready;
  };

  const state = (): "unavailable" | "missing" | "ready" | "downloading" =>
    deps.program() === undefined ? "unavailable" : deps.part.progress() ? "downloading" : deps.part.ready() ? "ready" : "missing";

  return {
    status(id) {
      if (!deps.allowed(id)) return { state: "off" };
      const now = state();
      const p = deps.part.progress();
      return now === "downloading" && p ? { state: now, bytes: p.bytes, of: p.of } : { state: now === "downloading" ? "missing" : now };
    },

    prepare(id) {
      if (!deps.allowed(id)) return Promise.resolve({ ok: false, reason: OFF });
      if (deps.program() === undefined) return Promise.resolve({ ok: false, reason: UNAVAILABLE });
      return deps.part.get(id);
    },

    async open(id, opts, deliver) {
      if (!deps.allowed(id)) return { ok: false, reason: OFF };
      const program = deps.program();
      if (program === undefined) return { ok: false, reason: UNAVAILABLE };
      if (opts !== undefined && (typeof opts !== "object" || opts === null || Array.isArray(opts))) return { ok: false, reason: BAD_OPTIONS };
      const given = (opts as { terms?: unknown } | undefined)?.terms;
      const terms = termsOf(given);
      if (terms === undefined) return { ok: false, reason: BAD_TERMS };
      if (state() !== "ready") return { ok: false, reason: MISSING };
      const mine = [...streams.values()].filter((s) => s.id === id).length;
      if (mine >= SPEECH_STREAMS_MAX || streams.size >= SPEECH_STREAMS_TOTAL) return { ok: false, reason: TOO_MANY };
      if (!(await ensure(program))) return { ok: false, reason: NOT_STARTED };
      // The switch and the count are read again: the program took a moment to start.
      // A refusal here leaves the program with nothing to do, so its minute starts.
      if (!deps.allowed(id)) { rest(); return { ok: false, reason: OFF }; }
      if ([...streams.values()].filter((s) => s.id === id).length >= SPEECH_STREAMS_MAX || streams.size >= SPEECH_STREAMS_TOTAL) { rest(); return { ok: false, reason: TOO_MANY }; }
      if (idle !== undefined) { deps.clearTimer(idle); idle = undefined; }
      const stream = next++;
      const now = deps.now();
      streams.set(stream, { id, deliver, openedAt: now, lastAudioAt: now, samples: 0 });
      if (given !== undefined) termsBy.set(id, terms);
      send(frame("O", number(stream)));
      sendTerms();
      watching();
      return { ok: true, stream };
    },

    audio(id, stream, samples) {
      if (typeof stream !== "number") return;
      const s = streams.get(stream);
      if (!s || s.id !== id) return;
      if (!deps.allowed(id)) return drop(stream, SWITCHED_OFF);
      const floats = samplesOf(samples);
      if (!floats) return;
      const now = deps.now();
      // No faster than it is spoken: what runs further ahead of the clock than two seconds is let fall.
      if (s.samples + floats.length > ((now - s.openedAt) / 1000) * SPEECH_RATE + AHEAD) return;
      s.samples += floats.length;
      s.lastAudioAt = now;
      send(frame("A", number(stream), Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength)));
    },

    terms(id, terms) {
      if (!deps.allowed(id)) return { ok: false, reason: OFF };
      const list = termsOf(terms);
      if (list === undefined) return { ok: false, reason: BAD_TERMS };
      termsBy.set(id, list);
      sendTerms();
      return { ok: true };
    },

    close(id, stream) {
      if (typeof stream !== "number") return;
      const s = streams.get(stream);
      if (s && s.id === id) drop(stream, undefined);
    },

    closeAll(id, reason = GONE) {
      for (const [stream, s] of [...streams]) if (s.id === id) drop(stream, reason);
    },

    unload(reason = DELETED) {
      for (const stream of [...streams.keys()]) drop(stream, reason);
      closing.clear();
      if (idle !== undefined) { deps.clearTimer(idle); idle = undefined; }
      if (running) { const { proc } = running; running = undefined; proc.kill(); }
    },

    stop() {
      if (idle !== undefined) { deps.clearTimer(idle); idle = undefined; }
      if (watch !== undefined) { deps.clearTimer(watch); watch = undefined; }
      streams.clear();
      closing.clear();
      termsBy.clear();
      if (running) { const { proc } = running; running = undefined; proc.kill(); }
    },
  };
}
