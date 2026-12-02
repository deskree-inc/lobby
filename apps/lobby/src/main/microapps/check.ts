// The one check of a microapp folder someone else wrote, used by import and by `lobby check`. It reads the
// folder's entries and its lobby.json, and opens, runs or loads nothing else. Its limits are handed in (decision 27).
import type { Stats } from "node:fs";
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { ManifestError, parseManifest, type Microapp } from "./manifest";

export type CheckCode = "manifest" | "missing-file" | "link-outside" | "link-loop" | "special-file" | "too-large" | "too-many-files"
  | "local-program" | "shared-sessions-later" | "unknown-field" | "build-files";
export interface CheckFinding { level: "error" | "warning"; code: CheckCode; message: string }   // message names at most a path inside the folder
export interface CheckReport { ok: boolean; microapp?: Microapp; findings: CheckFinding[]; files: number; bytes: number }

// The top-level fields parseManifest reads; any other is reported, never refused.
const KNOWN = ["id", "name", "version", "description", "icon", "page", "widget", "permissions", "tools", "uses", "network", "folders", "sharedSessions", "service"];
const BUILD = ["package.json", "node_modules", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const SHOWN_KEY = /^[A-Za-z0-9_$-]{1,64}$/;
// A name is the author's text: one with a control, format (bidi) or line-break character could fake another line.
const SHOWN_PATH = /^[^\p{C}\p{Zl}\p{Zp}]+$/u;
const shown = (path: string) => SHOWN_PATH.test(path) ? path : "a file whose name is not shown";

// Every message is fixed words plus paths inside the folder or field names: never `dir`, a link's target or a Node error.
const error = (code: CheckCode, message: string): CheckFinding => ({ level: "error", code, message });
const warning = (code: CheckCode, message: string): CheckFinding => ({ level: "warning", code, message });

export async function checkFolder(dir: string, limits: { maxFiles: number; maxBytes: number }): Promise<CheckReport> {
  let root: string;
  try {
    root = await realpath(dir);
    if (!(await stat(root)).isDirectory()) throw new Error();
    await readdir(root);
  } catch {
    return { ok: false, findings: [error("manifest", "The folder cannot be read.")], files: 0, bytes: 0 };
  }
  const isInside = (real: string) => real === root || real.startsWith(root + sep);
  const findings: CheckFinding[] = [];

  let json: unknown;
  let microapp: Microapp | undefined;
  const text = await readManifest(root, isInside, limits.maxBytes);
  if (text === undefined) {
    findings.push(error("manifest", "The lobby.json is missing, is not a plain file inside the folder, or is larger than the limit."));
  } else {
    try {
      json = JSON.parse(text);
    } catch {
      findings.push(error("manifest", "The lobby.json is not valid JSON."));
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
      findings.push(error("special-file", `A folder cannot be read: ${shown(rel)}.`));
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
        findings.push(error("special-file", `An entry cannot be read: ${shown(inner)}.`));
        continue;
      }
      // Only the top-level .git folder is skipped: it is never copied or served. A .git anywhere else, or one that is a link or a file, is checked.
      if (name === ".git" && rel === "" && entry.isDirectory()) continue;
      if (entry.isSymbolicLink()) {
        let target: string;
        try {
          target = await realpath(path);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ELOOP") findings.push(error("link-loop", `A link leads round in a loop: ${shown(inner)}.`));
          else findings.push(error("special-file", `A link leads nowhere: ${shown(inner)}.`));
          continue;
        }
        if (!isInside(target)) {
          findings.push(error("link-outside", `A link leads outside the folder: ${shown(inner)}.`));
          continue;
        }
        try {
          entry = await lstat(target);
        } catch {
          findings.push(error("special-file", `A link leads nowhere: ${shown(inner)}.`));
          continue;
        }
        if (entry.isDirectory() && descent.includes(target)) {
          findings.push(error("link-loop", `A link leads round in a loop: ${shown(inner)}.`));
          continue;
        }
        if (entry.isDirectory()) await enter(target, inner, descent);
        else if (entry.isFile()) countFile(entry.size);
        else findings.push(error("special-file", `A link leads to something that is not a plain file or a folder: ${shown(inner)}.`));
      } else if (entry.isDirectory()) {
        await enter(path, inner, descent);
      } else if (entry.isFile()) {
        countFile(entry.size);
      } else {
        findings.push(error("special-file", `This is not a plain file, a folder or a link inside the folder: ${shown(inner)}.`));
      }
    }
  }

  async function enter(real: string, rel: string, descent: string[]): Promise<void> {
    walk.folders++;
    if (walk.folders > limits.maxFiles) return stop("too-many-files", "The folder holds more files than the limit allows.");
    await walkFolder(real, rel, [...descent, real]);
  }

  function countFile(size: number): void {
    walk.files++;
    walk.bytes += size;
    if (walk.files > limits.maxFiles) stop("too-many-files", "The folder holds more files than the limit allows.");
    else if (walk.bytes > limits.maxBytes) stop("too-large", "The folder holds more bytes than the limit allows.");
  }

  await walkFolder(root, "", [root]);
  if (walk.build) findings.push(warning("build-files", "The folder holds a package.json, node_modules or a lock file. Lobby never runs a build: the files here are used as they are."));

  if (microapp !== undefined) {
    const named = [microapp.icon, microapp.page, microapp.widget?.file].filter((p): p is string => p !== undefined);
    for (const p of named) {
      if (!(await isPlainFileInside(join(root, ...p.split("/")), isInside))) {
        findings.push(error("missing-file", `A file the manifest names is not a plain file inside the folder: ${shown(p)}.`));
      }
    }
    if (microapp.later?.localProgram !== undefined) findings.push(error("local-program", "This microapp has a local program, which Lobby cannot run yet."));
    if (microapp.later?.sharedSessions) findings.push(warning("shared-sessions-later", "This microapp uses shared sessions, which arrive in a later version."));
    for (const key of Object.keys(json as object)) {
      if (KNOWN.includes(key)) continue;
      findings.push(warning("unknown-field", SHOWN_KEY.test(key)
        ? `The manifest has a field Lobby does not know: ${key}.`
        : "The manifest has a field Lobby does not know, whose name is not shown."));
    }
  }

  const report: CheckReport = { ok: !findings.some((f) => f.level === "error"), findings, files: walk.files, bytes: walk.bytes };
  if (microapp !== undefined) report.microapp = microapp;
  return report;
}

// The text of the top lobby.json, read only when its real path is a plain file inside the folder within the byte limit.
async function readManifest(root: string, isInside: (real: string) => boolean, maxBytes: number): Promise<string | undefined> {
  try {
    const real = await realpath(join(root, "lobby.json"));
    if (!isInside(real)) return undefined;
    const info = await stat(real);
    if (!info.isFile() || info.size > maxBytes) return undefined;
    return await readFile(real, "utf8");
  } catch {
    return undefined;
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
