// Drafts: a new folder for the person's agent (decision 17, design 6.3), made when the agent asks for one through the
// Lobby connector's start_microapp_draft. A draft is a folder in Lobby's own drafts/, named by a plain number, holding the
// template and the guide. The person adds it like any other folder: nothing here installs or grants anything. An app
// Lobby itself has made for the person is main/making's (ADR 0104).
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { writePrivate } from "../private-file";

export interface Drafts {
  newFolder(): Promise<{ draft: string; path: string; guide: string }>;   // a draft folder holding the template; the guide's text
}

// Fixed words: they hold no path and no Node error.
const NOT_MADE = "The draft folder could not be made.";
const GUIDE_NAME = "guide.md";
// A plain decimal number of at most nine digits: never a path, never text from outside.
const DRAFT_NAME = /^[1-9][0-9]{0,8}$/;
const MAX_DRAFT = 999_999_999;

export function createDrafts(deps: { dir: string; templateDir: string; guideFile: string }): Drafts {
  const draftsDir = join(deps.dir, "drafts");
  // The highest number this service has made a folder for, so a removed draft's number is never given again while
  // Lobby runs.
  let made = 0;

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

  async function makeFolder(): Promise<{ draft: string; path: string; guide: string }> {
    await mkdir(draftsDir, { recursive: true, mode: 0o700 });
    // The next number, or the one after it when another folder took that name in the meantime.
    let n = Math.max(await highest(), made) + 1;
    let path: string;
    for (;;) {
      if (n > MAX_DRAFT) throw new Error(NOT_MADE);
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

  return { newFolder };
}
