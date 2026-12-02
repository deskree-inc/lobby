// Importing a microapp from a public git address (Task 42). The address is checked by hand, and git is the
// system's own program, started with execFile and never through a command interpreter.
//
// Every option below was read from the installed git's own help pages, printed with `MANPAGER=cat git help <page>`,
// of `git version 2.50.1 (Apple Git-155)`, and tried against that git:
//   one commit, no tags     `clone --depth 1 --no-tags` (git help clone: --depth "Implies --single-branch"; --no-tags).
//   no submodules           no `--recurse-submodules` (git help clone: submodules are cloned only when it is given),
//                           and `submodule.recurse` does not reach clone (git help config: "clone and ls-files are not
//                           supported"); no settings file that could set either is read (below).
//   https only              GIT_ALLOW_PROTOCOL=https (git help git: as if protocol.allow is never and each listed
//                           protocol always, "overriding any existing configuration"). The other way, -c protocol.allow
//                           and -c protocol.https.allow (git help config), is not used: the variable overrides both.
//   no hook                 -c core.hooksPath=/dev/null (git help config: "disable all hooks entirely").
//   links as plain files    -c core.symlinks=false (git help config: "checked out as small plain files that contain
//                           the link text").
//   no filter               --attr-source=<the empty tree> (git help git: "Read gitattributes from <tree-ish> instead
//                           of the worktree"), so no file is given a filter, a large-file one included. The empty
//                           tree's name is what `git hash-object -t tree /dev/null` prints. A SHA-256 repository's
//                           empty tree has another name, and git then stops with "bad --attr-source" (tried), so such
//                           a repository is not cloned. `attr.tree` (git help config) is not used: tried, a name that
//                           does not resolve is ignored and the repository's .gitattributes is read. No settings file
//                           that could define a filter is read either (below).
//   no system or personal settings   GIT_CONFIG_NOSYSTEM=1 and GIT_CONFIG_GLOBAL=/dev/null (git help git).
//                           GIT_CONFIG_SYSTEM=/dev/null is not used: tried, this git still read the settings file its
//                           Xcode copy ships, which sets credential.helper; with GIT_CONFIG_NOSYSTEM=1 it did not.
//   no prompt, no saved password   GIT_TERMINAL_PROMPT=0 (git help git: "will not prompt on the terminal") and
//                           -c credential.interactive=false (git help config: "To avoid the possibility of user
//                           interactivity"); no credential.helper is set, since no settings file is read.
//   time limit              execFile's `timeout`, with `killSignal: "SIGKILL"`.
// Every GIT_ variable of the environment handed in is dropped first, so none (a template folder, settings passed in
// the environment, an ssh command, an askpass program) loosens a rule; and a -c setting outranks a setting passed in
// the environment (git help config, GIT_CONFIG_COUNT: "overridden by any explicit options passed via git -c").
import { execFile } from "node:child_process";
import { lstat, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Source } from "./installed";
import { isAllowedDomain } from "./manifest";

export interface GitRunner { clone(url: string, dir: string): Promise<{ commit: string }> }

// Every sentence is fixed words: none holds the address, a path or git's output.
const NOT_ADDRESS = "A git address must start with https:// and name a repository.";
const HYPHEN = "A git address cannot start with a hyphen.";
const BLANK = "A git address cannot hold a space, a line break or a control character.";
const SIGNED_IN = "A git address cannot hold a user name or a password.";
const PORT = "A git address cannot name a port.";
const HOST = "A git address must name a public host, not an IP address or a local name.";
const NOT_CLONED = "The repository could not be cloned.";
const TOO_LONG = "The repository took too long to clone.";
const NO_COMMIT = "The cloned commit could not be read.";
const SUBFOLDER = "A subfolder must be a relative path of plain folder names inside the repository.";
const NO_MANIFEST = "There is no lobby.json in that folder of the repository.";

// From `git hash-object -t tree /dev/null`: the empty tree of a SHA-1 repository.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const SETTINGS = [`--attr-source=${EMPTY_TREE}`, "-c", "core.hooksPath=/dev/null", "-c", "core.symlinks=false",
  "-c", "credential.interactive=false"];
const ENV = { GIT_ALLOW_PROTOCOL: "https", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Thrown with one of the sentences above, so a caller can tell them from any other error.
class GitError extends Error {}

export function checkGitUrl(url: string): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof url !== "string") return { ok: false, reason: NOT_ADDRESS };
  if (url.startsWith("-")) return { ok: false, reason: HYPHEN };
  // The URL parser drops these, so git would be handed other text than the text checked.
  if (/[\s\p{Cc}]/u.test(url)) return { ok: false, reason: BLANK };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: NOT_ADDRESS };
  }
  if (parsed.protocol !== "https:" || parsed.pathname === "/" || parsed.pathname === "") return { ok: false, reason: NOT_ADDRESS };
  if (parsed.username !== "" || parsed.password !== "") return { ok: false, reason: SIGNED_IN };
  // The parser leaves the port empty for 443, the https default.
  if (parsed.port !== "") return { ok: false, reason: PORT };
  if (!isAllowedDomain(parsed.hostname)) return { ok: false, reason: HOST };
  return { ok: true, url: parsed };
}

export function systemGit(opts: { program: string; timeoutMs: number; env: NodeJS.ProcessEnv }): GitRunner {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(opts.env)) {
    if (!name.startsWith("GIT_")) env[name] = value;
  }
  Object.assign(env, ENV);

  // Resolves with git's output when it exits 0. A run that fails or is stopped settles when git itself exits, not
  // when its output closes, which a helper git started may hold open after git is gone.
  function run(args: string[], failure: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(opts.program, [...SETTINGS, ...args], { env, timeout: opts.timeoutMs, killSignal: "SIGKILL" },
        (error, stdout) => {
          if (error === null) resolve(String(stdout));
          else reject(new GitError(child.killed ? TOO_LONG : failure));
        });
      child.on("exit", (code) => {
        if (code !== 0) reject(new GitError(child.killed ? TOO_LONG : failure));
      });
    });
  }

  return {
    async clone(url, dir) {
      await run(["clone", "--depth", "1", "--no-tags", "--", url, dir], NOT_CLONED);
      const out = await run([`--git-dir=${join(dir, ".git")}`, "rev-parse", "--verify", "HEAD"], NO_COMMIT);
      const commit = out.endsWith("\n") ? out.slice(0, -1) : out;
      if (!COMMIT.test(commit)) throw new GitError(NO_COMMIT);
      return { commit };
    },
  };
}

// The clone is made in a folder of its own inside tempDir. What comes back is a folder directly inside tempDir
// holding only the microapp: the clone itself, or the subfolder moved out of it with the rest removed. On any
// failure nothing it made is left in tempDir. It does not check the address: its callers do.
export async function fetchFromGit(git: GitRunner, url: string, subfolder: string | undefined, tempDir: string): Promise<{ dir: string; source: Source }> {
  if (subfolder !== undefined && !plainSubfolder(subfolder)) throw new GitError(SUBFOLDER);
  const clone = await mkdtemp(join(tempDir, "git-"));
  let moved: string | undefined;
  try {
    const { commit } = await git.clone(url, clone);
    let dir = clone;
    if (subfolder !== undefined) {
      // Each step a real folder, never a link.
      for (const name of subfolder.split("/")) {
        dir = join(dir, name);
        if (!(await isKind(dir, "folder"))) throw new GitError(NO_MANIFEST);
      }
    }
    if (!(await isKind(join(dir, "lobby.json"), "file"))) throw new GitError(NO_MANIFEST);
    if (subfolder !== undefined) {
      moved = await mkdtemp(join(tempDir, "git-"));
      await rename(dir, moved);
      await rm(clone, { recursive: true, force: true });
      dir = moved;
    }
    return { dir, source: { kind: "git", url, commit, ...(subfolder === undefined ? {} : { subfolder }) } };
  } catch (e) {
    await rm(clone, { recursive: true, force: true }).catch(() => undefined);
    if (moved !== undefined) await rm(moved, { recursive: true, force: true }).catch(() => undefined);
    throw e instanceof GitError ? e : new GitError(NOT_CLONED);
  }
}

// A relative POSIX path of plain folder names: not empty, no `.` or `..`, no leading `/`, no backslash, no NUL.
function plainSubfolder(path: string): boolean {
  return typeof path === "string" && path !== "" && !path.includes("\\") && !path.includes("\0")
    && path.split("/").every((name) => name !== "" && name !== "." && name !== "..");
}

async function isKind(path: string, kind: "file" | "folder"): Promise<boolean> {
  try {
    const found = await lstat(path);
    return kind === "file" ? found.isFile() : found.isDirectory();
  } catch {
    return false;
  }
}
