// Text into speech, on this Mac, for a microapp (ADR 0084). A microapp with the speech switch on gives Lobby text and
// gets the sound back, a piece at a time, to play itself: Lobby opens no speaker. The work is done by the same
// lobby-speech program that writes speech down, started in its speaking mode (apps/lobby/native/speech/speak.cpp):
// main writes it text, it writes back 16-bit samples. Nothing leaves this machine.
//
// The voice is Gradium's Phonon (31M parameters, English, Apache 2.0), run by Moonshine's library. Its files are not
// shipped: they are the Agent voice component (ADR 0085), fetched by components.ts from Moonshine's own download host
// once the person says yes in Lobby's own sheet, each checked against the size and SHA-256 written here. Nothing here imports electron, node:fs or node:child_process: index.ts
// hands those in, so every rule is tested without them.

import type { SpeechModelFile, SpeechProcess, SpeechResult, SpeechStatus } from "./speech";

export const VOICE_TEXT_MAX = 2_000;                      // characters in one say
export const VOICE_WAITING_MAX = 8;                       // says one microapp may have waiting
export const VOICE_IDLE_MS = 60_000;
export const VOICE_START_MS = 20_000;
export const VOICE_SAY_MS = 120_000;                      // a say the program has not finished by then is given up
export const VOICE_LIVELY = "0.6";                        // Phonon's temperature: 0 is flat and repeatable, 0.3 its default
export const VOICE_NAMES = ["harper", "hadley", "miles", "preston"] as const;
export type VoiceName = (typeof VOICE_NAMES)[number];
export const VOICE_DEFAULT: VoiceName = "harper";

// Phonon as Moonshine published it on 2026-11-10, and four of Gradium's voices for it.
export const VOICE_MODEL: { folder: string; base: string; files: readonly SpeechModelFile[] } = {
  folder: "phonon-31m-en-26-11-10",
  base: "https://download.moonshine.ai/tts/",
  files: [
    { name: "phonon/backbone.ort", bytes: 75754464, sha256: "01276ab8f3b4216a20b1ab5676cff62f5faea34d97fff71c2ec8b639bb762207" },
    { name: "phonon/embed_latent.ort", bytes: 337168, sha256: "7b2336f458df6499ab9ad84d391ea24dcff3bdb779d7df14f894bbed756cf146" },
    { name: "phonon/embed_prompt.ort", bytes: 9518856, sha256: "a44800f2d541b2a26aafcf64f53bfe572001989fda690176c753413f43f3d242" },
    { name: "phonon/flow_head.ort", bytes: 38087864, sha256: "51fc33cb8ea96a55c756ea79f3a1706c16801046314ec0386e106b1dbde3929c" },
    { name: "phonon/mimi_seanet.ort", bytes: 16032368, sha256: "990978e79beb0080644d3c41aa87ecc4629aa869e5f17111fb1fcac5f494a55a" },
    { name: "phonon/mimi_transformer.ort", bytes: 25410016, sha256: "7d1542df2ddb6b6ef179adc4e052d7fc81bc9aba58681cd6f995115cd554376e" },
    { name: "phonon/model.json", bytes: 823, sha256: "8eec513800bb5847d6c42d84cbaaae7e218f74ca7ceeeae7ab8898f01fa91481" },
    { name: "phonon/tokenizer.bin", bytes: 43295, sha256: "150bc180e3c91eaec5b7608278feabb4755b7627aff284dcd7ef07c718b5d7a6" },
    { name: "phonon/voices.json", bytes: 14790, sha256: "0f9ed4d2122e8254393a6647eb6ec91d295be943eb26cedb3ac58e6b9db0d38a" },
    { name: "phonon/voices/harper.safetensors", bytes: 256136, sha256: "6b3da6e2d796a20c51af892c482bd6509fb88267a221aff83c870843dee2a123" },
    { name: "phonon/voices/hadley.safetensors", bytes: 256136, sha256: "a879938aa9a2df0a8220bdadef88137929f71e887bd91e7db205bd5fa11661d2" },
    { name: "phonon/voices/miles.safetensors", bytes: 256136, sha256: "eab20e4f159b48cfbc01b1885804e24f681f80e7a64f909182763a4e3361bee8" },
    { name: "phonon/voices/preston.safetensors", bytes: 256136, sha256: "6e04b84d3ae8751b22bca0a4f63936f9cb648f4f2182b2d0788071ea1c0b68a1" },
  ],
};
export const VOICE_MODEL_BYTES = VOICE_MODEL.files.reduce((n, f) => n + f.bytes, 0);

// A piece of a say's sound: 16-bit samples, one channel, at `rate` samples a second. Then, once, how the say ended.
export type VoiceEvent =
  | { kind: "sound"; say: number; rate: number; pcm: Uint8Array }
  | { kind: "said"; say: number; ok: boolean; reason?: string };

export interface Voice {
  status(id: string): SpeechStatus;
  // Asks for the Agent voice component when it is missing: Lobby's sheet, then the download. Resolves once it is here.
  prepare(id: string): Promise<SpeechResult>;
  // Takes text to say. Its sound, and then how it ended, go to deliver, which answers false once its frame is gone.
  say(id: string, text: unknown, opts: unknown, deliver: (event: VoiceEvent) => boolean): Promise<{ ok: true; say: number } | { ok: false; reason: string }>;
  // Stops what this microapp is having said and drops what it has waiting.
  hush(id: string, reason?: string): void;
  // Its component was deleted: what waits and what is being said end, saying so, and the program stops.
  unload(reason?: string): void;
  stop(): void;
}

const OFF = "Speech is switched off for this microapp.";
const UNAVAILABLE = "This Lobby cannot make speech on this Mac.";
const MISSING = "The voice is not on this Mac yet.";
const BAD_TEXT = `The text must be 1 to ${VOICE_TEXT_MAX} characters.`;
const BAD_VOICE = `The voice must be one of: ${VOICE_NAMES.join(", ")}.`;
const BAD_OPTIONS = "The options are not valid.";
const TOO_MANY = "Too much is waiting to be said.";
const NOT_STARTED = "The speech program did not start.";
const STOPPED = "The speech program stopped.";
const HUSHED = "It was stopped.";
const GONE = "The page that asked is gone.";
const DELETED = "Agent voice was deleted.";

interface Say { say: number; id: string; voice: VoiceName; text: string; deliver(event: VoiceEvent): boolean }

export function createVoice(deps: {
  allowed(id: string): boolean;                             // the speech switch
  program(): string | undefined;                            // lobby-speech's path; undefined when this build or Mac has none
  voiceDir: string;                                         // the folder the voice's files are kept in
  // The Agent voice component (ADR 0085), as speech.ts has Speech to text.
  part: { ready(): boolean; progress(): { bytes: number; of: number } | undefined; get(id: string): Promise<SpeechResult> };
  start(program: string, args: string[]): SpeechProcess;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}): Voice {
  // The program is given one say at a time, so a stop for one microapp never touches another's.
  const waiting: Say[] = [];
  // sent: the program has been written the say. Before then, while it starts, a stop is Lobby's alone.
  let current: (Say & { timer: unknown; sent: boolean }) | undefined;
  let next = 1;
  let running: { proc: SpeechProcess; ready: Promise<boolean> } | undefined;
  let idle: unknown;

  const rest = (): void => {
    deps.clearTimer(idle);
    idle = undefined;
    if (current || waiting.length > 0 || !running) return;
    idle = deps.setTimer(() => { if (!current && waiting.length === 0) kill(); }, VOICE_IDLE_MS);
  };
  const kill = (): void => {
    const was = running;
    running = undefined;
    was?.proc.kill();
  };

  const end = (say: Say, ok: boolean, reason?: string): void => {
    try {
      say.deliver(reason === undefined ? { kind: "said", say: say.say, ok } : { kind: "said", say: say.say, ok, reason });
    } catch {
      // The frame went away as it was told.
    }
  };
  const finish = (ok: boolean, reason?: string): void => {
    const was = current;
    if (!was) return;
    current = undefined;
    deps.clearTimer(was.timer);
    end(was, ok, reason);
    pump();
  };

  const frame = (kind: string, body: Buffer): Buffer => {
    const head = Buffer.alloc(5);
    head.write(kind, 0, "latin1");
    head.writeUInt32LE(body.length, 1);
    return Buffer.concat([head, body]);
  };
  const write = (data: Buffer): void => {
    try {
      running?.proc.write(data);
    } catch {
      // A program that went away says so through onExit.
    }
  };

  const onLine = (text: string): void => {
    let m: { t?: unknown; id?: unknown; rate?: unknown; pcm?: unknown; reason?: unknown };
    try {
      m = JSON.parse(text) as typeof m;
    } catch {
      return;
    }
    if (!current || m.id !== current.say) return;
    if (m.t === "sound" && typeof m.pcm === "string" && typeof m.rate === "number") {
      const pcm = Buffer.from(m.pcm, "base64");
      let there = false;
      try {
        there = deps.allowed(current.id) && current.deliver({ kind: "sound", say: current.say, rate: m.rate, pcm: new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength) });
      } catch {
        there = false;
      }
      // Nobody is there to play it, or the switch went off: stop making it.
      if (!there) { write(frame("H", Buffer.alloc(0))); }
    } else if (m.t === "said") finish(true);
    else if (m.t === "unsaid") finish(false, typeof m.reason === "string" ? m.reason : HUSHED);
  };

  const ensure = (program: string): Promise<boolean> => {
    if (running) return running.ready;
    const proc = deps.start(program, ["speak", deps.voiceDir, VOICE_LIVELY]);
    let settle: (ok: boolean) => void = () => undefined;
    const ready = new Promise<boolean>((resolve) => { settle = resolve; });
    const mine = { proc, ready };
    running = mine;
    const timer = deps.setTimer(() => { settle(false); if (running === mine) kill(); }, VOICE_START_MS);
    proc.onLine((text) => {
      if (running !== mine) return;
      if (text.includes("\"t\":\"ready\"")) { deps.clearTimer(timer); settle(true); return; }
      onLine(text);
    });
    proc.onExit(() => {
      deps.clearTimer(timer);
      settle(false);
      if (running !== mine) return;
      running = undefined;
      // Everything that waited ends with it: a program that stops is not started again for the same text.
      const rest = waiting.splice(0);
      finish(false, STOPPED);
      for (const say of rest) end(say, false, STOPPED);
    });
    return ready;
  };

  function pump(): void {
    if (current) return;
    const say = waiting.shift();
    if (!say) return rest();
    const program = deps.program();
    if (program === undefined || !deps.allowed(say.id)) { end(say, false, program === undefined ? UNAVAILABLE : OFF); return pump(); }
    deps.clearTimer(idle);
    idle = undefined;
    current = { ...say, sent: false, timer: deps.setTimer(() => { if (current?.say === say.say) { kill(); finish(false, STOPPED); } }, VOICE_SAY_MS) };
    void ensure(program).then((ok) => {
      if (current?.say !== say.say) return;
      if (!ok) return finish(false, NOT_STARTED);
      const body = Buffer.alloc(4);
      body.writeUInt32LE(say.say);
      current.sent = true;
      write(frame("S", Buffer.concat([body, Buffer.from(`${say.voice}\n${say.text}`, "utf8")])));
    });
  }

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

    async say(id, text, opts, deliver) {
      if (!deps.allowed(id)) return { ok: false, reason: OFF };
      if (deps.program() === undefined) return { ok: false, reason: UNAVAILABLE };
      if (typeof text !== "string") return { ok: false, reason: BAD_TEXT };
      // One line: a line break is how the program tells the voice's name from the text.
      const words = text.replace(/\s+/g, " ").trim();
      if (words === "" || words.length > VOICE_TEXT_MAX) return { ok: false, reason: BAD_TEXT };
      if (opts !== undefined && (typeof opts !== "object" || opts === null || Array.isArray(opts))) return { ok: false, reason: BAD_OPTIONS };
      const asked = (opts as { voice?: unknown } | undefined)?.voice;
      if (asked !== undefined && !VOICE_NAMES.includes(asked as VoiceName)) return { ok: false, reason: BAD_VOICE };
      if (state() !== "ready") return { ok: false, reason: MISSING };
      if (waiting.filter((s) => s.id === id).length + (current?.id === id ? 1 : 0) >= VOICE_WAITING_MAX) return { ok: false, reason: TOO_MANY };
      const say: Say = { say: next++, id, voice: (asked as VoiceName | undefined) ?? VOICE_DEFAULT, text: words, deliver };
      waiting.push(say);
      // After this turn, so the caller has the say's number before any of its sound.
      void Promise.resolve().then(pump);
      return { ok: true, say: say.say };
    },

    hush(id, reason = HUSHED) {
      for (let i = waiting.length - 1; i >= 0; i--) {
        if (waiting[i]!.id !== id) continue;
        const [say] = waiting.splice(i, 1);
        end(say!, false, reason === HUSHED ? HUSHED : GONE);
      }
      if (current?.id !== id) return;
      // The program answers a stop with the say's end, which moves on to the next one. A say it was not yet written,
      // while it starts, ends here: a stop sent then would be forgotten by the time the say arrives.
      if (current.sent) write(frame("H", Buffer.alloc(0)));
      else finish(false, HUSHED);
    },

    unload(reason = DELETED) {
      // The program goes first, so ending the say in hand starts no next one and leaves no idle timer behind.
      kill();
      for (const say of waiting.splice(0)) end(say, false, reason);
      finish(false, reason);
      deps.clearTimer(idle);
      idle = undefined;
    },

    stop() {
      deps.clearTimer(idle);
      idle = undefined;
      const was = current;
      current = undefined;
      if (was) deps.clearTimer(was.timer);
      waiting.length = 0;
      kill();
    },
  };
}
