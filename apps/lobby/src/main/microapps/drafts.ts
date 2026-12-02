// Drafts: a new folder for the person's agent (decision 17, design 6.3). A draft is a folder in Lobby's own
// drafts/, named by a plain number, holding the template and the guide. Lobby's drafting task is one acting turn on
// Claude Code in that folder and nowhere else, and every write it makes is asked in the task view. A finished draft
// is staged like a dropped folder: nothing here installs or grants anything. The person's description goes only to
// the harness, in the one prompt: nothing here writes, logs or keeps it.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { TaskEvent } from "../connectors/types";
import { writePrivate } from "../private-file";
import type { TaskService } from "../tasks/service";
import type { Importer, Staged } from "./importer";

export interface Drafts {
  newFolder(): Promise<{ draft: string; path: string; guide: string }>;   // a draft folder holding the template; the guide's text
  start(description: string): Promise<{ ok: true; draft: string; sessionId: string } | { ok: false; reason: string }>;
  stage(draft: string): Promise<Staged>;                                 // stageFolder(<draft folder>, { kind: "draft", draft })
  discard(draft: string): Promise<void>;
}

// Every sentence is fixed words: none holds a path, the description or a Node error.
const NO_DESCRIPTION = "Say what the microapp should do.";
const NOT_STARTED = "The drafting task could not start.";
const NOT_MADE = "The draft folder could not be made.";
const NOT_A_DRAFT = "There is no draft with that name.";
const RUNNING = "The drafting task is still running. Stage the draft once it has finished.";
const PROMPT = "Read guide.md in this folder: it says how a Lobby microapp is made. Then turn this folder into a microapp "
  + "that does what the person described below. Do nothing but read and write files in this folder.\nWhat the person described:";
const TITLE = "New microapp";
const GUIDE_NAME = "guide.md";
// A plain decimal number of at most nine digits: never a path, never text from outside.
const DRAFT_NAME = /^[1-9][0-9]{0,8}$/;
const MAX_DRAFT = 999_999_999;

// One drafting task, from its start until its session is closed. Never the description.
type Run = {
  session?: string;
  taskId?: string;
  closed?: Promise<void>;   // set once: its session is being closed, or none will be opened
};

export function createDrafts(deps: { dir: string; tasks: TaskService; importer: Importer; templateDir: string; guideFile: string }): Drafts {
  const { tasks, importer } = deps;
  const draftsDir = join(deps.dir, "drafts");
  // The drafts whose task has not finished, by name, in memory only.
  const runs = new Map<string, Run>();
  // Done events of a turn whose prompt has not resolved yet, held only while a start waits for its task's id.
  let prompting = 0;
  const early = new Set<string>();
  // The highest number this service has made a folder for, so a discarded draft's number is never given again while
  // Lobby runs.
  let made = 0;

  // Each session is closed once, whichever of done or discard comes first; a second caller waits for the same close.
  // The draft is finished from the moment this is called.
  function close(draft: string, run: Run): Promise<void> {
    if (runs.get(draft) === run) runs.delete(draft);
    const session = run.session;
    run.closed ??= session === undefined ? Promise.resolve() : tasks.closeSession(session).catch(() => undefined);
    return run.closed;
  }

  tasks.onTaskEvent((taskId: string, e: TaskEvent) => {
    if (e.type !== "done") return;
    const found = [...runs].find(([, r]) => r.taskId === taskId);
    if (found) void close(...found);
    else if (prompting > 0) early.add(taskId);
  });

  // A name this service accepts: a plain number naming a real folder directly in drafts/, not a link.
  async function isDraft(draft: unknown): Promise<boolean> {
    if (typeof draft !== "string" || !DRAFT_NAME.test(draft)) return false;
    try {
      return (await lstat(join(draftsDir, draft))).isDirectory();
    } catch {
      return false;
    }
  }

  // The highest plain-number name in drafts/, or 0.
  async function highest(): Promise<number> {
    const names = await readdir(draftsDir);
    return names.filter((n) => DRAFT_NAME.test(n)).reduce((max, n) => Math.max(max, Number(n)), 0);
  }

  // Every plain file of from, copied into to through writePrivate; a folder at any depth is made 0700. A link or
  // anything else that is not a file or a folder is not copied.
  async function copyTemplate(from: string, to: string): Promise<void> {
    for (const entry of await readdir(from, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        await mkdir(join(to, entry.name), { mode: 0o700 });
        await copyTemplate(join(from, entry.name), join(to, entry.name));
      } else if (entry.isFile()) {
        await writePrivate(to, entry.name, await readFile(join(from, entry.name), "utf8"));
      }
    }
  }

  // A review that is not the importer's: its refusal is fixed words, and a refused name is not echoed back.
  function refused(draft: string, refusal: string): Staged {
    return { token: randomBytes(32).toString("hex"), id: "", name: "", version: "", description: "",
      source: { kind: "draft", draft }, heading: "", asks: [], findings: [], refusal };
  }

  async function makeFolder(): Promise<{ draft: string; path: string; guide: string }> {
    await mkdir(draftsDir, { recursive: true, mode: 0o700 });
    // The next number, or the one after it when another folder took that name in the meantime.
    let n = Math.max(await highest(), made) + 1;
    let path: string;
    for (;;) {
      if (n > MAX_DRAFT) throw new Error(NOT_STARTED);
      path = join(draftsDir, String(n));
      try {
        await mkdir(path, { mode: 0o700 });
        made = Math.max(made, n);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        n += 1;
      }
    }
    try {
      await copyTemplate(deps.templateDir, path);
      const guide = await readFile(deps.guideFile, "utf8");
      await writePrivate(path, GUIDE_NAME, guide);
      return { draft: String(n), path, guide };
    } catch (e) {
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
  }

  // Every failure is one sentence of Lobby's own: never a Node error, its code or a path.
  async function newFolder(): Promise<{ draft: string; path: string; guide: string }> {
    try {
      return await makeFolder();
    } catch {
      throw new Error(NOT_MADE);
    }
  }

  return {
    newFolder,

    async start(description) {
      if (typeof description !== "string" || description.trim() === "") return { ok: false, reason: NO_DESCRIPTION };
      let made: { draft: string; path: string };
      try {
        made = await newFolder();
      } catch {
        return { ok: false, reason: NOT_STARTED };
      }
      const { draft, path } = made;
      // Listed before the session opens, so stage refuses it and discard reaches it from here on.
      const run: Run = {};
      runs.set(draft, run);
      prompting += 1;
      try {
        // The person's own task: no startedBy, so its asks are shown as the person's, and none of Lobby's tools.
        const session = await tasks.openSession("claude-code", { cwd: path, mode: "acting", title: TITLE });
        // Discarded while the session was opening: that close never saw this session, so it is closed here.
        if (run.closed !== undefined) {
          await tasks.closeSession(session).catch(() => undefined);
          throw new Error(NOT_STARTED);
        }
        run.session = session;
        const taskId = await tasks.prompt(session, `${PROMPT}\n${description}`);
        run.taskId = taskId;
        if (early.delete(taskId)) void close(draft, run);
        return { ok: true, draft, sessionId: session };
      } catch {
        // A discard removed the folder already, and its number may name a newer draft by now.
        const discarded = run.closed !== undefined;
        await close(draft, run);
        if (!discarded) await rm(path, { recursive: true, force: true }).catch(() => undefined);
        return { ok: false, reason: NOT_STARTED };
      } finally {
        prompting -= 1;
        if (prompting === 0) early.clear();
      }
    },

    async stage(draft) {
      if (!(await isDraft(draft))) return refused("", NOT_A_DRAFT);
      if (runs.has(draft)) return refused(draft, RUNNING);
      return importer.stageFolder(join(draftsDir, draft), { kind: "draft", draft });
    },

    async discard(draft) {
      if (!(await isDraft(draft))) return;
      const run = runs.get(draft);
      if (run !== undefined) {
        // Cancelled first, so the turn has ended before its folder goes; its done closes the session too.
        if (run.taskId !== undefined && run.closed === undefined) await tasks.cancelTask(run.taskId).catch(() => undefined);
        await close(draft, run);
      }
      await rm(join(draftsDir, draft), { recursive: true, force: true });
    },
  };
}
