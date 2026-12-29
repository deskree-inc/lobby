import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Making } from "../../shared/making";
import type { HarnessId } from "../../shared/types";
import type { ToolScopeSpec } from "../connector/server";
import type { SessionRequest, TaskEvent } from "../connectors/types";
import type { TaskService } from "../tasks/service";
import { createMaker, type Trial } from "./maker";
import { expectMode } from "../../../test/mode";

// Made-up text; a test checks it never reaches a file.
const WORDS = "words-marker-not-kept: a timer for tea";

const manifest = (over: object = {}) => JSON.stringify({ id: "tea", name: "Tea timer", version: "1.0.0", description: "Times tea.", page: "page.html", permissions: [], ...over });
const file = (path: string, text: string) => `=== FILE ${path} ===\n${text}\n=== END FILE ===\n`;
const APP = `${file("lobby.json", manifest())}${file("page.html", "<p>Tea</p>")}=== NOTES ===\n- Three minutes a cup.\n=== END NOTES ===`;
const CLEAN = "NOTHING FOUND";

// What an agent does with one prompt: its text, or a way to end it otherwise.
type Reply = string | { text?: string; events?: TaskEvent[]; end?: TaskEvent } | "hang";

class FakeTasks implements TaskService {
  opened: { harness: HarnessId; req: SessionRequest; opts?: { startedBy?: string; tools?: ToolScopeSpec } }[] = [];
  prompted: { session: string; text: string }[] = [];
  closed: string[] = [];
  replies: Reply[] = [];
  private listeners = new Set<(taskId: string, e: TaskEvent) => void>();
  private n = 0;
  async harnesses() { return []; }
  async openSession(harness: HarnessId, req: SessionRequest, opts?: { startedBy?: string; tools?: ToolScopeSpec }) {
    this.opened.push(opts === undefined ? { harness, req } : { harness, req, opts });
    return `s${this.opened.length}`;
  }
  async prompt(session: string, text: string) {
    this.prompted.push({ session, text });
    const id = `t${++this.n}`;
    const reply = this.replies.shift() ?? CLEAN;
    if (reply !== "hang") {
      setTimeout(() => {
        const { text: said, events, end } = typeof reply === "string" ? { text: reply, events: undefined, end: undefined } : reply;
        for (const e of events ?? []) this.emit(id, e);
        if (said !== undefined) this.emit(id, { type: "text", text: said, message: 0 });
        this.emit(id, end ?? { type: "done", outcome: "completed" });
      });
    }
    return id;
  }
  emit(id: string, e: TaskEvent) { for (const cb of [...this.listeners]) cb(id, e); }
  onTaskEvent(cb: (taskId: string, e: TaskEvent) => void) { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  async cancelTask(id: string) { this.emit(id, { type: "done", outcome: "cancelled" }); }
  async closeSession(id: string) { this.closed.push(id); }
  onPermissions() { return () => undefined; }
  answerPermission() { throw new Error("Nobody but the person answers."); }
  async close() { /* nothing is open */ }
}

let dir: string;
let tasks: FakeTasks;
let agent: HarnessId;
let trial: ReturnType<typeof vi.fn<Trial>>;
let maker: ReturnType<typeof createMaker>;
const taken = new Set<string>();

const make = () => createMaker({ dir, tasks, agent: () => agent, guide: async () => "the guide", trial, limits: { maxFiles: 500, maxBytes: 10_000_000 },
  taken: (id) => taken.has(id), lookup: () => undefined, idleMs: 60_000 });
const one = (): Making => maker.list()[0]!;
// (vi.waitFor gives up after 1 s by itself, which a build machine with a slow disk can take to write an app's files)
const SLOW = { timeout: 10_000 };
async function settled(): Promise<Making> {
  await vi.waitFor(() => expect(one().state).not.toBe("working"), SLOW);
  return one();
}
// Every file under the folder, as one text.
async function everything(at = dir): Promise<string> {
  const parts = await Promise.all((await readdir(at, { withFileTypes: true })).map((e) => (e.isDirectory() ? everything(join(at, e.name)) : readFile(join(at, e.name), "utf8"))));
  return parts.join("\n");
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-making-"));
  tasks = new FakeTasks();
  agent = "codex";
  taken.clear();
  trial = vi.fn<Trial>(async () => ({ problems: [], picture: Buffer.from("png") }));
  maker = make();
});
afterEach(async () => {
  await maker.close();
  await rm(dir, { recursive: true, force: true });
});

describe("making an app", () => {
  it.each<HarnessId>(["claude-code", "codex", "cursor", "opencode", "antigravity"])("runs on %s with tasks that only read, in a folder of its own", async (id) => {
    agent = id;
    tasks.replies = [APP, CLEAN];
    expect(await maker.start(WORDS)).toEqual({ ok: true, id: "1" });
    const m = await settled();
    expect(m).toMatchObject({ state: "ready", agent: id, name: "Tea timer", files: ["lobby.json", "page.html"], assumed: ["Three minutes a cup."], read: "clean", open: [], fixed: [] });
    // Both sessions: the writer's and the reader's. No tool of Lobby's, no other folder, no way to act.
    expect(tasks.opened).toEqual([1, 2].map(() => ({ harness: id, req: { cwd: join(dir, "making", "1"), mode: "read-only", title: "New app" } })));
    expect(await readFile(join(dir, "making", "1", "app", "page.html"), "utf8")).toBe("<p>Tea</p>\n");
    expect(await readFile(join(dir, "making", "1", "guide.md"), "utf8")).toBe("the guide");
    expectMode(await stat(join(dir, "making", "1", "app", "page.html")), 0o600);
    expectMode(await stat(join(dir, "making", "1")), 0o700);
    expect(trial).toHaveBeenCalledTimes(1);
    expect(m.picture).toMatch(/^\/_making\/1\/picture\?/);
  });

  it("keeps the person's words out of every file", async () => {
    tasks.replies = [APP, "PROBLEM: It never rings.", APP, CLEAN];
    await maker.start(WORDS);
    await settled();
    expect(one().request).toBe(WORDS);
    expect(tasks.prompted[0]!.text).toContain(WORDS);
    await maker.close(); // the last save has landed
    expect(await everything()).not.toContain("words-marker-not-kept");
  });

  it("gives what was found back once, and says what is put right and what isn't", async () => {
    trial.mockResolvedValueOnce({ problems: ["The page stopped: x is not defined"] });
    tasks.replies = [APP, "PROBLEM: It never rings.\nPROBLEM: It forgets the time.", file("page.html", "<p>Better</p>"), "STILL THERE: 2\nPROBLEM: It is too loud."];
    await maker.start(WORDS);
    const m = await settled();
    expect(tasks.prompted[2]!.text).toContain("1. The page stopped: x is not defined\n2. It never rings.\n3. It forgets the time.");
    // The writer goes on in its own session, and the reader reads again in its own.
    expect(tasks.prompted.map((p) => p.session)).toEqual(["s1", "s2", "s1", "s2"]);
    expect(m.open).toEqual([{ by: "reader", text: "It forgets the time." }, { by: "reader", text: "It is too loud." }]);
    expect(m.fixed).toEqual([{ by: "trial", text: "The page stopped: x is not defined" }, { by: "reader", text: "It never rings." }]);
    expect(m.read).toBe("found");
    expect(tasks.prompted).toHaveLength(4);
  });

  it("asks again when the answer was cut off or had no file in it", async () => {
    tasks.replies = ["I can't write files here.", `${file("lobby.json", manifest())}=== FILE page.html ===\n<p>`, file("page.html", "<p>Whole</p>"), CLEAN];
    await maker.start(WORDS);
    expect(await settled()).toMatchObject({ state: "ready", files: ["lobby.json", "page.html"] });
    expect(tasks.prompted[1]!.text).toMatch(/^Your answer had no file/);
    expect(tasks.prompted[2]!.text).toMatch(/^Your answer stopped in the middle/);
  });

  it("fails in Lobby's words when there is still no app, and tries again with the same words", async () => {
    tasks.replies = ["No.", "No."];
    await maker.start(WORDS);
    expect(await settled()).toMatchObject({ state: "failed", reason: expect.stringMatching(/without the app's files/) });
    tasks.replies = [APP, CLEAN];
    expect(await maker.retry("1")).toEqual({ ok: true, id: "1" });
    expect(await settled()).toMatchObject({ state: "ready" });
  });

  it("gives an agent's failure in Lobby's own sentence, never the agent's", async () => {
    tasks.replies = [{ end: { type: "done", outcome: "failed", error: "secret /home/x", failure: "signed-out" } }];
    await maker.start(WORDS);
    const m = await settled();
    expect(m).toMatchObject({ state: "failed", reason: "Codex is not signed in. Sign in to Codex in the ChatGPT app, or run codex login in a terminal." });
  });

  it("is not read through while Lobby's check finds an error, and can't be added", async () => {
    tasks.replies = [file("lobby.json", manifest()), file("a.js", "x")];
    await maker.start(WORDS);
    const m = await settled();
    expect(m).toMatchObject({ state: "ready", read: "no", open: [{ by: "check", text: "lobby.json names page.html, but it isn't in this folder." }] });
    expect(tasks.opened).toHaveLength(1);
    expect(trial).not.toHaveBeenCalled();
  });

  it("asks for another id when an app of the person's has it", async () => {
    taken.add("tea");
    tasks.replies = [APP, file("lobby.json", manifest({ id: "tea-two" })), CLEAN];
    await maker.start(WORDS);
    const m = await settled();
    expect(m.fixed).toEqual([{ by: "check", text: "You already have an app with its id, tea. It needs another id." }]);
    expect(m.open).toEqual([]);
  });

  it("is ready though the read-through failed or gave no clear answer, and says so", async () => {
    tasks.replies = [APP, { end: { type: "done", outcome: "failed", failure: "limit" } }];
    await maker.start(WORDS);
    expect(await settled()).toMatchObject({ state: "ready", read: "failed" });
    await maker.discard("1");
    tasks.replies = [APP, "It is great!"];
    await maker.start(WORDS);
    expect(await settled()).toMatchObject({ state: "ready", read: "unclear" });
  });

  it("writes nothing outside the app's folder, whatever the answer names", async () => {
    tasks.replies = [`${file("../state.json", "{}")}${file("/tmp/lobby-x.js", "x")}${file("../../../x.js", "x")}${APP}`, CLEAN];
    await maker.start(WORDS);
    expect((await settled()).files).toEqual(["lobby.json", "page.html"]);
    await maker.close(); // the last save has landed
    expect((await readdir(join(dir, "making", "1"))).sort()).toEqual(["app", "guide.md", "picture.png", "state.json"]);
    expect(existsSync("/tmp/lobby-x.js")).toBe(false);
  });

  it("follows no link put in the folder since", async () => {
    const outside = await mkdtemp(join(tmpdir(), "lobby-outside-"));
    tasks.replies = [APP, CLEAN];
    await maker.start(WORDS);
    await settled();
    await symlink(outside, join(dir, "making", "1", "app", "lib"));
    tasks.replies = [file("lib/x.js", "x")];
    await maker.change("1", "more");
    await settled();
    expect(await readdir(outside)).toEqual([]);
    await rm(outside, { recursive: true });
  });

  it("keeps one file for two names that differ only in case", async () => {
    tasks.replies = [`${APP}\n${file("Page.html", "<p>Second</p>")}`, CLEAN];
    await maker.start(WORDS);
    expect((await settled()).files).toEqual(["lobby.json", "page.html"]);
  });
});

describe("what the person is told", () => {
  const text = (t: string, message?: number): TaskEvent => ({ type: "text", text: t, ...(message === undefined ? {} : { message }) });
  const tool: TaskEvent = { type: "tool", id: "x", name: "Read", status: "started" };

  it("holds for an agent that speaks before it answers, whether or not it numbers its messages", async () => {
    tasks.replies = [{ events: [text("I'll read the guide first."), tool, text(APP)] }, { events: [text("I'll read the files.", 0), text("PROBLEM: One.\nPROBLEM: Two.", 1)] },
      { events: [text("Let me look."), tool, text(APP)] }, { events: [text("Reading."), tool, text(CLEAN)] }];
    await maker.start(WORDS);
    expect(await settled()).toMatchObject({ files: ["lobby.json", "page.html"], read: "clean", fixed: [{ text: "One." }, { text: "Two." }] });
  });

  it("counts every problem that is still there, and none as put right that wasn't looked at again", async () => {
    tasks.replies = [APP, "PROBLEM: One.\nPROBLEM: Two.\nPROBLEM: Three.", APP, "**STILL THERE: 1 and 3**"];
    await maker.start(WORDS);
    expect(await settled()).toMatchObject({ open: [{ text: "One." }, { text: "Three." }], fixed: [{ text: "Two." }] });
    await maker.discard("1");
    // The fix breaks the check: nothing was opened or read after it.
    trial.mockResolvedValueOnce({ problems: ["It stopped."] });
    tasks.replies = [APP, "PROBLEM: One.", file("lobby.json", "{")];
    await maker.start(WORDS);
    const m = await settled();
    expect(m).toMatchObject({ read: "no", tried: false, fixed: [] });
    expect(m.open.map((p) => p.by)).toEqual(["check", "trial", "reader"]);
  });

  it("keeps what was found when it is stopped while that is being put right", async () => {
    trial.mockResolvedValueOnce({ problems: ["It stopped."] });
    tasks.replies = [APP, "PROBLEM: It sends your notes out.", "hang"];
    await maker.start(WORDS);
    await vi.waitFor(() => expect(tasks.prompted).toHaveLength(3), SLOW);
    await maker.stop("1");
    expect(one()).toMatchObject({ state: "ready", read: "found", reason: "You stopped it before what was found was put right.",
      open: [{ by: "trial", text: "It stopped." }, { by: "reader", text: "It sends your notes out." }] });
  });

  it("says when the answer to a first try never ended", async () => {
    tasks.replies = [`${APP}\n=== FILE more.js ===\nlet a`, "=== FILE more.js ===\nlet a", "=== FILE more.js ===\nlet a", "=== FILE more.js ===\nlet a", CLEAN, "Nothing is wrong with it."];
    await maker.start(WORDS);
    expect(await settled()).toMatchObject({ state: "ready", files: ["lobby.json", "page.html"], open: [{ by: "files", text: expect.stringMatching(/a file may be missing/) }] });
  });

  it("takes an answer without files as nothing to put right, and asks for none", async () => {
    tasks.replies = [APP, "PROBLEM: One.", "I looked, and this is meant.", "never asked"];
    await maker.start(WORDS);
    expect(await settled()).toMatchObject({ state: "ready", open: [{ text: "One." }], fixed: [] });
    expect(tasks.prompted).toHaveLength(3);
    tasks.replies = ["It is still meant.", "never asked"];
    await maker.fix("1");
    expect(await settled()).toMatchObject({ state: "ready", open: [{ text: "One." }], reason: "Your agent looked at it again and changed nothing." });
    expect(tasks.prompted).toHaveLength(4);
  });

  it("says when files of the answer were left out", async () => {
    tasks.replies = [`${APP}\n${file("photo.png", "x")}`, CLEAN, file("page.html", "<p>x</p>"), CLEAN];
    await maker.start(WORDS);
    expect((await settled()).fixed).toEqual([{ by: "files", text: "One file in the agent's answer had a name or a size Lobby doesn't take, so it was left out." }]);
  });
});

describe("while it works", () => {
  it("makes one at a time", async () => {
    tasks.replies = ["hang"];
    await maker.start(WORDS);
    expect(await maker.start("another")).toEqual({ ok: false, reason: "Lobby is making another app. Wait until it has finished, or stop it." });
  });

  it("refuses no words, too many, and words that aren't text", async () => {
    expect(await maker.start("  ")).toMatchObject({ ok: false });
    expect(await maker.start("x".repeat(1001))).toMatchObject({ ok: false });
    expect(await maker.start({})).toMatchObject({ ok: false });
    expect(maker.list()).toEqual([]);
  });

  it("stops, keeps the files that were finished, and goes on from them", async () => {
    tasks.replies = ["hang"];
    await maker.start(WORDS);
    await vi.waitFor(() => expect(tasks.prompted).toHaveLength(1), SLOW);
    tasks.emit("t1", { type: "text", text: `${file("lobby.json", manifest())}=== FILE page.html ===\n<p>`, message: 0 });
    await vi.waitFor(() => expect(one()).toMatchObject({ writing: "page.html", files: ["lobby.json"], step: "writing" }), SLOW);
    await maker.stop("1");
    expect(one()).toMatchObject({ state: "stopped", files: ["lobby.json"] });
    expect(tasks.closed).toEqual(["s1"]);
    tasks.replies = [APP, CLEAN];
    await maker.retry("1");
    expect(await settled()).toMatchObject({ state: "ready" });
    expect(tasks.prompted[1]!.text).toContain("what an earlier try left");
  });

  it("is deleted at any time, its folder with it", async () => {
    tasks.replies = ["hang"];
    await maker.start(WORDS);
    await maker.discard("1");
    expect(maker.list()).toEqual([]);
    expect(await readdir(join(dir, "making"))).toEqual([]);
    expect(tasks.closed).toEqual(tasks.opened.map((_, i) => `s${i + 1}`));
  });
});

describe("a ready app", () => {
  beforeEach(async () => {
    tasks.replies = [APP, CLEAN];
    await maker.start(WORDS);
    await settled();
  });

  it("is changed by the session that wrote it, and read by a new one that knows both asks", async () => {
    tasks.replies = [file("page.html", "<p>Green</p>"), CLEAN];
    await maker.change("1", "make it green");
    expect(await settled()).toMatchObject({ state: "ready" });
    expect(tasks.prompted[2]!.session).toBe("s1");
    expect(tasks.prompted[3]!.session).toBe("s3");
    expect(tasks.prompted[3]!.text).toContain("Then they asked for this change:\nmake it green");
    expect(await readFile(join(dir, "making", "1", "app", "page.html"), "utf8")).toBe("<p>Green</p>\n");
  });

  it("stays as it was when a change is stopped or fails before it is whole", async () => {
    tasks.replies = ["hang"];
    await maker.change("1", "make it green");
    await vi.waitFor(() => expect(tasks.prompted).toHaveLength(3), SLOW);
    tasks.emit("t3", { type: "text", text: file("page.html", "<p>Green</p>"), message: 0 });
    await maker.stop("1");
    expect(one()).toMatchObject({ state: "ready", read: "clean", reason: "You stopped the change. The app is as it was." });
    expect(await readFile(join(dir, "making", "1", "app", "page.html"), "utf8")).toBe("<p>Tea</p>\n");
    tasks.replies = [{ text: file("page.html", "<p>Green</p>"), end: { type: "done", outcome: "failed", failure: "offline" } }];
    await maker.change("1", "make it green");
    expect(await settled()).toMatchObject({ state: "ready", reason: expect.stringMatching(/could not reach its service/) });
    expect(await readFile(join(dir, "making", "1", "app", "page.html"), "utf8")).toBe("<p>Tea</p>\n");
  });

  it("says so when it was stopped before it was looked over", async () => {
    trial.mockImplementationOnce((_app, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve({ problems: [] }))));
    tasks.replies = [file("page.html", "<p>Green</p>")];
    await maker.change("1", "make it green");
    await vi.waitFor(() => expect(one().step).toBe("trying"), SLOW);
    await maker.stop("1");
    expect(one()).toMatchObject({ state: "ready", read: "no", tried: false, reason: "You stopped it before it was read through." });
  });

  it("gives back the words of a change that didn't happen, and tells the reader only of those that did", async () => {
    tasks.replies = [{ end: { type: "done", outcome: "failed", failure: "limit" } }];
    await maker.change("1", "make it green");
    expect(await settled()).toMatchObject({ state: "ready", unsent: "make it green", reason: expect.stringMatching(/usage limit/) });
    tasks.replies = [file("page.html", "<p>Blue</p>"), CLEAN];
    await maker.change("1", "make it blue");
    expect((await settled()).unsent).toBeUndefined();
    expect(tasks.prompted.at(-1)!.text).toContain("make it blue");
    expect(tasks.prompted.at(-1)!.text).not.toContain("make it green");
  });

  it("is left as it was by a change whose answer never ended, though some of its files had", async () => {
    const cut = "=== FILE big.js ===\nlet a";
    tasks.replies = [`${file("page.html", "<script src=big.js></script>")}${cut}`, cut, cut, cut];
    await maker.change("1", "make it big");
    expect(await settled()).toMatchObject({ state: "ready", read: "clean", tried: true, files: ["lobby.json", "page.html"], unsent: "make it big",
      reason: expect.stringMatching(/^Your agent's answer stopped in the middle of a file each time, so nothing was changed\./) });
    expect(await readFile(join(dir, "making", "1", "app", "page.html"), "utf8")).toBe("<p>Tea</p>\n");
  });

  it("says who read it, though a change has gone to another agent since, and shows that change's words", async () => {
    agent = "claude-code";
    tasks.replies = ["hang"];
    await maker.change("1", "make it green");
    await vi.waitFor(() => expect(tasks.prompted).toHaveLength(3), SLOW);
    expect(one()).toMatchObject({ state: "working", change: true, asked: "make it green" });
    await maker.stop("1");
    expect(one()).toMatchObject({ agent: "claude-code", read: "clean", readBy: "codex" });
    expect(one().asked).toBeUndefined();
  });

  it("is saved before Lobby quits, though it had only just finished", async () => {
    tasks.replies = [file("page.html", "<p>Green</p>"), CLEAN];
    await maker.change("1", "make it green");
    while (one().state === "working") await new Promise((r) => setImmediate(r));
    await maker.close();
    maker = make();
    await maker.load();
    expect(one()).toMatchObject({ state: "ready", read: "clean", tried: true });
    expect(one().reason).toBeUndefined();
  });

  it("tells nobody of a change that quitting stopped", async () => {
    tasks.replies = ["hang"];
    await maker.change("1", "make it green");
    await vi.waitFor(() => expect(tasks.prompted).toHaveLength(3), SLOW);
    const heard = vi.fn();
    maker.onChange(heard);
    await maker.close();
    expect(heard).not.toHaveBeenCalled();
    maker = make();
  });

  it("asks once more in a new session when the kept one had ended", async () => {
    tasks.replies = [{ end: { type: "done", outcome: "failed", failure: "unknown" } }, file("page.html", "<p>Green</p>"), CLEAN];
    await maker.change("1", "make it green");
    expect(await settled()).toMatchObject({ state: "ready", read: "clean" });
    expect(tasks.prompted[3]).toEqual({ session: "s3", text: tasks.prompted[2]!.text });
  });

  it("stays ready with its problem when a fix fails, and the fix can be tried again", async () => {
    taken.add("tea");
    tasks.replies = [file("page.html", "<p>x</p>"), { end: { type: "done", outcome: "failed", failure: "offline" } }];
    await maker.change("1", "x");
    await settled();
    tasks.replies = ["No.", { end: { type: "done", outcome: "failed", failure: "offline" } }];
    await maker.fix("1");
    expect(await settled()).toMatchObject({ state: "ready", open: [{ by: "check", text: expect.stringMatching(/its id/) }] });
    tasks.replies = [file("lobby.json", manifest({ id: "tea-two" })), CLEAN];
    await maker.retry("1");
    expect(await settled()).toMatchObject({ state: "ready", open: [], read: "clean" });
    expect(tasks.prompted.at(-2)!.text).toContain("needs another id");
  });

  it("is not vouched for after a crash in the middle of a change", async () => {
    tasks.replies = [file("page.html", "<p>Green</p>"), "hang"];
    await maker.change("1", "make it green");
    await vi.waitFor(() => expect(tasks.prompted).toHaveLength(4), SLOW);
    const next = make();
    await next.load();
    expect(next.list()[0]).toMatchObject({ state: "ready", read: "no", tried: false });
    expect(next.list()[0]!.picture).toBeUndefined();
    await next.close();
  });

  it("goes on with the agent chosen since", async () => {
    agent = "opencode";
    tasks.replies = [file("page.html", "<p>Green</p>"), CLEAN];
    await maker.change("1", "make it green");
    await settled();
    expect(tasks.opened.slice(2).map((o) => o.harness)).toEqual(["opencode", "opencode"]);
    expect(one().agent).toBe("opencode");
    expect(tasks.closed).toContain("s1");
  });

  it("is still there after a restart, without the person's words", async () => {
    await maker.close();
    maker = make();
    await maker.load();
    expect(one()).toMatchObject({ id: "1", state: "ready", name: "Tea timer", assumed: ["Three minutes a cup."], read: "clean" });
    expect(one().request).toBeUndefined();
    expect(maker.folderOf("1")).toBe(join(dir, "making", "1", "app"));
    expect(await maker.retry("1")).toEqual({ ok: false, reason: "Say again what the app should do." });
    tasks.replies = [APP, CLEAN];
    expect(await maker.start("another")).toEqual({ ok: true, id: "2" });
    await settled();
  });

  it("answers for no other name than one on its list", async () => {
    await mkdir(join(dir, "making", "7"));
    await writeFile(join(dir, "making", "7", "state.json"), "not json");
    for (const id of ["../1", "1/", "7", "", undefined, {}, "__proto__"]) {
      expect(maker.appOf(id)).toBeUndefined();
      expect(maker.folderOf(id)).toBeUndefined();
      expect(maker.pictureOf(id)).toBeUndefined();
      await maker.discard(id);
    }
    expect(existsSync(join(dir, "making", "1"))).toBe(true);
    expect(existsSync(join(dir, "making", "7"))).toBe(true);
  });
});

it("shows work that a restart ended as stopped, with the files it had", async () => {
  tasks.replies = ["hang"];
  await maker.start(WORDS);
  await vi.waitFor(() => expect(tasks.prompted).toHaveLength(1), SLOW);
  tasks.emit("t1", { type: "text", text: `${file("lobby.json", manifest())}`, message: 0 });
  await vi.waitFor(() => expect(one().files).toEqual(["lobby.json"]), SLOW);
  // Another run reads the folder while the first is gone without a word, as after a crash.
  const next = make();
  await next.load();
  expect(next.list()[0]).toMatchObject({ state: "stopped", files: ["lobby.json"], reason: "Lobby closed while it was being made." });
  await next.close();
});
