import { describe, expect, it } from "vitest";
import { SPEECH_MODEL } from "../host/speech";
import { VOICE_MODEL } from "../host/speak";
import { createComponents, type ComponentId } from "./components";

const LIB = "/c/moonshine-0.1.6";
const DYLIBS = ["libmoonshine.dylib", "libonnxruntime.1.23.2.dylib"];
const SIZES: Record<string, { bytes: number; sha256: string }> = {
  "libmoonshine.dylib": { bytes: 10_355_408, sha256: "cbfcfb593cd265a59a070f15f8062e643e74e5524700683c45b76c61d4d2103b" },
  "libonnxruntime.1.23.2.dylib": { bytes: 27_623_992, sha256: "480790a978a48ad3e06ce86b6025e037bd70221637f5c104a8dde19617364cf4" },
};
const speechDir = `/c/${SPEECH_MODEL.folder}`;
const voiceDir = `/c/${VOICE_MODEL.folder}`;

// A stand-in for this Mac: files are names in a set, downloads finish when a test lets them, and the sheet answers
// what the test says.
function setup(over: { runs?: boolean; answer?: boolean; files?: string[] } = {}) {
  const files = new Set(over.files ?? []);
  const fetched: string[] = [];
  const asked: { asker: string; name: string; download: number; by: string }[] = [];
  const unloaded: string[] = [];
  const removed: string[] = [];
  let gate: (() => void) | undefined;
  let held = false;
  let failing: ((url: string) => boolean) | undefined;
  let removal: Promise<void> | undefined;
  const components = createComponents({
    root: "/c",
    runs: over.runs ?? true,
    program: "/app/lobby-speech",
    has: (p) => files.has(p),
    download: async (url, dest, _expect, onBytes) => {
      fetched.push(url);
      if (held) await new Promise<void>((r) => { gate = r; });
      if (failing?.(url)) throw new Error("the network dropped");
      onBytes(1);
      files.add(dest);
    },
    unpack: async (_archive, _entries, dir) => { for (const d of DYLIBS) files.add(`${dir}/${d}`); },
    sha256: async (p) => SIZES[p.split("/").pop()!]!.sha256,
    sizeOf: (p) => SIZES[p.split("/").pop()!]!.bytes,
    copyProgram: async (_from, to) => { files.add(to); },
    mark: async (p) => { files.add(p); },
    remove: async (p) => { removed.push(p); if (p === LIB) await removal; for (const f of [...files]) if (f === p || f.startsWith(`${p}/`)) files.delete(f); },
    ask: async (asker, about) => { asked.push({ asker, name: about.name, download: about.download, by: about.by }); return over.answer ?? true; },
    unload: (id, reason) => { unloaded.push(`${id}: ${reason}`); },
    join: (...parts) => parts.join("/"),
  });
  return {
    components, files, fetched, asked, unloaded, removed,
    hold: () => { held = true; },
    release: () => { held = false; gate?.(); },
    failOn: (when: ((url: string) => boolean) | undefined) => { failing = when; },
    slowLibraryRemoval: () => { let done: () => void = () => undefined; removal = new Promise<void>((r) => { done = r; }); return () => done(); },
  };
}

const allOf = (id: ComponentId) => {
  const dir = id === "speech" ? speechDir : voiceDir;
  const m = id === "speech" ? SPEECH_MODEL : VOICE_MODEL;
  return [...m.files.map((f) => `${dir}/${f.name}`), `${dir}/checked`];
};
const libraryFiles = [...DYLIBS.map((d) => `${LIB}/${d}`), `${LIB}/checked`, `${LIB}/lobby-speech`];

describe("components (ADR 0091)", () => {
  it("asks in Lobby's sheet first, then fetches the library and the model, and copies the program beside the library", async () => {
    const s = setup();
    expect(s.components.ready("speech")).toBe(false);
    expect(await s.components.get("speech", "Standup room")).toEqual({ ok: true });
    expect(s.asked).toEqual([{ asker: "Standup room", name: "Speech to text", download: expect.any(Number), by: "From Moonshine." }]);
    expect(s.fetched[0]).toMatch(/^https:\/\/files\.pythonhosted\.org\//);
    expect(s.fetched.slice(1)).toEqual(SPEECH_MODEL.files.map((f) => SPEECH_MODEL.base + f.name));
    expect(s.components.ready("speech")).toBe(true);
    expect(s.components.program()).toBe(`${LIB}/lobby-speech`);
    // Already here: no sheet.
    expect(await s.components.get("speech", "Standup room")).toEqual({ ok: true });
    expect(s.asked).toHaveLength(1);
  });

  it("downloads nothing when the person says Not now, and nothing at all where it cannot run", async () => {
    const no = setup({ answer: false });
    expect(await no.components.get("voice", "Standup room")).toEqual({ ok: false, reason: "Not downloaded." });
    expect(no.fetched).toEqual([]);
    const cannot = setup({ runs: false });
    expect(await cannot.components.get("speech", "Standup room")).toMatchObject({ ok: false });
    expect(cannot.asked).toEqual([]);
    expect(cannot.components.program()).toBeUndefined();
    expect(cannot.components.view().list.map((c) => c.state)).toEqual(["unavailable", "unavailable"]);
  });

  it("shows one sheet for several asks at once, and all of them get its answer", async () => {
    const s = setup();
    const [a, b] = await Promise.all([s.components.get("voice", "Standup room"), s.components.get("voice", "Standup room")]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0]!.by).toBe("Phonon, by Gradium.");
  });

  it("fetches the shared library once when both start together, and shows its progress in both", async () => {
    const s = setup();
    s.hold();
    const speech = s.components.get("speech", "Standup room");
    const voice = s.components.get("voice", "Standup room");
    await new Promise((r) => setTimeout(r, 0));
    const rows = s.components.view().list;
    expect(rows.map((c) => c.state)).toEqual(["downloading", "downloading"]);
    // Both wait on the library's one fetch, and both count it.
    expect(rows.map((c) => c.progress!.of > 18_000_000)).toEqual([true, true]);
    s.release();
    // Each download waits on the one before it while held: let them all through.
    for (let i = 0; i < 20; i++) { s.release(); await new Promise((r) => setTimeout(r, 0)); }
    expect(await speech).toEqual({ ok: true });
    expect(await voice).toEqual({ ok: true });
    expect(s.fetched.filter((u) => u.includes("pythonhosted"))).toHaveLength(1);
  });

  it("asks only for what is gone when a file was deleted by hand, and the sheet then leaves out the library", async () => {
    const s = setup({ files: [...libraryFiles, ...allOf("speech")] });
    expect(s.components.ready("speech")).toBe(true);
    s.files.delete(`${speechDir}/${SPEECH_MODEL.files[0]!.name}`);
    expect(s.components.ready("speech")).toBe(false);
    expect(await s.components.get("speech", "Standup room")).toEqual({ ok: true });
    expect(s.fetched).toEqual([SPEECH_MODEL.base + SPEECH_MODEL.files[0]!.name]);
    const model = SPEECH_MODEL.files.reduce((n, f) => n + f.bytes, 0);
    expect(s.asked[0]!.download).toBe(model);
  });

  it("deletes a component: the mark first, then what runs on it, then its files; the library goes with the last one", async () => {
    const s = setup({ files: [...libraryFiles, ...allOf("speech"), ...allOf("voice")] });
    expect(await s.components.remove("speech")).toEqual({ ok: true });
    expect(s.removed.slice(0, 2)).toEqual([`${speechDir}/checked`, speechDir]);
    expect(s.unloaded).toEqual(["speech: Speech to text was deleted."]);
    expect(s.components.ready("speech")).toBe(false);
    expect(s.components.ready("voice")).toBe(true);
    expect(s.files.has(`${LIB}/checked`)).toBe(true);
    expect(await s.components.remove("voice")).toEqual({ ok: true });
    expect(s.files.has(`${LIB}/checked`)).toBe(false);
    expect(s.components.view().bytes).toBe(0);
  });

  it("a download that starts while the library is being deleted waits, then fetches the library again", async () => {
    const s = setup({ files: [...libraryFiles, ...allOf("speech")] });
    const finish = s.slowLibraryRemoval();
    const removing = s.components.remove("speech");
    await new Promise((r) => setTimeout(r, 0));
    const voice = s.components.get("voice", "Standup room");
    await new Promise((r) => setTimeout(r, 0));
    expect(s.fetched).toEqual([]);
    finish();
    expect(await removing).toEqual({ ok: true });
    expect(await voice).toEqual({ ok: true });
    expect(s.fetched.filter((u) => u.includes("pythonhosted"))).toHaveLength(1);
    expect(s.components.ready("voice")).toBe(true);
  });

  it("what a failed download left is counted and can be deleted; the next ask fetches only the rest", async () => {
    const s = setup();
    const last = SPEECH_MODEL.files.at(-1)!;
    s.failOn((url) => url.endsWith(last.name));
    expect(await s.components.get("speech", "Standup room")).toMatchObject({ ok: false });
    const here = SPEECH_MODEL.files.slice(0, -1).reduce((n, f) => n + f.bytes, 0);
    const library = Object.values(SIZES).reduce((n, f) => n + f.bytes, 0);
    expect(s.components.view().list[0]).toMatchObject({ state: "partial", here });
    expect(s.components.view().bytes).toBe(here + library);

    s.failOn(undefined);
    s.fetched.length = 0;
    expect(await s.components.get("speech", "Standup room")).toEqual({ ok: true });
    expect(s.fetched).toEqual([SPEECH_MODEL.base + last.name]);

    s.files.delete(`${speechDir}/${last.name}`);
    expect(s.components.view().list[0]!.state).toBe("partial");
    expect(await s.components.remove("speech")).toEqual({ ok: true });
    expect([...s.files]).toEqual([]);
  });

  it("the library alone is not left behind: not by a download whose first model file failed, nor by one Lobby quit in", async () => {
    const s = setup();
    s.failOn((url) => !url.includes("pythonhosted"));
    expect(await s.components.get("speech", "Standup room")).toMatchObject({ ok: false });
    expect([...s.files]).toEqual([]);

    const half = `${speechDir}/${SPEECH_MODEL.files[0]!.name}.part`;
    const quit = setup({ files: [...libraryFiles, half] });
    await quit.components.start();
    expect([...quit.files]).toEqual([]);
  });

  it("refuses to delete one that is downloading", async () => {
    const s = setup();
    s.hold();
    const speech = s.components.get("speech", "Standup room");
    await new Promise((r) => setTimeout(r, 0));
    expect(await s.components.remove("speech")).toEqual({ ok: false, reason: "It is downloading." });
    for (let i = 0; i < 20; i++) { s.release(); await new Promise((r) => setTimeout(r, 0)); }
    expect(await speech).toEqual({ ok: true });
  });
});
