// Makes an app from a person's words, on the agent they chose for Lobby's tasks (ADR 0104, which supersedes 0057).
// Every task here is read-only, on every agent: the writer answers with the app's files as text, and this writes them
// into a folder of its own under making/, so what an agent may write is never the agent's to say. Lobby's check, a page
// nobody sees and a second task that only reads then look the app over, and what they find goes back to the writer once.
// Nothing here installs or grants anything: a finished app is a folder for Settings' review, which only the person opens.
// The person's words are kept in memory while Lobby runs and go only to the agent: never to a file, never to a log.
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MAX_REQUEST } from "../../shared/community-page";
import { isHarnessId } from "../../shared/harness-ids";
import { MAX_CHANGE, type MakeAnswer, type Making, type MakingState, type MakingStep, type Problem } from "../../shared/making";
import { taskFailureWords } from "../../shared/task-failure";
import type { HarnessId } from "../../shared/types";
import type { TaskEvent } from "../connectors/types";
import { checkFolder, type CheckReport } from "../microapps/check";
import { permissionsOf, type Microapp } from "../microapps/manifest";
import { wordsFor } from "../microapps/words";
import { writePrivate } from "../private-file";
import type { TaskService } from "../tasks/service";
import { appPath, plain, readAnswer, readFindings, readStill } from "./answer";
import { changePrompt, fixPrompt, goOnPrompt, readAgainPrompt, readPrompt, writePrompt } from "./prompts";

// The app opened unseen, as Lobby would show it, with nothing it does reaching anything: what went wrong, and a picture.
export type Trial = (app: Microapp, signal: AbortSignal) => Promise<{ problems: string[]; picture?: Buffer }>;

export interface Maker {
  list(): Making[];
  start(words: unknown): Promise<MakeAnswer>;
  change(id: unknown, words: unknown): Promise<MakeAnswer>;   // new words for an app that isn't being worked on
  fix(id: unknown): Promise<MakeAnswer>;                      // what is still open, given to the agent again
  retry(id: unknown): Promise<MakeAnswer>;                    // the last words once more, after a stop or a failure
  stop(id: unknown): Promise<void>;
  discard(id: unknown): Promise<void>;
  appOf(id: unknown): Microapp | undefined;                   // a ready app, read from its folder, for trying it
  folderOf(id: unknown): string | undefined;                  // a ready app's folder, for Settings' review
  iconOf(id: unknown): { dir: string; file: string } | undefined;
  pictureOf(id: unknown): string | undefined;                 // the file, when there is one
  onChange(cb: (list: Making[]) => void): () => void;
  close(): Promise<void>;                                     // stops the work under way
}

// Every sentence is Lobby's own: none holds a path, the person's words or a Node error.
const NO_WORDS = "Say what the app should do.";
const TOO_LONG = `Say it in ${MAX_REQUEST.toLocaleString("en-US")} characters or fewer.`;
const BUSY = "Lobby is making another app. Wait until it has finished, or stop it.";
const TOO_MANY = "Lobby keeps 20 apps here. Add or delete one first.";
const NONE = "This app isn't here any more.";
const NOT_STARTED = "Lobby couldn't start this. Try again.";
const NOT_SAVED = "Lobby couldn't save the app's files. Check there is room on this disk, then try again.";
const NOTHING_OPEN = "Nothing is left to fix.";
const NO_WORDS_LEFT = "Say again what the app should do.";
const TITLE = "New app";

const MAKING = /^[1-9][0-9]{0,8}$/;
const MAX_KEPT = 20;
const MAX_TURNS = 4;                 // the first answer and at most three more for files cut off or left out
const MAX_READING = 64 * 1024;       // characters of a read-through that are kept
const PICTURE = "picture.png";
const STATE = "state.json";
const GUIDE = "guide.md";
const APP = "app";
const PUSH_MS = 200;
// The writer's session stays open this long after an app is ready, so a change is asked of the agent that wrote it.
export const WRITER_IDLE_MS = 10 * 60_000;

class Stopped extends Error {}
// Its message is a sentence for the person. `unexplained` when the agent gave no reason.
class Failed extends Error {
  constructor(message: string, readonly unexplained = false) {
    super(message);
  }
}

interface Entry {
  id: string;
  state: MakingState;
  step?: MakingStep;
  again?: true;
  agent: HarnessId;
  words?: string;                    // the request, for the reader; memory only
  last?: Ask;                        // what a retry gives again; memory only
  unsent?: string;                   // the words of a change that didn't happen; memory only
  since?: number;
  writing?: string;
  files: string[];
  reason?: string;
  app?: Microapp;                    // set only by a check that found a valid lobby.json
  rev: number;                       // one more with each look at the folder, so the page shows its icon again
  tried: boolean;                    // opened unseen, as it is now
  picture?: number;                  // the same for its picture
  once: boolean;                     // it has been ready: from here on a turn changes an app, and is kept only whole
  assumed: string[];
  read: Making["read"];
  readBy?: HarnessId;                // who did that reading, when there was one
  open: Problem[];
  fixed: Problem[];
  stop?: AbortController;            // while working
  done?: Promise<void>;              // the last work, settled once nothing of it runs and its state is saved
  saved?: Promise<void>;             // the last save, each after the one before
  writer?: Session;
  gone?: true;
}
// What the person asked for: the words of an app or of a change, or, with no words, what was found put right.
interface Ask { words: string; prompt?: string }
interface Session { id: string; agent: HarnessId; idle?: ReturnType<typeof setTimeout> }

export function createMaker(deps: { dir: string; tasks: TaskService; agent(): HarnessId; guide(): Promise<string>; trial: Trial;
  limits: { maxFiles: number; maxBytes: number }; taken(id: string): boolean; lookup(id: string): { name: string } | undefined;
  now?(): number; idleMs?: number }): Maker & { load(): Promise<void> } {
  const { tasks } = deps;
  const now = deps.now ?? Date.now;
  const root = join(deps.dir, "making");
  const entries = new Map<string, Entry>();
  const listeners = new Set<(list: Making[]) => void>();
  let made = 0;
  let closing = false;

  const home = (e: Entry) => join(root, e.id);
  const appDir = (e: Entry) => join(home(e), APP);
  const known = (id: unknown): Entry | undefined => (typeof id === "string" ? entries.get(id) : undefined);

  // ---- What the board sees

  function shown(e: Entry): Making {
    const m = e.app;
    return {
      id: e.id, state: e.state, agent: e.agent, files: [...e.files], assumed: [...e.assumed], read: e.read, ...(e.readBy === undefined ? {} : { readBy: e.readBy }), tried: e.tried,
      open: [...e.open], fixed: [...e.fixed],
      asks: m === undefined ? [] : permissionsOf(m).map((key) => {
        const w = wordsFor(key, { microapp: m, lookup: (id) => (id === m.id ? m : deps.lookup(id)) });
        return { key, label: w.label, text: w.text, weight: w.weight };
      }),
      ...(e.step === undefined ? {} : { step: e.step }), ...(e.again ? { again: true as const } : {}), ...(e.state === "working" && e.once ? { change: true as const, ...(e.last === undefined || e.last.words === "" ? {} : { asked: e.last.words }) } : {}),
      ...(e.unsent === undefined ? {} : { unsent: e.unsent }), ...(e.words === undefined ? {} : { request: e.words }),
      ...(e.since === undefined ? {} : { since: e.since }), ...(e.writing === undefined ? {} : { writing: e.writing }),
      ...(e.reason === undefined ? {} : { reason: e.reason }),
      ...(m === undefined ? {} : { name: plain(m.name, 60), description: plain(m.description, 300), version: m.version }),
      ...(m?.icon === undefined ? {} : { icon: `/_making/${e.id}/icon?${e.rev}` }),
      ...(e.picture === undefined ? {} : { picture: `/_making/${e.id}/picture?${e.picture}` }),
    };
  }
  // The newest first.
  const list = () => [...entries.values()].sort((a, b) => Number(b.id) - Number(a.id)).map(shown);

  let timer: ReturnType<typeof setTimeout> | undefined;
  function push(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const now = list();
    for (const cb of [...listeners]) cb(now);
  }
  // A file's name may come many times a second.
  function soon(): void {
    timer ??= setTimeout(push, PUSH_MS);
  }

  // What outlives Lobby: never the person's words. A state that can't be saved costs only what is shown after a restart.
  // One after another, so an older state never lands on a newer one.
  function save(e: Entry): Promise<void> {
    const kept = { v: 1, state: e.state, agent: e.agent, assumed: e.assumed, read: e.read, readBy: e.readBy, open: e.open, fixed: e.fixed, once: e.once, tried: e.tried,
      picture: e.picture !== undefined, ...(e.reason === undefined ? {} : { reason: e.reason }) };
    const text = JSON.stringify(kept);
    e.saved = (e.saved ?? Promise.resolve()).then(() => (e.gone ? undefined : writePrivate(home(e), STATE, text))).catch(() => undefined);
    return e.saved;
  }

  // ---- One turn of an agent

  let prompting = 0;
  const early = new Map<string, TaskEvent[]>();
  const turns = new Map<string, (e: TaskEvent) => void>();
  const forget = tasks.onTaskEvent((taskId, e) => {
    const turn = turns.get(taskId);
    if (turn) turn(e);
    else if (prompting > 0) early.set(taskId, [...(early.get(taskId) ?? []), e]);
  });

  async function openSession(e: Entry, signal: AbortSignal): Promise<Session> {
    const agent = e.agent;
    const id = await tasks.openSession(agent, { cwd: home(e), mode: "read-only", title: TITLE });
    const session = { id, agent };
    if (signal.aborted) {
      await closeSession(session);
      throw new Stopped();
    }
    return session;
  }
  async function closeSession(s: Session): Promise<void> {
    if (s.idle !== undefined) clearTimeout(s.idle);
    await tasks.closeSession(s.id).catch(() => undefined);
  }
  async function dropWriter(e: Entry): Promise<void> {
    const s = e.writer;
    e.writer = undefined;
    if (s !== undefined) await closeSession(s);
  }

  // `onText` is given each piece with the part it belongs to: a message of the agent's, or what it said between two of
  // its tools when it doesn't number them. Settles when the turn has ended. A failed one throws with Lobby's own sentence for why, never the agent's.
  async function turn(s: Session, prompt: string, signal: AbortSignal, onText: (text: string, part: number) => void): Promise<void> {
    if (signal.aborted) throw new Stopped();
    let settle: (e: TaskEvent & { type: "done" }) => void = () => undefined;
    const ended = new Promise<TaskEvent & { type: "done" }>((resolve) => { settle = resolve; });
    let part = 0;
    let message: number | undefined;
    const take = (e: TaskEvent) => {
      if (e.type === "text") {
        if (message !== undefined && e.message !== undefined && e.message !== message) part += 1;
        message = e.message;
        onText(e.text, part);
      } else if (e.type === "tool" && e.status === "started") {
        part += 1;
        message = undefined;
      } else if (e.type === "done") settle(e);
    };
    let taskId: string;
    prompting += 1;
    try {
      taskId = await tasks.prompt(s.id, prompt);
      turns.set(taskId, take);
      const held = early.get(taskId) ?? [];
      early.delete(taskId);
      held.forEach(take);
    } catch {
      throw new Failed(NOT_STARTED, true);
    } finally {
      prompting -= 1;
      if (prompting === 0) early.clear();
    }
    const cancel = () => void tasks.cancelTask(taskId).catch(() => undefined);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    try {
      const end = await ended;
      if (signal.aborted) throw new Stopped();
      if (end.outcome !== "completed") throw new Failed(taskFailureWords(end.failure ?? (end.outcome === "cancelled" ? "stopped" : "unknown"), s.agent), (end.failure ?? "unknown") === "unknown");
    } finally {
      signal.removeEventListener("abort", cancel);
      turns.delete(taskId);
    }
  }

  // ---- The app's files

  async function filesIn(dir: string, rel = ""): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) out.push(...await filesIn(join(dir, entry.name), path));
      else if (entry.isFile()) out.push(path);
    }
    return out.sort();
  }

  // One change to the app's folder, a path appPath accepted. This folder holds only what was written here, so no part of
  // the way is a link; each is looked at all the same, and anything that isn't a plain folder or file is refused.
  async function put(e: Entry, path: string, text: string | undefined): Promise<void> {
    if (appPath(path) !== path) throw new Error("Not a path inside the app.");
    const parts = path.split("/");
    // Two names a Mac or a PC would take for one: the one already there is kept, and this text goes in it.
    const same = e.files.find((f) => f.toLowerCase() === path.toLowerCase());
    const target = join(appDir(e), ...(same ?? path).split("/"));
    let folder = appDir(e);
    for (const part of parts.slice(0, -1)) {
      folder = join(folder, part);
      const there = await lstat(folder).catch(() => undefined);
      if (there === undefined) {
        if (text === undefined) return;
        await mkdir(folder, { mode: 0o700 });
      } else if (!there.isDirectory()) throw new Error("A file is in the way.");
    }
    const there = await lstat(target).catch(() => undefined);
    if (there !== undefined && !there.isFile()) throw new Error("A folder is in the way.");
    if (text === undefined) {
      await rm(target, { force: true });
      e.files = e.files.filter((f) => f !== (same ?? path));
      return;
    }
    await writePrivate(dirname(target), target.slice(dirname(target).length + 1), text);
    if (same === undefined) e.files = [...e.files, path].sort();
  }

  // The agent asked for files, again when it was cut off or gave none, and the files written. A first try's are kept as
  // each is finished, so a stop loses little; a change's only once the whole answer is in, so a stop leaves the app as it
  // was, and so does an answer that is still cut off after the last turn. `before` is called once the app is about to be
  // other than it was looked at. With `maybe`, an answer without files is one: nothing was wrong. Answers how many
  // changed, how many the answer had that Lobby doesn't take, and whether it ended cut off.
  async function write(e: Entry, prompt: string, whole: boolean, signal: AbortSignal, before: () => Promise<void>, maybe = false): Promise<{ written: number; refused: number; cut: boolean }> {
    let kept = e.writer !== undefined;
    e.writer ??= await openSession(e, signal);
    if (e.writer.idle !== undefined) clearTimeout(e.writer.idle);
    const held = new Map<string, string | undefined>();
    let written = 0;
    let refused = 0;
    let cut = false;
    let unsaved = false;
    let queue: Promise<void> = Promise.resolve();
    const store = (path: string, text: string | undefined) => {
      queue = queue.then(() => put(e, path, text)).then(() => { written += 1; soon(); }, () => { unsaved = true; });
    };
    let next = prompt;
    for (let n = 0; n < MAX_TURNS; n++) {
      let given = 0;
      let heard = false;
      const answer = readAnswer({
        writing: (path) => { e.writing = path; soon(); },
        file: (path, text) => {
          given += 1;
          e.writing = undefined;
          if (whole) held.set(path, text);
          else store(path, text);
        },
        remove: (path) => {
          given += 1;
          if (whole) held.set(path, undefined);
          else store(path, undefined);
        },
      });
      try {
        await turn(e.writer, next, signal, (text, part) => {
          heard = true;
          answer.push(text, part);
        });
      } catch (error) {
        // A session kept from before may have ended meanwhile: the same is asked once more, in a new one. Every prompt
        // stands on its own, since it has the agent read the folder.
        if (!(error instanceof Failed && error.unexplained) || !kept || heard) throw error;
        kept = false;
        await dropWriter(e);
        e.writer = await openSession(e, signal);
        n -= 1;
        continue;
      } finally {
        e.writing = undefined;
        await queue;
      }
      kept = false;
      const end = answer.end();
      refused = end.refused;
      cut = end.cut;
      if (end.notes.length > 0) e.assumed = end.notes;
      if (!cut && (given > 0 || n > 0 || maybe)) break;
      next = goOnPrompt(cut);
    }
    if (whole && cut) throw new Failed("Your agent's answer stopped in the middle of a file each time, so nothing was changed. Try again, or ask for something smaller.");
    if (written > 0 || held.size > 0) await before();
    for (const [path, text] of held) store(path, text);
    await queue;
    if (unsaved) throw new Failed(NOT_SAVED);
    return { written, refused, cut };
  }

  // ---- Looking it over

  // What Lobby's own check finds, and an id the person already has.
  function checked(e: Entry, report: CheckReport): Problem[] {
    const found: Problem[] = report.findings.filter((f) => f.level === "error").map((f) => ({ by: "check", text: f.message }));
    if (e.app !== undefined && deps.taken(e.app.id)) found.push({ by: "check", text: `You already have an app with its id, ${e.app.id}. It needs another id.` });
    return found;
  }

  // The check, then the app opened unseen. The words are Lobby's, but for a page's own error text.
  async function look(e: Entry, signal: AbortSignal): Promise<Problem[]> {
    step(e, "checking");
    const found = checked(e, await check(e));
    if (e.app === undefined || found.length > 0) return found;
    step(e, "trying");
    const { problems, picture } = await deps.trial(e.app, signal);
    if (signal.aborted) throw new Stopped();
    e.tried = true;
    if (picture !== undefined) {
      await writeFile(join(home(e), PICTURE), picture, { mode: 0o600 }).then(() => { e.picture = e.rev; }, () => undefined);
    }
    return problems.map((text) => ({ by: "trial", text: plain(text, 300) }));
  }

  // The manifest is read again each time, so what is shown is always what the folder holds.
  async function check(e: Entry): Promise<CheckReport> {
    e.files = await filesIn(appDir(e));
    e.rev += 1;
    const report = await checkFolder(appDir(e), deps.limits);
    e.app = report.microapp;
    return report;
  }

  // The second look, by a task that only reads, in a session of its own so it doesn't defend what it wrote. The same
  // session reads again after a fix. Its failing never costs the person the app: the page says it wasn't read through.
  function reader(e: Entry, words: string | undefined, signal: AbortSignal) {
    let session: Session | undefined;
    return {
      async read(before: readonly Problem[]): Promise<{ read: Making["read"]; found: Problem[] }> {
        step(e, "reading");
        let text = "";
        let last = 0;
        const again = session !== undefined;
        try {
          session ??= await openSession(e, signal);
          await turn(session, again ? readAgainPrompt(before.map((p) => p.text)) : readPrompt(words), signal, (piece, part) => {
            if (text.length < MAX_READING) text += part === last ? piece : `\n${piece}`;
            last = part;
          });
        } catch (error) {
          if (error instanceof Stopped) throw error;
          return { read: "failed", found: [...before] };
        }
        const still = readStill(text).flatMap((n) => before[n - 1] ?? []);
        const answer = readFindings(text);
        // No clear answer proves nothing put right, so what was found before still stands.
        if (!answer.clear && still.length === 0) return { read: "unclear", found: [...before] };
        const found = [...new Set(still), ...(answer.clear ? answer.problems : []).map((t): Problem => ({ by: "reader", text: t }))];
        return { read: found.length === 0 ? "clean" : "found", found };
      },
      async close() {
        if (session !== undefined) await closeSession(session);
      },
    };
  }

  // ---- The work, from the person's words to an app that is ready or the reason it isn't

  function step(e: Entry, s: MakingStep): void {
    e.step = s;
    push();
  }

  const hard = (p: Problem) => p.by === "check";

  // `words` is all that was asked for, this time's with it. `onWhole` says the app is what this work makes of it from
  // here on, whatever happens next.
  async function work(e: Entry, prompt: string, first: boolean, fixing: boolean, words: string | undefined, signal: AbortSignal, onWhole: () => void): Promise<void> {
    const second = reader(e, words, signal);
    // Nothing has looked at the files as they are now. Saved before they change, so a crash can't leave them vouched for.
    const changed = async () => {
      Object.assign(e, { read: "no", readBy: undefined, tried: false, picture: undefined });
      await save(e);
    };
    // Everything known of the files as they are: the check, the unseen opening, and the reading once both are clear.
    const see = async (before: Problem[]): Promise<Problem[]> => {
      const seen = await look(e, signal);
      // With no app to open, what was seen and read before is neither confirmed nor put right.
      if (seen.some(hard)) return [...seen, ...before.filter((p) => p.by === "trial" || p.by === "reader")];
      e.open = [...seen, ...before.filter((p) => p.by === "reader")];
      const { read, found } = await second.read(before.filter((p) => p.by === "reader"));
      Object.assign(e, { read, readBy: e.agent });
      return [...seen, ...found];
    };
    try {
      step(e, first ? "writing" : "changing");
      const { written, refused, cut } = await write(e, prompt, !first, signal, async () => {
        e.open = [];
        e.fixed = [];
        await changed();
      }, fixing);
      if (written === 0) {
        if (first) throw new Failed("Your agent answered without the app's files. Try again, or say it another way.");
        if (fixing) throw new Failed("Your agent looked at it again and changed nothing.");
        throw new Failed("Nothing was changed. Say it another way, or say more about what you want.");
      }
      onWhole();
      const left: Problem[] = refused === 0 ? [] : [{ by: "files", text: `${refused === 1 ? "One file" : `${refused} files`} in the agent's answer had a name or a size Lobby doesn't take, so ${refused === 1 ? "it was" : "they were"} left out.` }];
      if (cut) left.push({ by: "files", text: "The agent's answer stopped in the middle of a file each time, so a file may be missing." });
      const before = [...left, ...await see([])];
      e.open = before;
      if (before.length > 0) {
        e.again = true;
        step(e, "fixing");
        // One round: what is still there after it is shown, and the person decides.
        const fix = await write(e, fixPrompt(before.map((p) => p.text)), true, signal, changed, true).catch((error) => {
          if (error instanceof Stopped) throw error;
          return { written: 0 };
        });
        if (fix.written > 0) {
          e.open = await see(before);
          const texts = new Set(e.open.map((p) => p.text));
          e.fixed = before.filter((p) => !texts.has(p.text));
        }
      }
      if (e.app === undefined) throw new Failed(`The app isn't finished: ${e.open[0]?.text ?? "it has no lobby.json."}`);
    } finally {
      await second.close();
    }
  }

  function begin(e: Entry, ask: Ask): void {
    const stop = new AbortController();
    const first = !e.once;
    e.last = ask;
    // The agent chosen now does all of this, though another is chosen meanwhile.
    Object.assign(e, { state: "working", step: first ? "writing" : "changing", since: now(), stop, agent: deps.agent(), reason: undefined, unsent: undefined });
    push();
    // An app isn't tied to who wrote it first.
    const other = e.writer !== undefined && e.writer.agent !== e.agent;
    // The reader is told of every ask, so it doesn't take a change for a fault; one that didn't happen isn't among them.
    const words = first || ask.words === "" ? e.words : e.words === undefined ? ask.words : `${e.words}\n\nThen they asked for this change:\n${ask.words}`;
    e.done = (async () => {
      let state: MakingState = "ready";
      let whole = false;
      try {
        await save(e);
        if (other) await dropWriter(e);
        await writePrivate(home(e), GUIDE, await deps.guide());
        await work(e, ask.prompt ?? (first ? writePrompt(ask.words, e.files.length > 0) : changePrompt(ask.words)), first, ask.prompt !== undefined, words, stop.signal, () => {
          whole = true;
          e.words = words;
        });
      } catch (error) {
        state = error instanceof Stopped ? "stopped" : "failed";
        if (error instanceof Failed) e.reason = error.message;
        else if (!(error instanceof Stopped)) e.reason = NOT_STARTED;
        await dropWriter(e);
        if (e.gone) return;
        // An app whose files are all there can be tried and added: one that was ready before this change, or a new one
        // stopped once it was written. The page says what didn't happen.
        const report = await check(e).catch(() => undefined);
        if (e.app !== undefined && report !== undefined && (!first || (whole && report.ok))) {
          state = "ready";
          e.open = [...checked(e, report), ...e.open.filter((p) => !hard(p))];
          if (!whole && ask.words !== "") e.unsent = ask.words;
          if (error instanceof Stopped) {
            e.reason = !whole ? "You stopped the change. The app is as it was." : e.read === "no" ? "You stopped it before it was read through."
              : "You stopped it before what was found was put right.";
          }
        }
      } finally {
        if (state === "ready") e.once = true;
        Object.assign(e, { state, step: undefined, again: undefined, since: undefined, writing: undefined, stop: undefined });
        const s = e.writer;
        if (s !== undefined) s.idle = setTimeout(() => void (e.writer === s ? dropWriter(e) : closeSession(s)), deps.idleMs ?? WRITER_IDLE_MS);
        if (!e.gone) {
          await save(e);
          // Lobby is quitting: there is nobody to tell.
          if (!closing) push();
        }
      }
    })();
  }

  const working = () => [...entries.values()].some((e) => e.state === "working");

  // The words as they are used, or why they aren't.
  function wordsOf(words: unknown, max: number): { ok: true; words: string } | { ok: false; reason: string } {
    if (typeof words !== "string" || words.trim() === "") return { ok: false, reason: NO_WORDS };
    return [...words].length > max ? { ok: false, reason: TOO_LONG } : { ok: true, words: words.trim() };
  }

  async function stopWork(e: Entry): Promise<void> {
    e.stop?.abort();
    await e.done?.catch(() => undefined);
  }

  return {
    list,

    // What an earlier run left. Work that was under way ended with that run: it is shown as stopped.
    async load() {
      await mkdir(root, { recursive: true, mode: 0o700 });
      for (const name of (await readdir(root)).filter((n) => MAKING.test(n)).slice(0, 1000)) {
        made = Math.max(made, Number(name));
        const kept = await readFile(join(root, name, STATE), "utf8").then(JSON.parse, () => undefined).catch(() => undefined) as Record<string, unknown> | undefined;
        if (kept?.v !== 1) continue;
        const texts = (v: unknown, max: number) => (Array.isArray(v) ? v : []).filter((t): t is string => typeof t === "string").map((t) => plain(t, max)).slice(0, 12);
        const problems = (v: unknown): Problem[] => (Array.isArray(v) ? v : []).filter((p) => ["check", "trial", "reader", "files"].includes(p?.by) && typeof p?.text === "string")
          .map((p) => ({ by: p.by, text: plain(p.text, 300) })).slice(0, 24);
        const e: Entry = { id: name, state: "stopped", agent: isHarnessId(kept.agent) ? kept.agent : "claude-code", files: [],
          assumed: texts(kept.assumed, 200), read: ["no", "clean", "found", "unclear", "failed"].includes(kept.read as string) ? kept.read as Making["read"] : "no",
          open: problems(kept.open), fixed: problems(kept.fixed), rev: 0, once: kept.once === true, tried: kept.tried === true, ...(isHarnessId(kept.readBy) ? { readBy: kept.readBy } : {}) };
        const report = await check(e).catch(() => undefined);
        if (kept.picture === true) e.picture = 0;
        if ((kept.state === "ready" || e.once) && report?.microapp !== undefined) Object.assign(e, { state: "ready", once: true });
        else if (kept.state === "working") e.reason = "Lobby closed while it was being made.";
        else if (kept.state === "failed") Object.assign(e, { state: "failed", ...(typeof kept.reason === "string" ? { reason: plain(kept.reason, 400) } : {}) });
        entries.set(name, e);
      }
      push();
    },

    async start(words) {
      const given = wordsOf(words, MAX_REQUEST);
      if (!given.ok) return given;
      if (closing) return { ok: false, reason: NOT_STARTED };
      if (working()) return { ok: false, reason: BUSY };
      if (entries.size >= MAX_KEPT) return { ok: false, reason: TOO_MANY };
      const id = String(++made);
      const e: Entry = { id, state: "working", agent: deps.agent(), words: given.words, files: [], assumed: [], read: "no", open: [], fixed: [], rev: 0, once: false, tried: false };
      entries.set(id, e);
      try {
        await mkdir(root, { recursive: true, mode: 0o700 });
        await mkdir(join(root, id), { mode: 0o700 });
        await mkdir(join(root, id, APP), { mode: 0o700 });
      } catch {
        entries.delete(id);
        return { ok: false, reason: NOT_SAVED };
      }
      // Deleted, or Lobby quit, while its folder was being made.
      if (e.gone || closing) {
        entries.delete(id);
        await rm(join(root, id), { recursive: true, force: true }).catch(() => undefined);
        return { ok: false, reason: NOT_STARTED };
      }
      begin(e, { words: given.words });
      return { ok: true, id };
    },

    async change(id, words) {
      const e = known(id);
      if (e === undefined) return { ok: false, reason: NONE };
      const given = wordsOf(words, MAX_CHANGE);
      if (!given.ok) return given;
      if (closing) return { ok: false, reason: NOT_STARTED };
      if (working()) return { ok: false, reason: BUSY };
      // Asked again in other words, before there is an app: these are the request now.
      if (!e.once) e.words = given.words;
      begin(e, { words: given.words });
      return { ok: true, id: e.id };
    },

    async fix(id) {
      const e = known(id);
      if (e === undefined) return { ok: false, reason: NONE };
      if (closing) return { ok: false, reason: NOT_STARTED };
      if (working()) return { ok: false, reason: BUSY };
      if (e.open.length === 0) return { ok: false, reason: NOTHING_OPEN };
      begin(e, { words: "", prompt: fixPrompt(e.open.map((p) => p.text)) });
      return { ok: true, id: e.id };
    },

    async retry(id) {
      const e = known(id);
      if (e === undefined) return { ok: false, reason: NONE };
      if (closing) return { ok: false, reason: NOT_STARTED };
      if (working()) return { ok: false, reason: BUSY };
      if (e.last === undefined) return { ok: false, reason: NO_WORDS_LEFT };
      begin(e, e.last);
      return { ok: true, id: e.id };
    },

    async stop(id) {
      const e = known(id);
      if (e !== undefined) await stopWork(e);
    },

    async discard(id) {
      const e = known(id);
      if (e === undefined) return;
      // Gone from the list at once; its folder goes once nothing runs in it.
      e.gone = true;
      entries.delete(e.id);
      push();
      await stopWork(e);
      await dropWriter(e);
      await rm(home(e), { recursive: true, force: true }).catch(() => undefined);
    },

    appOf: (id) => {
      const e = known(id);
      return e?.state === "ready" ? e.app : undefined;
    },
    folderOf: (id) => {
      const e = known(id);
      return e?.state === "ready" && e.app !== undefined ? appDir(e) : undefined;
    },
    iconOf: (id) => {
      const e = known(id);
      return e?.app?.icon === undefined ? undefined : { dir: appDir(e), file: e.app.icon };
    },
    pictureOf: (id) => {
      const e = known(id);
      return e?.picture === undefined ? undefined : join(home(e), PICTURE);
    },

    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },

    async close() {
      closing = true;
      await Promise.all([...entries.values()].map(async (e) => {
        await stopWork(e);
        await dropWriter(e);
      }));
      if (timer !== undefined) clearTimeout(timer);
      forget();
    },
  };
}
