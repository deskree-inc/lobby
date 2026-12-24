import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { VOICE_MODEL } from "../../src/main/host/speak";
import { SPEECH_MODEL } from "../../src/main/host/speech";
import { launchLobby } from "./launch-lobby";

// Speech to text through the real app (ADR 0090): a microapp's page calls window.lobby.speech, and the answer is
// main's. The microapp is written here, into a temp folder of its own. The last test runs the real program on the
// real model, and only where both are at hand: LOBBY_SPEECH_MODEL names a folder holding the model's files and
// LOBBY_SPEECH_WAV a 16 kHz, 16-bit, one-channel recording of someone speaking. The speaking test likewise needs
// LOBBY_SPEECH_VOICE, a folder holding the voice's files under phonon/. Both run on the shared library build:speech
// fetched to link against, which is the one Lobby downloads. Nothing here fetches a model.
const PROGRAM = path.join(__dirname, "../../native/speech/build/lobby-speech");
const LIBRARY = path.join(__dirname, "../../native/speech/vendor-shared");
const MODEL = process.env.LOBBY_SPEECH_MODEL;
const WAV = process.env.LOBBY_SPEECH_WAV;
const VOICE = process.env.LOBBY_SPEECH_VOICE;
const runs = process.platform === "darwin" && process.arch === "arm64" && Number(os.release().split(".")[0]) >= 24 && fs.existsSync(PROGRAM);
const LOADED = { timeout: 15_000 };

let temps: string[] = [];
let userData: string;
let microapps: string;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  const dir = path.join(microapps, "speech-probe");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "lobby.json"), JSON.stringify({
    id: "speech-probe", name: "Speech probe", version: "1.0.0", description: "A page that gives Lobby audio when the test says so.",
    page: "page.html", permissions: ["speech"],
  }));
  fs.writeFileSync(path.join(dir, "page.html"), `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Speech probe</title>\n<script src="page.js" defer></script>\n</head>\n<body><p>Speech probe page.</p></body>\n</html>\n`);
  // The page keeps what it is told, and says a recording as it would be spoken: a tenth of a second ten times a second.
  fs.writeFileSync(path.join(dir, "page.js"), `
window.lines = [];
window.closed = [];
window.lobby.speech.onLine((l) => window.lines.push(l));
window.lobby.speech.onClosed((c) => window.closed.push(c));
window.sounds = [];
window.said = [];
window.lobby.speech.onSound((s) => window.sounds.push({ say: s.say, rate: s.rate, count: s.samples.length, peak: s.samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0), floats: s.samples instanceof Float32Array }));
window.lobby.speech.onSaid((s) => window.said.push(s));
window.say = async (stream, base64) => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const pcm = new Int16Array(bytes.buffer);
  const all = new Float32Array(pcm.length + 24000);
  for (let i = 0; i < pcm.length; i++) all[i] = pcm[i] / 32768;
  for (let at = 0; at < all.length; at += 1600) {
    await window.lobby.speech.send(stream, all.slice(at, at + 1600));
    await new Promise((r) => setTimeout(r, 100));
  }
};
`);
  fs.writeFileSync(path.join(userData, "board.json"), JSON.stringify({ widgets: [] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// A component as a person's click would have left it (ADR 0091): each file in Lobby's own folder, the shared library, and
// the marks that say they were checked. Lobby copies its own program beside the library as it starts.
function component(model: { folder: string; files: readonly { name: string }[] }, from: string): void {
  const put = (dir: string, names: string[], source: string) => {
    for (const name of names) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.symlinkSync(path.join(source, name), path.join(dir, name));
    }
    fs.writeFileSync(path.join(dir, "checked"), "");
  };
  const root = path.join(userData, "components");
  put(path.join(root, model.folder), model.files.map((f) => f.name), from);
  // Copied, not linked: macOS looks for the second library beside the real place of the first.
  const lib = path.join(root, "moonshine-0.1.6");
  fs.mkdirSync(lib, { recursive: true });
  for (const name of ["libmoonshine.dylib", "libonnxruntime.1.23.2.dylib"]) fs.copyFileSync(path.join(LIBRARY, name), path.join(lib, name));
  fs.writeFileSync(path.join(lib, "checked"), "");
}

type Run = (name: string, input?: unknown) => Promise<{ ok: boolean; value?: unknown; reason?: string }>;

async function open(on: boolean): Promise<Page> {
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "speech-probe": { speech: on } }));
  app = await launchLobby({
    args: ["."],
    env: { ...process.env, LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps, LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json") },
  });
  const board = await app.firstWindow();
  await expect.poll(() => board.evaluate(() => typeof (window as unknown as { lobbyBoard?: unknown }).lobbyBoard)).toBe("object");
  const opened = await board.evaluate(() => (window as unknown as { lobbyBoard: { run: Run } }).lobbyBoard.run("open_microapp", { id: "speech-probe", where: "inside" }));
  expect(opened.ok, opened.reason).toBe(true);
  let found: Page | undefined;
  await expect.poll(() => {
    found = app!.windows().find((p) => !p.isClosed() && p.url() === "lobby-app://m-speech-probe/page.html");
    return found !== undefined;
  }, LOADED).toBe(true);
  await found!.waitForLoadState("load");
  await expect.poll(() => found!.evaluate(() => typeof (window as unknown as { say?: unknown }).say)).toBe("function");
  return found!;
}

type Lib = { lobby: { speech: {
  status(): Promise<{ state: string }>;
  open(o?: { terms?: string[] }): Promise<{ ok: true; stream: number } | { ok: false; reason: string }>;
  close(stream: number): Promise<void>;
} }; say(stream: number, base64: string): Promise<void>; lines: { stream: number; line: number; text: string; final: boolean }[]; closed: { stream: number; reason: string }[] };
const status = (page: Page) => page.evaluate(() => (window as unknown as Lib).lobby.speech.status());
const openStream = (page: Page) => page.evaluate(() => (window as unknown as Lib).lobby.speech.open({ terms: ["Lobby", "Priya"] }));

test("with the switch off, a page is told speech is off and gets no stream", async () => {
  const page = await open(false);
  expect(await status(page)).toEqual({ state: "off" });
  expect(await openStream(page)).toEqual({ ok: false, reason: "Speech to text is switched off for this microapp." });
});

test("with the switch on and no model, a page is told what is missing and gets no stream", async () => {
  const page = await open(true);
  expect(await status(page)).toEqual({ state: runs ? "missing" : "unavailable" });
  expect((await openStream(page)).ok).toBe(false);
});

test("the real program writes down a recording a page gives it, and only for a stream the page opened", async () => {
  test.skip(!runs || !MODEL || !WAV, "needs lobby-speech, LOBBY_SPEECH_MODEL and LOBBY_SPEECH_WAV");
  test.setTimeout(90_000);
  component(SPEECH_MODEL, MODEL!);

  const page = await open(true);
  await expect.poll(() => status(page)).toEqual({ state: "ready" });
  const opened = await openStream(page);
  expect(opened).toEqual({ ok: true, stream: 1 });
  const pcm = fs.readFileSync(WAV!).subarray(44).toString("base64");
  // A stream nobody opened takes no audio; the one opened does.
  await Promise.all([
    page.evaluate((b) => (window as unknown as Lib).say(7, b), pcm.slice(0, 40_000)),
    page.evaluate((b) => (window as unknown as Lib).say(1, b), pcm),
  ]);
  await page.evaluate(() => (window as unknown as Lib).lobby.speech.close(1));
  await expect.poll(() => page.evaluate(() => (window as unknown as Lib).lines.some((l) => l.final)), { timeout: 10_000 }).toBe(true);
  const lines = await page.evaluate(() => (window as unknown as Lib).lines);
  const said = lines.filter((l) => l.final).map((l) => l.text).join(" ");
  console.log(said);
  expect(lines.every((l) => l.stream === 1)).toBe(true);
  expect(lines.some((l) => !l.final)).toBe(true);
  expect(said.split(/\s+/).length).toBeGreaterThan(8);
});

type Voice = { lobby: { speech: {
  voiceStatus(): Promise<{ state: string }>;
  say(text: string, o?: { voice?: string }): Promise<{ ok: true; say: number } | { ok: false; reason: string }>;
  hush(): Promise<void>;
} }; sounds: { say: number; rate: number; count: number; peak: number; floats: boolean }[]; said: { say: number; ok: boolean; reason?: string }[] };

test("with no voice on this Mac, a page is told so and nothing is said", async () => {
  const page = await open(true);
  expect(await page.evaluate(() => (window as unknown as Voice).lobby.speech.voiceStatus())).toEqual({ state: runs ? "missing" : "unavailable" });
  expect((await page.evaluate(() => (window as unknown as Voice).lobby.speech.say("Hello."))).ok).toBe(false);
});

test("the real program makes speech from a page's text, gives the page the sound, and stops when told", async () => {
  test.skip(!runs || !VOICE, "needs lobby-speech and LOBBY_SPEECH_VOICE");
  test.setTimeout(60_000);
  component(VOICE_MODEL, VOICE!);

  const page = await open(true);
  await expect.poll(() => page.evaluate(() => (window as unknown as Voice).lobby.speech.voiceStatus())).toEqual({ state: "ready" });
  const began = Date.now();
  expect(await page.evaluate(() => (window as unknown as Voice).lobby.speech.say("On it. Give me a second."))).toEqual({ ok: true, say: 1 });
  await expect.poll(() => page.evaluate(() => (window as unknown as Voice).sounds.length), { timeout: 15_000 }).toBeGreaterThan(0);
  const first = Date.now() - began;
  await expect.poll(() => page.evaluate(() => (window as unknown as Voice).said), { timeout: 15_000 }).toEqual([{ say: 1, ok: true }]);
  const sounds = await page.evaluate(() => (window as unknown as Voice).sounds);
  const seconds = sounds.reduce((n, s) => n + s.count, 0) / 24_000;
  console.log(`first sound after ${first} ms, ${seconds.toFixed(1)} s of speech in ${sounds.length} pieces`);
  expect(sounds.every((s) => s.say === 1 && s.rate === 24_000 && s.floats)).toBe(true);
  expect(seconds).toBeGreaterThan(1);
  expect(seconds).toBeLessThan(6);
  expect(Math.max(...sounds.map((s) => s.peak))).toBeGreaterThan(0.05);

  // A long one is stopped part way: its end says so, and far less than all of it was made.
  const long = "This is a long answer that nobody wants to hear to the end. ".repeat(12);
  expect(await page.evaluate((t) => (window as unknown as Voice).lobby.speech.say(t, { voice: "miles" }), long)).toEqual({ ok: true, say: 2 });
  await expect.poll(() => page.evaluate(() => (window as unknown as Voice).sounds.some((s) => s.say === 2)), { timeout: 15_000 }).toBe(true);
  await page.evaluate(() => (window as unknown as Voice).lobby.speech.hush());
  await expect.poll(() => page.evaluate(() => (window as unknown as Voice).said.at(-1)), { timeout: 15_000 }).toEqual({ say: 2, ok: false, reason: "It was stopped." });
  const made = (await page.evaluate(() => (window as unknown as Voice).sounds)).filter((s) => s.say === 2).reduce((n, s) => n + s.count, 0) / 24_000;
  expect(made).toBeLessThan(30);
});
