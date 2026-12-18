// Lobby updates itself (ADR 0032, as built by ADR 0071, and on Windows by ADR 0079): Electron's own updater, fed by
// update.electronjs.org from the GitHub releases of UPDATE_REPO. Nothing here imports Electron: index.ts gives the
// updater, the build's own facts and the timers through seams, and the tests give fakes. A build that cannot update
// (run from source; on a Mac, not signed with a Developer ID or not in Applications; on Windows, not put in place by
// Lobby's installer; on Linux, any) never names the feed and never checks: the Updates page says why. The person's switch, and when Lobby last heard back from the feed, are kept in updates.json, mode 0600.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isNewer, parseVersion } from "../shared/version";
import { writePrivateSync } from "./private-file";

// The repository whose GitHub releases are the feed (the product owner, 2026-12-17). update.electronjs.org serves public
// repositories only, so no update arrives until it is public.
export const UPDATE_REPO = "deskree-inc/lobby";
export const RELEASES_URL = `https://github.com/${UPDATE_REPO}/releases`;
export const FEED_HOST = "update.electronjs.org";
// A packaged build that cannot update itself still says when a newer release is out (ADR 0074): it reads the list of
// the repository's releases from GitHub's API, with no login, and offers the releases page. It downloads nothing.
export const RELEASES_API_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases?per_page=20`;

// The first automatic check waits for Lobby to settle; then one every few hours while it runs.
export const FIRST_CHECK_MS = 60_000;
export const CHECK_EVERY_MS = 4 * 60 * 60_000;

// What the person reads on the Updates page. The feed's own error text never reaches the page.
export const COULD_NOT_CHECK = "Lobby couldn't reach the update server. It will try again later.";
export const NOT_FROM_A_RELEASE = "This copy of Lobby runs from its source, so it doesn't update itself.";
export const NOT_SIGNED = "This copy of Lobby isn't signed, so it can't update itself. Download the newest release to get updates.";
export const NOT_IN_APPLICATIONS = "Move Lobby to your Applications folder so it can update itself.";
export const NOT_ON_THIS_SYSTEM = "Lobby can't update itself on this system yet. Download the newest release to get updates.";
export const NOT_INSTALLED = "This copy of Lobby wasn't installed with Lobby's installer, so it can't update itself. Install Lobby with the setup file from the newest release to get updates.";

export type UpdatePhase =
  // This build never updates itself. watching: it reads the list of releases (ADR 0074); newer: a newer one is out.
  | { kind: "unavailable"; reason: string; watching?: true; newer?: string }
  | { kind: "idle" }                            // nothing checked since Lobby started
  | { kind: "checking" }
  | { kind: "downloading" }                     // a newer release was found and is on its way
  | { kind: "ready"; version: string; notes: string } // downloaded: it installs when Lobby restarts
  | { kind: "up-to-date" }
  | { kind: "failed"; reason: string };

export interface UpdatesState {
  version: string;           // the running Lobby's
  phase: UpdatePhase;
  automatic: boolean;
  checkedAt?: number;        // when the feed last answered, in ms since the epoch
}

export interface UpdaterEvents {
  checking(): void;
  available(): void;
  notAvailable(): void;
  downloaded(version: string, notes: string): void;
  error(): void;
}

// Electron's own updater, as index.ts adapts it. setFeed may throw (Squirrel.Mac refuses an app it cannot verify).
export interface UpdaterSeam {
  setFeed(url: string): void;
  check(): void;
  install(): void;           // quit, install the downloaded release and start it
  listen(events: UpdaterEvents): void;
}

// The newest release on GitHub's list of releases: drafts left out, pre-releases kept (the previews are pre-releases),
// its tag without the leading "v". Undefined when the list holds no release with a version for a tag.
export function newestRelease(json: unknown): string | undefined {
  if (!Array.isArray(json)) return undefined;
  let best: string | undefined;
  for (const r of json.slice(0, 100)) {
    if (!isPlainObject(r) || r.draft === true || typeof r.tag_name !== "string") continue;
    const tag = r.tag_name.replace(/^v/, "");
    if (parseVersion(tag) === undefined) continue;
    if (best === undefined || isNewer(tag, best)) best = tag;
  }
  return best;
}

// A release's version as the person reads it: its numbers, without a tail such as "-unsigned".
export const shortVersion = (version: string) => parseVersion(version)?.parts.join(".") ?? version;

// Whether `release` is newer than the running build. The running version has no tail ("0.1.1") while the preview's tag
// has one ("0.1.1-unsigned"), so only the numbers are compared.
export const releaseIsNewer = (release: string, running: string) => isNewer(shortVersion(release), shortVersion(running));

export interface TimerSeam {
  after(ms: number, fn: () => void): unknown;
  every(ms: number, fn: () => void): unknown;
  clear(handle: unknown): void;
}

const FILE = "updates.json";
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// A missing, unreadable or broken file gives the defaults: automatic checks on, as the product owner decided
// (issue #229), and no check yet.
function read(dir: string): { automatic: boolean; checkedAt?: number } {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(dir, FILE), "utf8"));
  } catch {
    return { automatic: true };
  }
  if (!isPlainObject(value)) return { automatic: true };
  const saved: { automatic: boolean; checkedAt?: number } = { automatic: typeof value.automatic === "boolean" ? value.automatic : true };
  if (typeof value.checkedAt === "number" && Number.isFinite(value.checkedAt) && value.checkedAt > 0) saved.checkedAt = value.checkedAt;
  return saved;
}

// The feed address update.electronjs.org answers on: the repository, the platform and architecture, and the version
// running now. Each part is checked, so the address is always one of the service's own.
export function feedUrl(platform: string, arch: string, version: string, repo = UPDATE_REPO): string {
  if (!/^[a-z0-9]+$/.test(platform) || !/^[a-z0-9]+$/.test(arch)) throw new Error("Not a platform or architecture");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error("Not a version");
  return `https://${FEED_HOST}/${repo}/${platform}-${arch}/${version}`;
}

// Release notes as plain text, short enough for one row: markup and Markdown marks are taken out, never drawn.
export function plainNotes(notes: string, max = 600): string {
  const text = notes
    .replace(/<[^>]*>/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function createUpdates(deps: {
  dir: string;
  version: string;
  platform: string;
  arch: string;
  // Why this build cannot update, or undefined when it can. Read once, at start.
  unavailable(): Promise<string | undefined>;
  updater: UpdaterSeam;
  timers: TimerSeam;
  now(): number;
  // GitHub's list of releases, parsed, for a packaged build that cannot update itself (ADR 0074). Left out, such a
  // build contacts nothing, as before.
  releases?(): Promise<unknown>;
}): {
  start(): Promise<void>;
  state(): UpdatesState;
  check(): UpdatesState;
  install(): boolean;
  setAutomatic(on: unknown): UpdatesState;
  onChange(cb: () => void): () => void;
  stop(): void;
} {
  const saved = read(deps.dir);
  let phase: UpdatePhase = { kind: "idle" };
  let ready = false;   // the updater is fed and listening
  let watching = false; // this build can't update itself, but reads the list of releases
  let first: unknown;
  let repeat: unknown;
  const listeners = new Set<() => void>();

  const changed = () => {
    for (const cb of listeners) {
      try {
        cb();
      } catch {
        // one listener failing stops none of the others
      }
    }
  };
  const save = () => {
    try {
      const data: Record<string, unknown> = { automatic: saved.automatic };
      if (saved.checkedAt !== undefined) data.checkedAt = saved.checkedAt;
      writePrivateSync(deps.dir, FILE, `${JSON.stringify(data, null, 2)}\n`);
    } catch {
      // the switch still holds for this run
    }
  };
  const set = (next: UpdatePhase) => {
    phase = next;
    changed();
  };
  const heard = () => {
    saved.checkedAt = deps.now();
    save();
  };

  const busy = () => phase.kind === "checking" || phase.kind === "downloading" || phase.kind === "ready";
  // A build that can't update itself: the list of releases, read; a newer one goes on the page with the reason.
  let reading = false;
  const readReleases = () => {
    if (!watching || reading || phase.kind !== "unavailable" || deps.releases === undefined) return;
    const reason = phase.reason;
    reading = true;
    void deps.releases().then((json) => {
      const newest = newestRelease(json);
      heard();
      if (newest !== undefined && releaseIsNewer(newest, deps.version)) set({ kind: "unavailable", reason, watching: true, newer: shortVersion(newest) });
      else changed();
    }, () => undefined).finally(() => { reading = false; });
  };
  const runCheck = () => {
    if (watching) return readReleases();
    if (!ready || busy()) return;
    set({ kind: "checking" });
    try {
      deps.updater.check();
    } catch {
      set({ kind: "failed", reason: COULD_NOT_CHECK });
    }
  };

  const schedule = () => {
    unschedule();
    if ((!ready && !watching) || !saved.automatic) return;
    first = deps.timers.after(FIRST_CHECK_MS, runCheck);
    repeat = deps.timers.every(CHECK_EVERY_MS, runCheck);
  };
  function unschedule() {
    if (first !== undefined) deps.timers.clear(first);
    if (repeat !== undefined) deps.timers.clear(repeat);
    first = repeat = undefined;
  }

  const state = (): UpdatesState => {
    const s: UpdatesState = { version: deps.version, phase, automatic: saved.automatic };
    if (saved.checkedAt !== undefined) s.checkedAt = saved.checkedAt;
    return s;
  };

  return {
    async start() {
      let reason: string | undefined;
      try {
        reason = await deps.unavailable();
      } catch {
        reason = NOT_SIGNED;
      }
      if (reason !== undefined) {
        // Run from source, it never contacts anything; a packaged one reads the list of releases.
        watching = reason !== NOT_FROM_A_RELEASE && deps.releases !== undefined;
        set({ kind: "unavailable", reason, ...(watching ? { watching: true as const } : {}) });
        schedule();
        return;
      }
      let url: string;
      try {
        url = feedUrl(deps.platform, deps.arch, deps.version);
        deps.updater.listen({
          checking: () => {
            if (phase.kind !== "checking") set({ kind: "checking" });
          },
          available: () => set({ kind: "downloading" }),
          notAvailable: () => {
            heard();
            set({ kind: "up-to-date" });
          },
          downloaded: (version, notes) => {
            heard();
            set({ kind: "ready", version: typeof version === "string" && version !== "" ? version : "", notes: plainNotes(typeof notes === "string" ? notes : "") });
          },
          // A failure after the download is ready leaves it ready: it still installs at the next restart.
          error: () => {
            if (phase.kind !== "ready") set({ kind: "failed", reason: COULD_NOT_CHECK });
          },
        });
        deps.updater.setFeed(url);
      } catch {
        watching = deps.releases !== undefined;
        set({ kind: "unavailable", reason: NOT_SIGNED, ...(watching ? { watching: true as const } : {}) });
        schedule();
        return;
      }
      ready = true;
      schedule();
      changed();
    },
    state,
    // Check now: refused quietly while a check, a download or a restart is already under way.
    check() {
      runCheck();
      return state();
    },
    // Restart to update: only once a release is downloaded.
    install() {
      if (phase.kind !== "ready") return false;
      deps.updater.install();
      return true;
    },
    setAutomatic(on) {
      if (typeof on !== "boolean") throw new Error("That setting is on or off.");
      saved.automatic = on;
      save();
      if (on) schedule();
      else unschedule();
      changed();
      return state();
    },
    onChange(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    stop: unschedule,
  };
}

// Why this build cannot update, or undefined when it can. On a Mac, only a packaged app in Applications, signed with a
// Developer ID, can: Squirrel.Mac checks the download's signature against the running app's, and cannot replace an app
// on a disk image or in a translocated copy. `signature` gives what `codesign -dv` writes about the running app. On
// Windows, only a Lobby that its installer put in place can (ADR 0079): Squirrel.Windows needs its Update.exe beside
// the app's folder, and checks no signature. `installed` says whether that Update.exe is there. Linux can't.
export async function whyCannotUpdate(build: {
  isPackaged: boolean; platform: string; inApplications(): boolean; signature(): Promise<string>; installed?(): boolean;
}): Promise<string | undefined> {
  if (!build.isPackaged) return NOT_FROM_A_RELEASE;
  if (build.platform === "win32") return build.installed?.() === true ? undefined : NOT_INSTALLED;
  if (build.platform !== "darwin") return NOT_ON_THIS_SYSTEM;
  let described: string;
  try {
    described = await build.signature();
  } catch {
    return NOT_SIGNED;
  }
  if (!/^Authority=Developer ID Application: /m.test(described)) return NOT_SIGNED;
  if (!build.inApplications()) return NOT_IN_APPLICATIONS;
  return undefined;
}

// The .app folder that holds the running program: <app>/Contents/MacOS/<name>.
export function appBundleOf(execPath: string): string | undefined {
  const match = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  return match?.[1];
}
