// The one check of a microapp folder someone else wrote, used by import and by `lobby check`. It reads the
// folder's entries and its lobby.json, and opens, runs or loads nothing else. Its limits are handed in (decision 27).
import type { Stats } from "node:fs";
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { ManifestError, parseManifest, permissionsOf, TOOL_NAME, type Microapp } from "./manifest";
import { mixWords } from "./words";
import { tooLarge, tooManyFiles } from "./limit-words";

export type CheckCode = "manifest" | "missing-file" | "link-outside" | "link-loop" | "special-file" | "too-large" | "too-many-files"
  | "local-program" | "host-js-missing" | "unknown-field" | "build-files" | "tool-not-registered" | "tool-not-listed"
  | "sessions-with-acting";
export interface CheckFinding { level: "error" | "warning"; code: CheckCode; message: string }   // message names at most a path inside the folder or the microapp's name
export interface CheckReport { ok: boolean; microapp?: Microapp; findings: CheckFinding[]; files: number; bytes: number }
// What check mode saw: one hidden view each for the page and the widget, whether it finished loading within the wait,
// and the names it registered. Printed by the app as one line of JSON and read by `lobby check --tools`.
export interface PageTools { loaded: boolean; tools: string[] }
export interface CheckModeResult { page?: PageTools; widget?: PageTools }

// The top-level fields parseManifest reads; any other is reported, never refused.
const KNOWN = ["id", "name", "version", "description", "icon", "page", "widget", "permissions", "tools", "uses", "events", "wake", "network", "local", "folders", "sharedSessions", "sessionControls", "service"];
const BUILD = ["package.json", "node_modules", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const SHOWN_KEY = /^[A-Za-z0-9_$-]{1,64}$/;
// A name is the author's text: one with a control, format (bidi) or line-break character could fake another line.
const SHOWN_PATH = /^[^\p{C}\p{Zl}\p{Zp}]+$/u;
const shown = (path: string) => SHOWN_PATH.test(path) ? path : "a file whose name is not shown";

// Every message is fixed words plus paths inside the folder, field names or the microapp's name: never `dir`, a link's
// target or a Node error.
const error = (code: CheckCode, message: string): CheckFinding => ({ level: "error", code, message });
const warning = (code: CheckCode, message: string): CheckFinding => ({ level: "warning", code, message });

export async function checkFolder(dir: string, limits: { maxFiles: number; maxBytes: number }): Promise<CheckReport> {
  let root: string;
  try {
    root = await realpath(dir);
    if (!(await stat(root)).isDirectory()) throw new Error();
    await readdir(root);
  } catch {
    return { ok: false, findings: [error("manifest", "Lobby couldn't read this folder.")], files: 0, bytes: 0 };
  }
  const isInside = (real: string) => real === root || real.startsWith(root + sep);
  const findings: CheckFinding[] = [];

  let json: unknown;
  let microapp: Microapp | undefined;
  const text = await readManifest(root, isInside, limits.maxBytes);
  if (typeof text !== "string") {
    findings.push(error("manifest", MANIFEST_UNREAD[text.unread]));
  } else {
    try {
      json = JSON.parse(text);
    } catch {
      findings.push(error("manifest", "lobby.json isn't valid JSON."));
    }
    if (findings.length === 0) {
      try {
        microapp = parseManifest(json, dir);
      } catch (e) {
        if (!(e instanceof ManifestError)) throw e;
        findings.push(error("manifest", e.message));
      }
    }
  }

  const walk = { files: 0, bytes: 0, folders: 0, stopped: false, build: false };
  const stop = (code: CheckCode, message: string) => {
    findings.push(error(code, message));
    walk.stopped = true;
  };

  // `real` is the folder's real path, `rel` the path the walk reached it by, and `descent` the real paths being walked.
  async function walkFolder(real: string, rel: string, descent: string[]): Promise<void> {
    let names: string[];
    try {
      names = (await readdir(real)).sort();
    } catch {
      findings.push(error("special-file", `Lobby couldn't read ${shown(rel)}.`));
      return;
    }
    for (const name of names) {
      if (walk.stopped) return;
      if (BUILD.includes(name)) walk.build = true;
      const path = join(real, name);
      const inner = rel === "" ? name : `${rel}/${name}`;
      let entry: Stats;
      try {
        entry = await lstat(path);
      } catch {
        findings.push(error("special-file", `Lobby couldn't read ${shown(inner)}.`));
        continue;
      }
      // Only the top-level .git folder is skipped: it is never copied or served. A .git anywhere else, or one that is a link or a file, is checked.
      if (name === ".git" && rel === "" && entry.isDirectory()) continue;
      if (entry.isSymbolicLink()) {
        let target: string;
        try {
          target = await realpath(path);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ELOOP") findings.push(error("link-loop", `A link in this folder leads in a loop: ${shown(inner)}.`));
          else findings.push(error("special-file", `A link in this folder leads nowhere: ${shown(inner)}.`));
          continue;
        }
        if (!isInside(target)) {
          findings.push(error("link-outside", `A link in this folder points outside it: ${shown(inner)}.`));
          continue;
        }
        try {
          entry = await lstat(target);
        } catch {
          findings.push(error("special-file", `A link in this folder leads nowhere: ${shown(inner)}.`));
          continue;
        }
        if (entry.isDirectory() && descent.includes(target)) {
          findings.push(error("link-loop", `A link in this folder leads in a loop: ${shown(inner)}.`));
          continue;
        }
        if (entry.isDirectory()) await enter(target, inner, descent);
        else if (entry.isFile()) countFile(entry.size);
        else findings.push(error("special-file", `A link in this folder points to something that isn't a file or folder: ${shown(inner)}.`));
      } else if (entry.isDirectory()) {
        await enter(path, inner, descent);
      } else if (entry.isFile()) {
        countFile(entry.size);
      } else {
        findings.push(error("special-file", `This folder holds something that isn't a file or folder: ${shown(inner)}.`));
      }
    }
  }

  async function enter(real: string, rel: string, descent: string[]): Promise<void> {
    walk.folders++;
    if (walk.folders > limits.maxFiles) return stop("too-many-files", tooManyFiles(limits.maxFiles));
    await walkFolder(real, rel, [...descent, real]);
  }

  function countFile(size: number): void {
    walk.files++;
    walk.bytes += size;
    if (walk.files > limits.maxFiles) stop("too-many-files", tooManyFiles(limits.maxFiles));
    else if (walk.bytes > limits.maxBytes) stop("too-large", tooLarge(limits.maxBytes));
  }

  await walkFolder(root, "", [root]);
  if (walk.build) findings.push(warning("build-files", "Lobby uses these files as they are and never runs a build. If this app needs one, build it first."));

  if (microapp !== undefined) {
    const named = [microapp.icon, microapp.page, microapp.widget?.file].filter((p): p is string => p !== undefined);
    for (const p of named) {
      if (!(await isPlainFileInside(join(root, ...p.split("/")), isInside))) {
        findings.push(error("missing-file", `lobby.json names ${shown(p)}, but it isn't in this folder.`));
      }
    }
    if (microapp.later?.localProgram !== undefined) findings.push(error("local-program", "This app needs a local program, which Lobby can't run yet."));
    if (microapp.declared?.includes("shared-sessions") && !(await isPlainFileInside(join(root, "host.js"), isInside))) {
      findings.push(error("host-js-missing", "This app uses shared sessions but has no host.js."));
    }
    const mixed = mixWords({ name: SHOWN_PATH.test(microapp.name) ? microapp.name : "this microapp" }, permissionsOf(microapp));
    if (mixed !== undefined) findings.push(warning("sessions-with-acting", mixed));
    for (const key of Object.keys(json as object)) {
      if (KNOWN.includes(key)) continue;
      findings.push(warning("unknown-field", SHOWN_KEY.test(key)
        ? `lobby.json has a field Lobby doesn't use, so it's ignored: ${key}.`
        : "lobby.json has a field Lobby doesn't use, so it's ignored."));
    }
  }

  const report: CheckReport = { ok: !findings.some((f) => f.level === "error"), findings, files: walk.files, bytes: walk.bytes };
  if (microapp !== undefined) report.microapp = microapp;
  return report;
}

// The tools a running page and widget registered, compared with the manifest's. A tool counts as registered when
// either view registered it. A registered name is the page's text: one that is not a valid tool name is never shown.
export function toolFindings(microapp: Microapp, seen: CheckModeResult): CheckFinding[] {
  const views = [seen.page, seen.widget].filter((v): v is PageTools => v !== undefined);
  const registered = new Set(views.flatMap((v) => v.tools));
  const listed = (microapp.tools ?? []).map((t) => t.name);
  const findings: CheckFinding[] = [];
  for (const name of [...registered].sort()) {
    if (listed.includes(name)) continue;
    findings.push(warning("tool-not-listed", TOOL_NAME.test(name)
      ? `The microapp registers a tool its manifest does not list: ${name}.`
      : "The microapp registers a tool its manifest does not list, whose name is not shown."));
  }
  const unloaded = [seen.page?.loaded === false ? "the page" : undefined, seen.widget?.loaded === false ? "the widget" : undefined]
    .filter((v): v is string => v !== undefined);
  const why = unloaded.length === 0 ? "" : ` ${capital(unloaded.join(" and "))} did not finish loading within the wait.`;
  for (const name of listed) {
    if (registered.has(name)) continue;
    findings.push(error("tool-not-registered", `The manifest lists a tool that was never registered: ${name}.${why}`));
  }
  return findings;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// Why a lobby.json was not read, in one short sentence each: they are shown as they are when a folder is added.
const MANIFEST_UNREAD = {
  missing: "There's no lobby.json in this folder.",
  "not-a-file": "The lobby.json here isn't a plain file in the folder.",
  "too-large": "The lobby.json is too large.",
} as const;

// The text of the top lobby.json, read only when its real path is a plain file inside the folder within the byte limit.
async function readManifest(root: string, isInside: (real: string) => boolean, maxBytes: number)
  : Promise<string | { unread: keyof typeof MANIFEST_UNREAD }> {
  let real: string;
  try {
    real = await realpath(join(root, "lobby.json"));
  } catch (error) {
    // Only a name that isn't there is "missing"; a link loop or no access is a lobby.json that can't be read as a file.
    return { unread: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "not-a-file" };
  }
  try {
    if (!isInside(real)) return { unread: "not-a-file" };
    const info = await stat(real);
    if (!info.isFile()) return { unread: "not-a-file" };
    if (info.size > maxBytes) return { unread: "too-large" };
    return await readFile(real, "utf8");
  } catch {
    return { unread: "not-a-file" };
  }
}

async function isPlainFileInside(path: string, isInside: (real: string) => boolean): Promise<boolean> {
  try {
    const real = await realpath(path);
    return isInside(real) && (await stat(real)).isFile();
  } catch {
    return false;
  }
}
