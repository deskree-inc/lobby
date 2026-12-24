import { describe, expect, it } from "vitest";
import { createVoice, VOICE_IDLE_MS, VOICE_MODEL, VOICE_MODEL_BYTES, VOICE_SAY_MS, VOICE_TEXT_MAX, VOICE_WAITING_MAX, type VoiceEvent } from "./speak";
import type { SpeechProcess } from "./speech";

// A stand-in for lobby-speech in its speaking mode: it records the frames it is written and says only what a test tells it to.
function program() {
  const frames: { kind: string; say?: number; voice?: string; text?: string }[] = [];
  let line: (text: string) => void = () => undefined;
  let exit: () => void = () => undefined;
  let killed = false;
  const proc: SpeechProcess = {
    write(data) {
      const kind = String.fromCharCode(data[0]!);
      if (kind !== "S") return void frames.push({ kind });
      const [voice, text] = data.subarray(9).toString("utf8").split("\n");
      frames.push({ kind, say: data.readUInt32LE(5), voice: voice!, text: text! });
    },
    onLine(cb) { line = cb; },
    onExit(cb) { exit = cb; },
    kill() { killed = true; },
  };
  const pcm = Buffer.from(new Int16Array([0, 16384, -16384]).buffer).toString("base64");
  return {
    proc, frames, exit: () => exit(), killed: () => killed,
    ready: () => line("{\"t\":\"ready\"}"),
    sound: (id: number) => line(JSON.stringify({ t: "sound", id, rate: 24000, pcm })),
    said: (id: number) => line(JSON.stringify({ t: "said", id })),
    unsaid: (id: number) => line(JSON.stringify({ t: "unsaid", id, reason: "It was stopped." })),
  };
}

function setup(over: { program?: string | undefined; files?: string[]; fail?: string; slow?: boolean } = {}) {
  const files = new Set(over.files ?? ["/v/checked"]);
  const started: (ReturnType<typeof program> & { args: string[] })[] = [];
  const timers: { fn: () => void; at: number; id: number }[] = [];
  const downloads: string[] = [];
  const off = new Set<string>();
  let now = 0;
  let ids = 0;
  const voice = createVoice({
    allowed: (id) => !off.has(id),
    program: () => ("program" in over ? over.program : "/app/lobby-speech"),
    voiceDir: "/v",
    // A stand-in for the Agent voice component (ADR 0091): it fetches the voice's missing files one by one.
    part: {
      ready: () => files.has("/v/checked"),
      progress: () => undefined,
      get: async () => {
        for (const f of VOICE_MODEL.files) {
          const dest = `/v/${f.name}`;
          if (files.has(dest)) continue;
          const url = VOICE_MODEL.base + f.name;
          downloads.push(`${url} -> ${dest}`);
          if (over.fail && url.endsWith(over.fail)) return { ok: false, reason: "It could not be downloaded." };
          files.add(dest);
        }
        files.add("/v/checked");
        return { ok: true };
      },
    },
    start: (_program, args) => {
      const p = { ...program(), args };
      started.push(p);
      if (!over.slow) queueMicrotask(() => p.ready());
      return p.proc;
    },
    setTimer: (fn, ms) => { const id = ++ids; timers.push({ fn, at: now + ms, id }); return id; },
    clearTimer: (timer) => { const i = timers.findIndex((t) => t.id === timer); if (i >= 0) timers.splice(i, 1); },
  });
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
  return { voice, started, files, downloads, pass, off, timers };
}

const collect = (there = true) => {
  const events: VoiceEvent[] = [];
  return { events, deliver: (e: VoiceEvent) => { events.push(e); return there; } };
};
const turn = () => new Promise((r) => setTimeout(r, 0));

describe("text to speech (ADR 0090)", () => {
  it("says where it stands, and fetches only the voice's missing files, each to its own place", async () => {
    expect(setup({ program: undefined }).voice.status("a")).toEqual({ state: "unavailable" });
    const s = setup({ files: ["/v/phonon/tokenizer.bin"] });
    s.off.add("b");
    expect(s.voice.status("b")).toEqual({ state: "off" });
    expect(await s.voice.prepare("b")).toMatchObject({ ok: false });
    expect(s.voice.status("a")).toEqual({ state: "missing" });
    expect(await s.voice.say("a", "Hello.", undefined, () => true)).toEqual({ ok: false, reason: "The voice is not on this Mac yet." });
    expect(await s.voice.prepare("a")).toEqual({ ok: true });
    expect(s.downloads).toHaveLength(VOICE_MODEL.files.length - 1);
    expect(s.downloads).toContain("https://download.moonshine.ai/tts/phonon/voices/harper.safetensors -> /v/phonon/voices/harper.safetensors");
    expect(s.voice.status("a")).toEqual({ state: "ready" });
    expect(VOICE_MODEL_BYTES).toBeGreaterThan(160_000_000);

    const bad = setup({ files: [], fail: "backbone.ort" });
    expect(await bad.voice.prepare("a")).toEqual({ ok: false, reason: "It could not be downloaded." });
    expect(bad.voice.status("a")).toEqual({ state: "missing" });
  });

  it("refuses text that is not 1 to 2,000 characters, a voice it does not have, and options that are not an object", async () => {
    const s = setup();
    for (const text of ["", "   ", 7, "x".repeat(VOICE_TEXT_MAX + 1)]) expect(await s.voice.say("a", text, undefined, () => true)).toMatchObject({ ok: false });
    expect(await s.voice.say("a", "Hi.", { voice: "michael" }, () => true)).toEqual({ ok: false, reason: "The voice must be one of: harper, hadley, miles, preston." });
    expect(await s.voice.say("a", "Hi.", "harper", () => true)).toEqual({ ok: false, reason: "The options are not valid." });
    expect(s.started).toHaveLength(0);
  });

  it("gives the program one say at a time, on one line, and passes its sound and its end to the one who asked", async () => {
    const s = setup();
    const a = collect(), b = collect();
    expect(await s.voice.say("a", "On it.\nGive me\ta second.", undefined, a.deliver)).toEqual({ ok: true, say: 1 });
    expect(await s.voice.say("b", "Hello.", { voice: "miles" }, b.deliver)).toEqual({ ok: true, say: 2 });
    await turn();
    const p = s.started[0]!;
    expect(p.args).toEqual(["speak", "/v", "0.6"]);
    expect(p.frames).toEqual([{ kind: "S", say: 1, voice: "harper", text: "On it. Give me a second." }]);
    p.sound(1);
    p.sound(2);
    p.said(2);
    expect(a.events).toEqual([{ kind: "sound", say: 1, rate: 24000, pcm: expect.any(Uint8Array) }]);
    expect(Array.from(new Int16Array((a.events[0] as { pcm: Uint8Array }).pcm.slice().buffer))).toEqual([0, 16384, -16384]);
    expect(b.events).toEqual([]);
    p.said(1);
    await turn();
    expect(a.events.at(-1)).toEqual({ kind: "said", say: 1, ok: true });
    expect(p.frames.at(-1)).toEqual({ kind: "S", say: 2, voice: "miles", text: "Hello." });
    p.sound(2);
    p.said(2);
    expect(b.events).toEqual([{ kind: "sound", say: 2, rate: 24000, pcm: expect.any(Uint8Array) }, { kind: "said", say: 2, ok: true }]);
    expect(s.started).toHaveLength(1);
  });

  it("stops only the asker's own: what waits is dropped, and what is being said is stopped in the program", async () => {
    const s = setup();
    const a = collect(), b = collect();
    await s.voice.say("a", "One.", undefined, a.deliver);
    await s.voice.say("b", "Two.", undefined, b.deliver);
    await s.voice.say("a", "Three.", undefined, a.deliver);
    await turn();
    const p = s.started[0]!;
    s.voice.hush("b");
    expect(b.events).toEqual([{ kind: "said", say: 2, ok: false, reason: "It was stopped." }]);
    expect(p.frames.filter((f) => f.kind === "H")).toHaveLength(0);
    s.voice.hush("a");
    expect(a.events).toEqual([{ kind: "said", say: 3, ok: false, reason: "It was stopped." }]);
    expect(p.frames.filter((f) => f.kind === "H")).toHaveLength(1);
    p.unsaid(1);
    expect(a.events.at(-1)).toEqual({ kind: "said", say: 1, ok: false, reason: "It was stopped." });
  });

  it("stops a say while the program is still starting: it is never sent, and the next one is", async () => {
    const s = setup({ slow: true });
    const a = collect();
    await s.voice.say("a", "One.", undefined, a.deliver);
    await s.voice.say("a", "Two.", undefined, a.deliver);
    await turn();
    const p = s.started[0]!;
    expect(p.frames).toEqual([]);
    s.voice.hush("a");
    expect(a.events).toEqual([{ kind: "said", say: 2, ok: false, reason: "It was stopped." }, { kind: "said", say: 1, ok: false, reason: "It was stopped." }]);
    expect(await s.voice.say("a", "Three.", undefined, a.deliver)).toMatchObject({ ok: true });
    await turn();
    p.ready();
    await turn();
    expect(p.frames).toEqual([{ kind: "S", say: 3, voice: "harper", text: "Three." }]);
  });

  it("stops making sound nobody is there to play, or whose switch went off", async () => {
    const s = setup();
    const gone = collect(false);
    await s.voice.say("a", "One.", undefined, gone.deliver);
    await turn();
    s.started[0]!.sound(1);
    expect(s.started[0]!.frames.at(-1)).toEqual({ kind: "H" });

    const t = setup();
    const a = collect();
    await t.voice.say("a", "One.", undefined, a.deliver);
    await turn();
    t.off.add("a");
    t.started[0]!.sound(1);
    expect(a.events).toEqual([]);
    expect(t.started[0]!.frames.at(-1)).toEqual({ kind: "H" });
    expect(await t.voice.say("a", "Two.", undefined, a.deliver)).toEqual({ ok: false, reason: "Speech is switched off for this microapp." });
  });

  it("lets eight wait for one microapp", async () => {
    const s = setup();
    for (let i = 0; i < VOICE_WAITING_MAX; i++) expect(await s.voice.say("a", "Again.", undefined, () => true)).toMatchObject({ ok: true });
    expect(await s.voice.say("a", "Again.", undefined, () => true)).toEqual({ ok: false, reason: "Too much is waiting to be said." });
    expect(await s.voice.say("b", "Hello.", undefined, () => true)).toMatchObject({ ok: true });
  });

  it("ends every say when the program stops, gives up a say that never ends, and lets the program go after a minute", async () => {
    const s = setup();
    const a = collect();
    await s.voice.say("a", "One.", undefined, a.deliver);
    await s.voice.say("a", "Two.", undefined, a.deliver);
    await turn();
    s.started[0]!.exit();
    expect(a.events).toEqual([{ kind: "said", say: 1, ok: false, reason: "The speech program stopped." }, { kind: "said", say: 2, ok: false, reason: "The speech program stopped." }]);

    await s.voice.say("a", "Three.", undefined, a.deliver);
    await turn();
    expect(s.started).toHaveLength(2);
    s.pass(VOICE_SAY_MS + 1);
    expect(a.events.at(-1)).toEqual({ kind: "said", say: 3, ok: false, reason: "The speech program stopped." });
    expect(s.started[1]!.killed()).toBe(true);

    await s.voice.say("a", "Four.", undefined, a.deliver);
    await turn();
    s.started[2]!.said(4);
    s.pass(VOICE_IDLE_MS - 1);
    expect(s.started[2]!.killed()).toBe(false);
    s.pass(2);
    expect(s.started[2]!.killed()).toBe(true);
  });

  it("ends the say in hand and every waiting one when Agent voice is deleted, and stops the program without starting another", async () => {
    const s = setup();
    const a = collect();
    await s.voice.say("a", "One.", undefined, a.deliver);
    await s.voice.say("a", "Two.", undefined, a.deliver);
    await turn();
    s.voice.unload("Agent voice was deleted.");
    expect(a.events).toEqual([{ kind: "said", say: 2, ok: false, reason: "Agent voice was deleted." }, { kind: "said", say: 1, ok: false, reason: "Agent voice was deleted." }]);
    expect(s.started[0]!.killed()).toBe(true);
    expect(s.started).toHaveLength(1);
    expect(s.timers).toEqual([]);
  });
});
