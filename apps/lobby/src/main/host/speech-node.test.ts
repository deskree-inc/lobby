import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSpeech, SPEECH_MODEL, type SpeechEvent } from "./speech";
import { downloadChecked, startSpeechProcess } from "./speech-node";

const body = Buffer.from("made-up model bytes, long enough to arrive in two pieces");
const sha256 = createHash("sha256").update(body).digest("hex");
// A stand-in for fetch that answers with the bytes given, in two pieces.
const answering = (bytes: Buffer, over: { ok?: boolean; url?: string } = {}): typeof fetch => (async (input: string | URL | Request) => ({
  ok: over.ok ?? true,
  url: over.url ?? String(input),
  body: new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array(bytes.subarray(0, 10)));
      c.enqueue(new Uint8Array(bytes.subarray(10)));
      c.close();
    },
  }),
})) as unknown as typeof fetch;

describe("a model file is kept only when it is the one expected (ADR 0090)", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "lobby-speech-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("keeps a file whose size and SHA-256 match, and says how much arrived", async () => {
    const dest = join(dir, "model", "a.ort");
    const seen: number[] = [];
    await downloadChecked("https://example.test/a.ort", dest, { bytes: body.length, sha256 }, (n) => seen.push(n), answering(body));
    expect((await readFile(dest)).equals(body)).toBe(true);
    expect(seen).toEqual([10, body.length]);
    expect(await readdir(join(dir, "model"))).toEqual(["a.ort"]);
  });

  it("keeps nothing of a file with other bytes, a longer one, a shorter one, a failed answer, or an address that is not https", async () => {
    const dest = join(dir, "a.ort");
    const other = Buffer.from(body); other[3] = other[3]! ^ 1;
    const expect_ = { bytes: body.length, sha256 };
    await expect(downloadChecked("https://example.test/a", dest, expect_, () => undefined, answering(other))).rejects.toThrow();
    await expect(downloadChecked("https://example.test/a", dest, expect_, () => undefined, answering(Buffer.concat([body, body])))).rejects.toThrow();
    await expect(downloadChecked("https://example.test/a", dest, expect_, () => undefined, answering(body.subarray(0, 20)))).rejects.toThrow();
    await expect(downloadChecked("https://example.test/a", dest, expect_, () => undefined, answering(body, { ok: false }))).rejects.toThrow();
    await expect(downloadChecked("https://example.test/a", dest, expect_, () => undefined, answering(body, { url: "http://example.test/a" }))).rejects.toThrow();
    await expect(downloadChecked("http://example.test/a", dest, expect_, () => undefined, answering(body))).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  // /dev/full takes a write and says the disk is full, as the last bytes of a file can find it.
  it.skipIf(!existsSync("/dev/full"))("keeps nothing when the disk is full, even at the last bytes", async () => {
    const dest = join(dir, "a.ort");
    await symlink("/dev/full", `${dest}.part`);
    await expect(downloadChecked("https://example.test/a", dest, { bytes: body.length, sha256 }, () => undefined, answering(body))).rejects.toThrow("ENOSPC");
    expect(await readdir(dir)).toEqual([]);
  });
});

// The real program on the real model, only where both are at hand: LOBBY_SPEECH_MODEL names a folder holding the
// model's files and LOBBY_SPEECH_WAV a 16 kHz, 16-bit, one-channel recording of someone speaking.
const program = join(__dirname, "../../../native/speech/build/lobby-speech");
const model = process.env.LOBBY_SPEECH_MODEL;
const wav = process.env.LOBBY_SPEECH_WAV;
describe.skipIf(!model || !wav || !existsSync(program))("lobby-speech on the real model", () => {
  it("turns a recording into lines, the last of each final, and stops when told", async () => {
    const pcm = (await readFile(wav!)).subarray(44);
    const samples = new Float32Array(pcm.length / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
    const events: SpeechEvent[] = [];
    const speech = createSpeech({
      allowed: () => true, program: () => program, modelDir: model!,
      part: { ready: () => true, progress: () => undefined, get: async () => ({ ok: true }) },
      start: startSpeechProcess, now: () => Date.now(), setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
    });
    try {
      const opened = await speech.open("a", { terms: ["Lobby", "Priya", "Postgres"] }, (e) => { events.push(e); return true; });
      expect(opened).toEqual({ ok: true, stream: 1 });
      // As it is spoken: a tenth of a second ten times a second, then a second and a half of quiet.
      const all = new Float32Array(samples.length + 24_000);
      all.set(samples);
      for (let at = 0; at < all.length; at += 1600) {
        speech.audio("a", 1, all.slice(at, at + 1600));
        await new Promise((r) => setTimeout(r, 100));
      }
      speech.close("a", 1);
      await new Promise((r) => setTimeout(r, 1500));
    } finally {
      speech.stop();
    }
    const lines = events.flatMap((e) => (e.kind === "line" ? [e.line] : []));
    const finals = lines.filter((l) => l.final && l.text !== "");
    console.log(finals.map((l) => `${l.startMs}+${l.durationMs}ms ${l.text}`).join("\n"));
    expect(finals.length).toBeGreaterThan(0);
    expect(lines.some((l) => !l.final)).toBe(true);
    expect(finals.map((l) => l.text).join(" ").split(/\s+/).length).toBeGreaterThan(8);
    expect(SPEECH_MODEL.files.every((f) => existsSync(join(model!, f.name)))).toBe(true);
  }, 60_000);
});
