// Importing a microapp from a git address (Task 42): a public one, or a private https://github.com/<owner>/<repo>
// through the person's own gh login when they turned it on (issue #320). The address is checked by hand, and git is
// the system's own program, started with execFile and never through a command interpreter.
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
//                           interactivity"); no credential.helper is set, since no settings file is read, apart from
//                           the GitHub login's, below.
//   time limit              execFile's `timeout`, with `killSignal: "SIGKILL"`.
//   a public host only      before git starts, the host is looked up (`dns.lookup(host, { all: true })` unless a
//                           lookup is handed in) and the clone is refused unless every address it gives is global
//                           unicast (`isGlobalUnicast`, the network guard's rule); then -c http.curloptResolve=
//                           <host>:443:<address> (git help config: "used first by libcurl"), an IPv6 address in
//                           brackets, pins git to the address checked, so a second lookup cannot answer otherwise;
//                           and -c http.followRedirects=false (git help config: "treat all redirects as errors"), so
//                           no redirect reaches a host nobody checked. Behind a proxy the proxy's own answer is not seen.
//                           git is handed `https://<host><path>` rebuilt from the parsed address, never the text it
//                           was given, and the clone is refused before git starts when that text names its host
//                           otherwise (a percent-escape, a non-ASCII letter, a capital) or holds user info, a port
//                           other than 443, a query or a fragment, so git and the URL parser cannot read two hosts.
//   no file of the person's home   HOME and XDG_CONFIG_HOME are a new empty folder (mode 0700) made beside the clone
//                           for each clone and removed after it, and NETRC is dropped: tried, git's https transport
//                           otherwise reads ~/.netrc and sends its login to a host that answers 401. The personal
//                           attributes file is not read either.
//   the person's GitHub login   only when the caller hands in { use: true }, the host parsed is exactly github.com and
//                           the path is exactly /<owner>/<repo>: -c credential.https://github.com.helper=!HOME='<home>'
//                           XDG_CONFIG_HOME='<theirs, or empty>' '<gh>' auth git-credential, on the clone run only
//                           (git help gitcredentials: credential.<URL>.* applies where "<URL> matches the context"; a
//                           helper string beginning with "!" "is considered a shell snippet, and everything after the
//                           "!" becomes the command", which gets an "operation" argument appended, get, store or erase,
//                           and "is executed by the shell"). This is the one place git runs a shell: the home and gh's
//                           path, and the person's XDG_CONFIG_HOME, are each wrapped in single quotes, and the login is
//                           not used when one is not an absolute path or holds a ' or a control character. git's own HOME and XDG_CONFIG_HOME stay
//                           the empty folder above; gh gets the person's, so it finds the login gh auth login kept, in
//                           the keychain or in its own config folder (tried: under an empty XDG_CONFIG_HOME gh finds
//                           none). Every GH_ and GITHUB_ variable is dropped from that run, so a token or a config folder
//                           in Lobby's environment never stands in for that login. Lobby never reads the token: git asks
//                           gh for it and sends it, to the pinned address, with redirects off.
// Every GIT_ variable of the environment handed in is dropped first, so none (a template folder, settings passed in
// the environment, an ssh command, an askpass program) loosens a rule, and so are SSH_ASKPASS and SSH_ASKPASS_REQUIRE,
// which name a password program git runs without credential.interactive=false (tried); and a -c setting outranks a
// setting passed in the environment (git help config, GIT_CONFIG_COUNT: "overridden by any explicit options passed via
// git -c").
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { isGlobalUnicast } from "../host/network-guard";
import type { Source } from "./installed";
import { isAllowedDomain } from "./manifest";

export interface GitRunner { clone(url: string, dir: string): Promise<{ commit: string }> }

// Every sentence is fixed words: none holds the address, a path or git's output.
const NOT_ADDRESS = "Use a repository's https:// address, like https://github.com/someone/sketch.";
const HYPHEN = "Start the address with https://.";
const BLANK = "Take the spaces out of the address.";
const SIGNED_IN = "Take the user name and password out of the address.";
const PORT = "Take the port out of the address.";
const HOST = "Use a public address, not localhost or an IP address.";
const NO_HOST = "Lobby couldn't reach this address. Check it, and your connection.";
const NOT_CLONED = "Lobby couldn't find this repository. Check the address, and that it's public.";
const TOO_LONG = "Fetching took too long. Try again.";
const NO_COMMIT = "Lobby couldn't read this repository.";
const SUBFOLDER = "Use folder names inside the repository, like apps/sketch.";
const NO_MANIFEST = "This repository has no lobby.json at the top. If the app is in a folder, add it as the subfolder.";
const NO_MANIFEST_IN = "There's no lobby.json in that subfolder.";
// No git program: Windows ships none, and the PATH a program started from the Start menu gets may not name it.
export const NO_GIT = "Lobby needs Git to fetch apps from a repository. Install Git from git-scm.com, then try again.";
// A git older than 2.37, which has no http.curloptResolve (so the checked address could not be pinned).
export const OLD_GIT = "Lobby needs Git 2.37 or newer to fetch apps from a repository. Update Git from git-scm.com, then try again.";
// A failed clone of a github.com/<owner>/<repo> address the login could reach, by the login's state.
const LOGIN_OFF = "Lobby couldn't find this repository. Check the address. If it's private, turn on Use my GitHub login in Settings → Microapps.";
const NO_GH = "Lobby couldn't find this repository. Check the address. If it's private, install GitHub's gh command and sign in with gh auth login.";
const GH_TRIED = "Lobby couldn't find this repository. Check the address. If it's private, sign in with gh auth login as someone who can read it.";

// The one host the person's GitHub login reaches, and the one shape of path: /<owner>/<repo>, a .git ending allowed.
const GITHUB = "github.com";
const GITHUB_REPO = /^\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/;
// A path that can sit inside single quotes in the helper's shell line.
const quotable = (path: string) => isAbsolute(path) && !/['\p{Cc}]/u.test(path);

// From `git hash-object -t tree /dev/null`: the empty tree of a SHA-1 repository.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.symlinks=false",
  "-c", "credential.interactive=false", "-c", "http.followRedirects=false"];
const SETTINGS = [`--attr-source=${EMPTY_TREE}`, ...SAFE];
// Git 2.37 to 2.40 have no --attr-source (it came in 2.41; Git for Windows 2.40 says "unknown option"). There the clone
// is made with --no-checkout, $GIT_DIR/info/attributes, which outranks every .gitattributes in the tree (git help
// gitattributes: it "has the highest precedence"), unsets every attribute that changes a file's bytes on the way out,
// and only then are the files written, by `reset --hard`, which runs no hook.
const NO_ATTRIBUTES = "* -filter -ident -text -working-tree-encoding !eol\n";
const versionOf = (out: string): [number, number] | undefined => {
  const m = /git version (\d+)\.(\d+)/.exec(out);
  return m === null ? undefined : [Number(m[1]), Number(m[2])];
};
const before = (v: [number, number], major: number, minor: number) => v[0] < major || (v[0] === major && v[1] < minor);
const ENV = { GIT_ALLOW_PROTOCOL: "https", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
const DROPPED = ["NETRC", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE"];
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Thrown with one of the sentences above, so a caller can tell them from any other error.
// Its message is one of the sentences above, so it can be shown as it is.
export class GitError extends Error {}
// git refused --attr-source: it is older than 2.41. Caught in clone, never shown.
class OlderGit extends GitError {
  constructor() { super(NOT_CLONED); }
}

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
  // systemGit hands git only the host and the path, so an address with more is refused here rather than cut short.
  if (url.includes("?") || url.includes("#")) return { ok: false, reason: NOT_ADDRESS };
  if (parsed.username !== "" || parsed.password !== "") return { ok: false, reason: SIGNED_IN };
  // The parser leaves the port empty for 443, the https default.
  if (parsed.port !== "") return { ok: false, reason: PORT };
  if (!isAllowedDomain(parsed.hostname)) return { ok: false, reason: HOST };
  return { ok: true, url: parsed };
}

// Whether a clone may use the person's GitHub login: off, or on with the home and the way to find gh that gh is
// started with. gh() gives an absolute path, or null when gh is not found.
export type GitHubLogin = { use: false } | { use: true; home: string; gh(): Promise<string | null> };

// program is git's name or path, or a way to find it at each clone that gives null when there is none.
export function systemGit(opts: { program: string | (() => Promise<string | null>); timeoutMs: number; env: NodeJS.ProcessEnv;
  lookup?: (host: string) => Promise<string[]>; github?: GitHubLogin }): GitRunner {
  const addressesOf = opts.lookup ?? (async (host: string) => (await lookup(host, { all: true })).map((a) => a.address));
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(opts.env)) {
    if (!name.startsWith("GIT_") && !DROPPED.includes(name)) env[name] = value;
  }
  Object.assign(env, ENV);
  // The clone run that uses the login: no GH_ or GITHUB_ variable reaches git, so none reaches gh.
  const loginEnv: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith("GH_") && !name.startsWith("GITHUB_")) loginEnv[name] = value;
  }

  // Resolves with git's output when it exits 0. At the time limit execFile kills git and closes its output, so a
  // helper git started that holds the output open does not keep the run from settling.
  function run(program: string, args: string[], home: string, failure: string, given = env): Promise<string> {
    return new Promise((resolve, reject) => {
      let child: ReturnType<typeof execFile>;
      try {
        child = execFile(program, args, { env: { ...given, HOME: home, XDG_CONFIG_HOME: home }, timeout: opts.timeoutMs, killSignal: "SIGKILL" }, (error, stdout, stderr) => {
          if (error === null) resolve(String(stdout));
          else if ((error as NodeJS.ErrnoException).code === "ENOENT") reject(new GitError(NO_GIT));
          // A git older than 2.41 stops at once on --attr-source; only that is told apart, never shown.
          else if (!child.killed && /unknown option.*attr-source/.test(String(stderr))) reject(new OlderGit());
          else reject(new GitError(child.killed ? TOO_LONG : failure));
        });
      } catch {
        // Thrown at once for an argument holding a NUL, with the argument in its message.
        reject(new GitError(failure));
      }
    });
  }

  // For an https address, the address rebuilt from its checked parts and -c http.curloptResolve pinning its host to
  // an address checked to be global unicast. Any other address is refused by git's transport rule, so it is handed on
  // as it is; text the URL parser cannot read is refused here. github says whether the parsed host is exactly
  // github.com and the path exactly /<owner>/<repo>, the one address the person's GitHub login may reach.
  async function prepare(url: string): Promise<{ url: string; pin: string[]; github: boolean }> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new GitError(NOT_ADDRESS);
    }
    if (parsed.protocol !== "https:") return { url, pin: [], github: false };
    // The host as written, up to the path, with a :443 the parser leaves out allowed.
    const written = /^https:\/\/([^/?#\\]*)/.exec(url)?.[1];
    const host = written?.endsWith(":443") ? written.slice(0, -":443".length) : written;
    if (host !== parsed.hostname || parsed.username !== "" || parsed.password !== "" || parsed.port !== ""
      || parsed.search !== "" || parsed.hash !== "" || url.includes("?") || url.includes("#")) {
      throw new GitError(NOT_ADDRESS);
    }
    let addresses: string[];
    try {
      addresses = await addressesOf(parsed.hostname);
    } catch {
      throw new GitError(NO_HOST);
    }
    if (addresses.length === 0 || !addresses.every(isGlobalUnicast)) throw new GitError(HOST);
    const address = isIP(addresses[0]!) === 6 ? `[${addresses[0]}]` : addresses[0]!;
    return { url: `https://${parsed.hostname}${parsed.pathname}`, pin: ["-c", `http.curloptResolve=${parsed.hostname}:443:${address}`],
      github: parsed.hostname === GITHUB && GITHUB_REPO.test(parsed.pathname) };
  }

  // For an address the login may reach: the helper setting when the login is used, and the sentence a failed clone gets.
  async function login(github: GitHubLogin): Promise<{ helper: string[]; failure: string }> {
    if (!github.use) return { helper: [], failure: LOGIN_OFF };
    const gh = await github.gh();
    // An empty XDG_CONFIG_HOME is read as unset, by gh as by Lobby.
    const xdg = opts.env.XDG_CONFIG_HOME ?? "";
    if (gh === null || !quotable(gh) || !quotable(github.home) || (xdg !== "" && !quotable(xdg))) return { helper: [], failure: NO_GH };
    return { helper: ["-c", `credential.https://${GITHUB}.helper=!HOME='${github.home}' XDG_CONFIG_HOME='${xdg}' '${gh}' auth git-credential`],
      failure: GH_TRIED };
  }

  return {
    async clone(url, dir) {
      const program = typeof opts.program === "string" ? opts.program : await opts.program().catch(() => null);
      if (program === null) throw new GitError(NO_GIT);
      const checked = await prepare(url);
      const used = checked.github && opts.github !== undefined ? await login(opts.github) : { helper: [], failure: NOT_CLONED };
      // Beside the clone, so a home a crash leaves behind is swept with the clone's folder.
      let home: string;
      try {
        home = await mkdtemp(join(dirname(dir), "home-"));
      } catch {
        throw new GitError(NOT_CLONED);
      }
      try {
        // A git that refuses --attr-source is older than 2.41: one from 2.37 clones again the older way (above); one
        // older still has no http.curloptResolve, which it would ignore, so it is refused.
        const clone = (settings: string[], extra: string[]) => run(program, [...settings, ...checked.pin, ...used.helper, "clone", "--depth", "1",
          "--no-tags", ...extra, "--", checked.url, dir], home, used.failure, used.helper.length === 0 ? env : loginEnv);
        let settings = SETTINGS;
        try {
          await clone(SETTINGS, []);
        } catch (e) {
          if (!(e instanceof OlderGit)) throw e;
          const version = versionOf(await run(program, ["--version"], home, NOT_CLONED));
          if (version === undefined || before(version, 2, 37)) throw new GitError(OLD_GIT);
          if (!before(version, 2, 41)) throw new GitError(NOT_CLONED);
          settings = SAFE;
          await rm(dir, { recursive: true, force: true });
          await clone(SAFE, ["--no-checkout"]);
          await mkdir(join(dir, ".git", "info"), { recursive: true });
          await writeFile(join(dir, ".git", "info", "attributes"), NO_ATTRIBUTES);
          await run(program, [...SAFE, `--git-dir=${join(dir, ".git")}`, `--work-tree=${dir}`, "reset", "--hard", "--quiet", "HEAD"], home, NO_COMMIT);
        }
        const out = await run(program, [...settings, `--git-dir=${join(dir, ".git")}`, "rev-parse", "--verify", "HEAD"], home, NO_COMMIT);
        const commit = out.endsWith("\n") ? out.slice(0, -1) : out;
        if (!COMMIT.test(commit)) throw new GitError(NO_COMMIT);
        return { commit };
      } finally {
        await rm(home, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}

// The clone is made in a folder of its own inside tempDir. What comes back is a folder directly inside tempDir
// holding only the microapp: the clone itself, or the subfolder moved out of it with the rest removed. On any
// failure nothing it made is left in tempDir. It does not check the address: its callers do.
export async function fetchFromGit(git: GitRunner, url: string, subfolder: string | undefined, tempDir: string): Promise<{ dir: string; source: Source }> {
  if (subfolder !== undefined && !plainSubfolder(subfolder)) throw new GitError(SUBFOLDER);
  let clone: string | undefined;
  let moved: string | undefined;
  try {
    clone = await mkdtemp(join(tempDir, "git-"));
    const { commit } = await git.clone(url, clone);
    let dir = clone;
    if (subfolder !== undefined) {
      // Each step a real folder, never a link.
      for (const name of subfolder.split("/")) {
        dir = join(dir, name);
        if (!(await isKind(dir, "folder"))) throw new GitError(NO_MANIFEST_IN);
      }
    }
    if (!(await isKind(join(dir, "lobby.json"), "file"))) throw new GitError(subfolder === undefined ? NO_MANIFEST : NO_MANIFEST_IN);
    if (subfolder !== undefined) {
      // A new name, not a folder made first: Windows refuses to rename a folder onto an existing one, even an empty one.
      moved = join(tempDir, `git-${randomUUID()}`);
      await rename(dir, moved);
      await rm(clone, { recursive: true, force: true });
      dir = moved;
    }
    return { dir, source: { kind: "git", url, commit, ...(subfolder === undefined ? {} : { subfolder }) } };
  } catch (e) {
    if (clone !== undefined) await rm(clone, { recursive: true, force: true }).catch(() => undefined);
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
