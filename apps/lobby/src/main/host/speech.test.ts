import { describe, expect, it } from "vitest";
import {
  createSpeech, SPEECH_CHUNK_MAX, SPEECH_IDLE_MS, SPEECH_MODEL, SPEECH_MODEL_BYTES, SPEECH_QUIET_MS, SPEECH_RATE, SPEECH_STREAMS_MAX,
  type SpeechEvent, type SpeechProcess, type SpeechResult,
} from "./speech";

type Frame = { kind: string; stream?: number; samples?: number; text?: string };

// A stand-in for lobby-speech: it records the frames it is written and says only what a test tells it to.
function program() {
  const frames: Frame[] = [];
  let line: (text: string) => void = () => undefined;
  let exit: () => void = () => undefined;
  let killed = false;
  const proc: SpeechProcess = {
    write(data) {
      for (let at = 0; at < data.length;) {
        const kind = String.fromCharCode(data[at]!);
        const size = data.readUInt32LE(at + 1);
        const body = data.subarray(at + 5, at + 5 + size);
        if (kind === "T") frames.push({ kind, text: body.toString("utf8") });
        else frames.push({ kind, stream: body.readUInt32LE(0), ...(kind === "A" ? { samples: (size - 4) / 4 } : {}) });
        at += 5 + size;
      }
    },
    onLine(cb) { line = cb; },
    onExit(cb) { exit = cb; },
    kill() { killed = true; },
  };
  return { proc, frames, say: (o: object) => line(JSON.stringify(o)), ready: () => line("{\"t\":\"ready\",\"loadMs\":5}"), exit: () => exit(), killed: () => killed };
}

function setup(over: { allowed?: () => boolean; program?: string | undefined; files?: string[]; download?: (url: string, dest: string) => Promise<void> } = {}) {
  const files = new Set(over.files ?? ["/m/checked"]);
  const started: ReturnType<typeof program>[] = [];
  const timers: { fn: () => void; at: number; id: number }[] = [];
  const downloads: string[] = [];
  let now = 1_000_000;
  let ids = 0;
  let allowed = true;
  let fetching: Promise<SpeechResult> | undefined;
  const speech = createSpeech({
    allowed: () => (over.allowed ? over.allowed() : allowed),
    program: () => ("program" in over ? over.program : "/app/lobby-speech"),
    modelDir: "/m",
    // A stand-in for the Speech to text component (ADR 0091): it fetches the model's missing files one by one.
    part: {
      ready: () => files.has("/m/checked"),
      progress: () => (fetching ? { bytes: 0, of: SPEECH_MODEL_BYTES } : undefined),
      get: () => {
        if (fetching) return fetching;
        fetching = (async () => {
        try {
          for (const f of SPEECH_MODEL.files) {
            const dest = `/m/${f.name}`;
            if (files.has(dest)) continue;
            const url = SPEECH_MODEL.base + f.name;
            downloads.push(url);
            if (over.download) await over.download(url, dest);
            files.add(dest);
          }
          files.add("/m/checked");
          return { ok: true as const };
        } catch {
          return { ok: false as const, reason: "It could not be downloaded." };
        }
      })();
        const done = fetching;
        void done.then(() => { if (fetching === done) fetching = undefined; });
        return done;
      },
    },
    start: () => {
      const p = program();
      started.push(p);
      queueMicrotask(() => p.ready());
      return p.proc;
    },
    now: () => now,
    setTimer: (fn, ms) => { const id = ++ids; timers.push({ fn, at: now + ms, id }); return id; },
    clearTimer: (timer) => { const i = timers.findIndex((t) => t.id === timer); if (i >= 0) timers.splice(i, 1); },
  });
  // Moves the clock on, running each timer that comes due, in order.
  const pass = (ms: number): void => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      now = due.at;
      due.fn();
    }
    now = until;
  };
  return { speech, started, files, downloads, pass, timers, off: () => { allowed = false; } };
}

const collect = () => {
  const events: SpeechEvent[] = [];
  return { events, deliver: (e: SpeechEvent) => { events.push(e); return true; } };
};
const second = () => new Float32Array(SPEECH_RATE / 10);

describe("speech to text (ADR 0090)", () => {
  it("says where it stands: off, unavailable, missing, ready", () => {
    expect(setup({ allowed: () => false }).speech.status("a")).toEqual({ state: "off" });
    expect(setup({ program: undefined }).speech.status("a")).toEqual({ state: "unavailable" });
    expect(setup({ files: [] }).speech.status("a")).toEqual({ state: "missing" });
    expect(setup().speech.status("a")).toEqual({ state: "ready" });
  });

  it("fetches only the files that are missing, from the model's own address, and then is ready", async () => {
    const s = setup({ files: ["/m/tokenizer.bin"] });
    expect(await s.speech.prepare("a")).toEqual({ ok: true });
    expect(s.downloads).toHaveLength(SPEECH_MODEL.files.length - 1);
    expect(s.downloads.every((u) => u.startsWith(SPEECH_MODEL.base))).toBe(true);
    expect(s.downloads.some((u) => u.endsWith("tokenizer.bin"))).toBe(false);
    expect(s.speech.status("a")).toEqual({ state: "ready" });
  });

  it("says how far a download is, and one download serves two askers", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const s = setup({ files: [], download: (url) => (url.endsWith("decoder_kv.ort") ? held : Promise.resolve()) });
    const first = s.speech.prepare("a");
    const second_ = s.speech.prepare("b");
    await new Promise((r) => setTimeout(r, 0));
    const status = s.speech.status("a");
    expect(status.state).toBe("downloading");
    expect(status).toMatchObject({ of: SPEECH_MODEL_BYTES });
    release();
    expect(await first).toEqual({ ok: true });
    expect(await second_).toEqual({ ok: true });
    expect(s.downloads).toHaveLength(SPEECH_MODEL.files.length);
  });

  it("is not ready after a file that could not be fetched or was not the one expected", async () => {
    const s = setup({ files: [], download: (url) => (url.endsWith("encoder.ort") ? Promise.reject(new Error("no")) : Promise.resolve()) });
    expect(await s.speech.prepare("a")).toEqual({ ok: false, reason: "It could not be downloaded." });
    expect(s.speech.status("a")).toEqual({ state: "missing" });
    expect(await s.speech.open("a", undefined, () => true)).toEqual({ ok: false, reason: "The speech model is not on this Mac yet." });
  });

  it("refuses with the switch off, with no program, and for terms that are not a list of short text", async () => {
    expect(await setup({ allowed: () => false }).speech.open("a", undefined, () => true)).toMatchObject({ ok: false, reason: "Speech to text is switched off for this microapp." });
    expect(await setup({ allowed: () => false }).speech.prepare("a")).toMatchObject({ ok: false });
    expect(await setup({ program: undefined }).speech.open("a", undefined, () => true)).toMatchObject({ ok: false, reason: "This Lobby cannot turn speech into text on this Mac." });
    const s = setup();
    for (const terms of ["Priya", [1], ["a,b"], [""], ["x".repeat(41)], Array.from({ length: 101 }, (_, i) => `t${i}`)]) {
      expect(await s.speech.open("a", { terms }, () => true)).toMatchObject({ ok: false });
    }
    expect(await s.speech.open("a", "terms", () => true)).toEqual({ ok: false, reason: "The options are not valid." });
    expect(s.started).toHaveLength(0);
  });

  it("starts one program for every stream, and gives it each stream and the terms of the microapps with one open", async () => {
    const s = setup();
    const a = await s.speech.open("a", { terms: ["Priya", " Postgres ", "Priya"] }, () => true);
    const b = await s.speech.open("b", { terms: ["Theo"] }, () => true);
    expect(a).toEqual({ ok: true, stream: 1 });
    expect(b).toEqual({ ok: true, stream: 2 });
    expect(s.started).toHaveLength(1);
    const frames = s.started[0]!.frames;
    expect(frames.filter((f) => f.kind === "O").map((f) => f.stream)).toEqual([1, 2]);
    expect(frames.filter((f) => f.kind === "T").at(-1)).toEqual({ kind: "T", text: "Priya,Postgres,Theo" });
    s.speech.close("b", 2);
    expect(frames.filter((f) => f.kind === "T").at(-1)).toEqual({ kind: "T", text: "Priya,Postgres" });
    expect(s.speech.terms("a", ["Maya"])).toEqual({ ok: true });
    expect(frames.at(-1)).toEqual({ kind: "T", text: "Maya" });
    expect(s.speech.terms("a", ["a,b"])).toMatchObject({ ok: false });
  });

  it("passes on audio only for the caller's own stream, a second at most, and no faster than it is spoken", async () => {
    const s = setup();
    await s.speech.open("a", undefined, () => true);
    const frames = s.started[0]!.frames;
    const audio = () => frames.filter((f) => f.kind === "A");
    s.speech.audio("b", 1, second());
    s.speech.audio("a", 7, second());
    s.speech.audio("a", "1", second());
    s.speech.audio("a", 1, new Float32Array(SPEECH_CHUNK_MAX + 1));
    s.speech.audio("a", 1, [0, 0, 0]);
    s.speech.audio("a", 1, new ArrayBuffer(6));
    expect(audio()).toHaveLength(0);
    s.speech.audio("a", 1, second());
    s.speech.audio("a", 1, second().buffer);
    s.speech.audio("a", 1, Buffer.alloc(1600 * 4));
    expect(audio()).toEqual([{ kind: "A", stream: 1, samples: 1600 }, { kind: "A", stream: 1, samples: 1600 }, { kind: "A", stream: 1, samples: 1600 }]);
    // Two seconds may run ahead of the clock; the rest is let fall until the clock catches up.
    for (let i = 0; i < 40; i++) s.speech.audio("a", 1, second());
    expect(audio()).toHaveLength(20);
    s.pass(1_000);
    for (let i = 0; i < 40; i++) s.speech.audio("a", 1, second());
    expect(audio()).toHaveLength(30);
  });

  it("gives each line to the one who opened its stream, with the times in milliseconds", async () => {
    const s = setup();
    const a = collect(), b = collect();
    await s.speech.open("a", undefined, a.deliver);
    await s.speech.open("b", undefined, b.deliver);
    const p = s.started[0]!;
    p.say({ t: "line", s: 1, n: 0, text: " Hey  Lobby ", final: false, start: 1.5, duration: 0.75, ms: 90 });
    p.say({ t: "line", s: 1, n: 0, text: "Hey Lobby.", final: true, start: 1.5, duration: 1.25, ms: 90 });
    p.say({ t: "line", s: 2, n: 0, text: "", final: false, start: 0, duration: 0.2, ms: 9 });
    p.say({ t: "line", s: 9, n: 0, text: "nobody's", final: true, start: 0, duration: 1, ms: 9 });
    p.say({ t: "error", reason: "x" });
    s.started[0]!.proc.write(Buffer.alloc(0));
    expect(a.events).toEqual([
      { kind: "line", line: { stream: 1, line: 0, text: "Hey Lobby", final: false, startMs: 1500, durationMs: 750 } },
      { kind: "line", line: { stream: 1, line: 0, text: "Hey Lobby.", final: true, startMs: 1500, durationMs: 1250 } },
    ]);
    expect(b.events).toEqual([]);
  });

  it("still passes on the line being said when a stream is closed, and nothing after the program says it closed", async () => {
    const s = setup();
    const a = collect();
    await s.speech.open("a", undefined, a.deliver);
    const p = s.started[0]!;
    s.speech.close("a", 1);
    expect(p.frames.some((f) => f.kind === "C" && f.stream === 1)).toBe(true);
    p.say({ t: "line", s: 1, n: 0, text: "the last words", final: true, start: 0, duration: 1, ms: 9 });
    p.say({ t: "closed", s: 1 });
    p.say({ t: "line", s: 1, n: 1, text: "too late", final: true, start: 0, duration: 1, ms: 9 });
    expect(a.events).toHaveLength(1);
    s.speech.audio("a", 1, second());
    expect(p.frames.filter((f) => f.kind === "A")).toHaveLength(0);
  });

  it("closes the stream of a frame that has gone", async () => {
    const s = setup();
    await s.speech.open("a", undefined, () => false);
    const p = s.started[0]!;
    p.say({ t: "line", s: 1, n: 0, text: "hello", final: false, start: 0, duration: 1, ms: 9 });
    expect(p.frames.some((f) => f.kind === "C" && f.stream === 1)).toBe(true);
  });

  it("allows eight streams to one microapp", async () => {
    const s = setup();
    for (let i = 0; i < SPEECH_STREAMS_MAX; i++) expect(await s.speech.open("a", undefined, () => true)).toMatchObject({ ok: true });
    expect(await s.speech.open("a", undefined, () => true)).toEqual({ ok: false, reason: "Too many streams are open." });
    expect(await s.speech.open("b", undefined, () => true)).toMatchObject({ ok: true });
  });

  it("closes a stream given no audio for ten seconds, and one whose switch went off, saying why", async () => {
    const s = setup();
    const a = collect();
    await s.speech.open("a", undefined, a.deliver);
    s.pass(SPEECH_QUIET_MS - 3_000);
    s.speech.audio("a", 1, second());
    s.pass(SPEECH_QUIET_MS - 3_000);
    expect(a.events).toEqual([]);
    s.pass(6_000);
    expect(a.events).toEqual([{ kind: "closed", stream: 1, reason: "The stream was given no audio." }]);

    const t = setup();
    const b = collect();
    await t.speech.open("a", undefined, b.deliver);
    t.off();
    t.speech.audio("a", 1, second());
    expect(b.events).toEqual([{ kind: "closed", stream: 1, reason: "Speech to text was switched off." }]);
    expect(t.speech.status("a")).toEqual({ state: "off" });
  });

  it("stops the program a minute after its last stream closed, and starts it again for the next", async () => {
    const s = setup();
    await s.speech.open("a", undefined, () => true);
    s.speech.close("a", 1);
    s.pass(SPEECH_IDLE_MS - 1);
    expect(s.started[0]!.killed()).toBe(false);
    s.pass(2);
    expect(s.started[0]!.killed()).toBe(true);
    expect(await s.speech.open("a", undefined, () => true)).toEqual({ ok: true, stream: 2 });
    expect(s.started).toHaveLength(2);
  });

  it("keeps the program when a stream opens within the minute", async () => {
    const s = setup();
    await s.speech.open("a", undefined, () => true);
    s.speech.close("a", 1);
    s.pass(SPEECH_IDLE_MS - 1_000);
    await s.speech.open("a", undefined, () => true);
    s.pass(5_000);
    expect(s.started).toHaveLength(1);
    expect(s.started[0]!.killed()).toBe(false);
  });

  it("closes every stream when the program stops, and when a microapp is removed", async () => {
    const s = setup();
    const a = collect(), b = collect();
    await s.speech.open("a", undefined, a.deliver);
    await s.speech.open("b", undefined, b.deliver);
    s.speech.closeAll("b");
    expect(b.events).toEqual([{ kind: "closed", stream: 2, reason: "The page that opened the stream is gone." }]);
    s.started[0]!.exit();
    expect(a.events).toEqual([{ kind: "closed", stream: 1, reason: "The speech program stopped." }]);
    expect(await s.speech.open("a", undefined, a.deliver)).toMatchObject({ ok: true });
    expect(s.started).toHaveLength(2);
  });

  it("closes every stream and stops the program when Speech to text is deleted, leaving no timer behind", async () => {
    const s = setup();
    const a = collect(), b = collect();
    await s.speech.open("a", undefined, a.deliver);
    await s.speech.open("b", undefined, b.deliver);
    s.speech.unload("Speech to text was deleted.");
    expect(a.events).toEqual([{ kind: "closed", stream: 1, reason: "Speech to text was deleted." }]);
    expect(b.events).toEqual([{ kind: "closed", stream: 2, reason: "Speech to text was deleted." }]);
    expect(s.started[0]!.killed()).toBe(true);
    expect(s.timers).toEqual([]);
  });

  it("stops the program a minute after it started when every open was refused meanwhile", async () => {
    let on = true;
    const s = setup({ allowed: () => on });
    const opening = s.speech.open("a", undefined, () => true);
    on = false;
    expect(await opening).toMatchObject({ ok: false });
    expect(s.started[0]!.killed()).toBe(false);
    s.pass(SPEECH_IDLE_MS);
    expect(s.started[0]!.killed()).toBe(true);
  });

  it("closes a stream the program could not go on with, saying so, and no other", async () => {
    const s = setup();
    const a = collect(), b = collect();
    await s.speech.open("a", undefined, a.deliver);
    await s.speech.open("b", undefined, b.deliver);
    s.started[0]!.say({ t: "lost", s: 1, reason: "Unknown error" });
    expect(a.events).toEqual([{ kind: "closed", stream: 1, reason: "The speech program could not go on with the stream." }]);
    s.started[0]!.say({ t: "line", s: 2, n: 0, text: "Still here.", final: true, start: 0, duration: 1 });
    expect(b.events).toHaveLength(1);
    expect(b.events[0]!.kind).toBe("line");
  });

  it("gives no words away once the switch is off, not even the line being said", async () => {
    let on = true;
    const s = setup({ allowed: () => on });
    const a = collect();
    await s.speech.open("a", undefined, a.deliver);
    const line = { t: "line", s: 1, n: 0, text: "Half a sentence", final: true, start: 0, duration: 1 };
    on = false;
    s.speech.closeAll("a", "Speech to text was switched off.");
    s.started[0]!.say(line);
    expect(a.events).toEqual([{ kind: "closed", stream: 1, reason: "Speech to text was switched off." }]);

    // Read at the line too, before anything has closed the stream.
    on = true;
    await s.speech.open("a", undefined, a.deliver);
    on = false;
    s.started[0]!.say({ ...line, s: 2 });
    expect(a.events.slice(1)).toEqual([{ kind: "closed", stream: 2, reason: "Speech to text was switched off." }]);
  });
});
