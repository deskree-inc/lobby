// Importing a microapp from a folder, updating it and removing it (decisions 3, 4, 5, 19, 20, 21, 25 and 27).
// A folder is copied into Lobby's staging folder first and only that copy is checked, so the bytes the person
// reviews are the bytes installed. Nothing in a folder runs, and nothing is installed or granted before approve.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Commands } from "../commands";
import { folderDigest } from "../sessions/digest";
import { ArtifactError, PrivateArtifact, type ArtifactFrom } from "./artifact";
import { artifactLink, NOT_A_LINK } from "./artifact-link";
import type { AgentGate } from "./agent-gate";
import { checkFolder, type CheckFinding, type CheckReport } from "./check";
import { checkGitUrl, GitError } from "./git";
import type { Grants } from "./grants";
import { copyIn, InstallError, type InstalledMicroapps, type InstalledRecord, type Source } from "./installed";
import { permissionsOf, type Microapp, type PermissionKey } from "./manifest";
import type { MicroappState } from "./state";
import { importHeading, laterWords, wordsFor, type PermissionWords } from "./words";

export interface Staged {
  token: string;                                       // names this review; unguessable
  id: string; name: string; version: string; description: string;
  source: Source;
  heading: string;                                     // importHeading
  asks: (PermissionWords & { startOn: boolean })[];    // decision 5
  findings: CheckFinding[];
  bytes?: number;                                      // the staged copy's size, counted as the check counts it
  hasIcon?: true;                                      // its manifest names an icon, served by stagedIcon
  upToDate?: true;                                     // an update whose every file matches the installed copy's
  refusal?: string;                                    // set: it cannot be added, and why
  private?: true;                                      // with a refusal: the artifact is not public, so Claude Code has to save it
  notes?: string[];                                    // a Claude artifact's: what will not work in Lobby, in fixed words
  ownSessionControls?: true;                           // "sessionControls": "page": the bar hides its session button (ADR 0052)
  // sessionControls: "sessionControls": "page" added since the installed version (needs approval) or taken away (doesn't)
  update?: { fromVersion: string; added: PermissionKey[]; removed: PermissionKey[]; toolsChanged: string[]; needsApproval: boolean;
    sessionControls?: "added" | "removed" };
}
export interface Importer {
  // source defaults to { kind: "folder", path }; with updates, the review is an update of that id
  stageFolder(path: string, source?: Source, opts?: { updates?: string }): Promise<Staged>;
  // from the recorded source; changed on disk, from Lobby's copy; login as for stageGit, and never for a git source
  // recorded as invited
  stageUpdate(id: string, opts?: { login?: boolean }): Promise<Staged>;
  // fetched with deps.fetchGit once the address is checked; login (default false) is true only for the person's own
  // Add from git and Update, never for an address from an invitation. invited (prepareJoin's only) records the source
  // as invited, and turns login off.
  stageGit(url: string, subfolder?: string, opts?: { updates?: string; login?: boolean; invited?: boolean }): Promise<Staged>;
  // The microapp made from a Claude artifact, its .html file or its claude.ai link (ADR 0087). One made before from an
  // artifact of the same name is updated.
  stageArtifact(from: ArtifactFrom): Promise<Staged>;
  stagedDigest(token: string): Promise<string | undefined>;      // folderDigest of an open review's copy
  stagedIcon(token: string): { dir: string; icon: string } | undefined; // an open review's copy and its manifest's icon
  approve(token: string, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discard(token: string): Promise<void>;
  remove(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  discardAll(): Promise<void>;                                   // at quit and at start
  onRemove(cb: (id: string) => Promise<void>): () => void;       // Tasks 54 and 72 forget their own records here
  onApproved(cb: (id: string) => void): () => void;              // told once an approve answered ok: installed and its switches written
  removing(id: string): boolean;                                 // while remove(id) runs: every start path refuses new work for it
}

// Every sentence is fixed words: none holds a path, a link's target or a Node error.
const LOBBYS_OWN = "This is one of Lobby's own folders.";
const NOT_COPIED = "Lobby couldn't copy this folder. Check you can open everything in it.";
const NOT_READ = "Lobby couldn't read the lobby.json.";
const NAME_CONTROL = "The name in lobby.json has a hidden character.";
const NAME_LONG = "The name in lobby.json is over 60 characters.";
const NAME_LOBBY = "The name in lobby.json can't start with Lobby.";
const ALREADY = "This app is already added.";
const NO_UPDATE = "There is no imported microapp with that id to update.";
const NO_GIT = "This microapp came from a git address, which this version cannot fetch.";
const NO_GIT_FETCH = "This version of Lobby can't fetch an app from git.";
const NOT_CONVERTED = "Lobby couldn't make an app from this artifact.";
const NOT_PUBLIC = "This artifact isn't public.";
const NOT_FETCHED = "Lobby couldn't fetch that address.";
const SUBFOLDER = "Use folder names inside the repository, like apps/sketch.";
const DRAFT = "This app was made here, so there is nowhere to look for a newer version.";
const SESSION = "This microapp came through a session, so it is updated by joining a session that has another version.";
const OTHER_ID = "This folder now holds a different app.";
const NO_REVIEW = "There is no open review with that token.";
const NOT_ASKED = "One of those permissions is not one this microapp asks for.";
const NOT_ADDED = "Lobby couldn't add this app.";
const UPDATE_UNSAVED = "The update is installed, but its permissions could not be saved. Everything it added is off.";
const SHIPPED = "This microapp comes with Lobby. You can take its widget off the board and switch off what it may use.";
const NOT_IMPORTED = "There is no imported microapp with that id.";
const NOT_REMOVED = "The microapp could not be removed.";
const NOT_FORGOTTEN = "The microapp is removed, but Lobby could not forget everything it kept for it.";

// The "no control, format or line-break character" rule of check.ts's shown paths, and no character that is
// ignored when shown (a variation selector, a Hangul filler), which could hide inside a name that reads as Lobby.
const SHOWN_NAME = /^[^\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]+$/u;
const MAX_NAME = 60;
const IMPORTED_KINDS: readonly string[] = ["folder", "git", "draft", "session", "artifact"];

// An open review: its staged copy, and for an update the id it updates; `again` marks the review of a microapp changed
// on disk. A refused review keeps no copy.
interface Review { staged: Staged; copy?: string; microapp?: Microapp; updates?: string; again?: true }

export function createImporter(deps: { installed: InstalledMicroapps; grants: Grants; state: MicroappState; gate: AgentGate;
  commands: Commands; stagingDir: string; importLimits: { maxFiles: number; maxBytes: number };
  fetchGit?: (url: string, subfolder: string | undefined, opts: { login: boolean }) => Promise<{ dir: string; source: Source }>;
  convertArtifact?: (from: ArtifactFrom) => Promise<{ dir: string; id: string; notes: string[] }> }): Importer {
  const { installed, grants, state, gate, commands, stagingDir, importLimits } = deps;
  // stagingDir is <user data>/staging, so its parent is Lobby's own folder.
  const ownDir = dirname(stagingDir);
  const reviews = new Map<string, Review>();
  const listeners = new Set<(id: string) => Promise<void>>();
  const approvedListeners = new Set<(id: string) => void>();
  const removingIds = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  const isImported = (id: string) => IMPORTED_KINDS.includes(installed.sourceOf(id)?.kind ?? "");

  // Every review is kept under its token, a refused one too, so approve answers it with its refusal.
  function open(staged: Staged, review: Omit<Review, "staged"> = {}): Staged {
    reviews.set(staged.token, { staged, ...review });
    return staged;
  }

  // `updates` is the id an update review replaces; `inside` is false only for a folder that is Lobby's own. `again` is
  // the record of a microapp changed on disk, reviewed again from Lobby's own copy: its earlier manifest is not kept, so
  // the review is built from the record and the switches grants.json still holds.
  async function stage(path: string, source: Source,
    opts: { updates?: string; inside: boolean; again?: InstalledRecord }): Promise<Staged> {
    const staged: Staged = { token: randomBytes(32).toString("hex"), id: "", name: "", version: "", description: "", source,
      heading: "", asks: [], findings: [] };
    const refuse = (refusal: string): Staged => open({ ...staged, refusal });

    let copy: string;
    try {
      await mkdir(stagingDir, { recursive: true, mode: 0o700 });
      if (await touchesOwn(ownDir, path, opts.inside)) return refuse(LOBBYS_OWN);
      copy = await mkdtemp(join(stagingDir, "review-"));
    } catch {
      return refuse(NOT_COPIED);
    }
    const refuseAndClear = async (refusal: string): Promise<Staged> => {
      await rm(copy, { recursive: true, force: true }).catch(() => undefined);
      return refuse(refusal);
    };

    try {
      await copyIn(path, copy, stagingDir, importLimits);
    } catch (e) {
      return refuseAndClear(e instanceof InstallError ? e.message : NOT_COPIED);
    }
    let report: CheckReport;
    try {
      report = await checkFolder(copy, importLimits);
    } catch {
      return refuseAndClear(NOT_READ);
    }
    staged.findings = report.findings;
    staged.bytes = report.bytes;
    const errors = report.findings.filter((f) => f.level === "error");
    const m = report.microapp;
    if (m === undefined) return refuseAndClear(errors[0]?.message ?? NOT_READ);
    staged.id = m.id;
    staged.version = m.version;
    staged.description = m.description;
    if (m.icon !== undefined) staged.hasIcon = true;
    if (m.ownSessionControls) staged.ownSessionControls = true;

    // The name is shown as Lobby's own text in the review and as a window's title, so it is held to these rules;
    // a name that breaks one is never handed back.
    if (!SHOWN_NAME.test(m.name)) return refuseAndClear(NAME_CONTROL);
    if ([...m.name].length > MAX_NAME) return refuseAndClear(NAME_LONG);
    // Compared from its first letter or digit, so a blank, a symbol or punctuation in front does not hide it.
    if (m.name.normalize("NFKC").replace(/^[^\p{L}\p{N}]+/u, "").toLowerCase().startsWith("lobby")) return refuseAndClear(NAME_LOBBY);
    staged.name = m.name;

    const later = laterWords(m).localProgram;
    if (later !== undefined) return refuseAndClear(later);
    const other = errors.find((f) => f.code !== "local-program");
    if (other !== undefined) return refuseAndClear(other.message);
    if (opts.updates === undefined && installed.sourceOf(m.id) !== undefined) return refuseAndClear(ALREADY);
    if (opts.updates !== undefined && m.id !== opts.updates) return refuseAndClear(OTHER_ID);

    const keys = permissionsOf(m);
    const stored = opts.again === undefined ? [] : grants.stored(m.id);
    const before = opts.updates === undefined || opts.again !== undefined ? undefined : installed.get(opts.updates);
    const added = opts.again !== undefined ? addedAgain(m, keys, stored) : before === undefined ? keys : addedKeys(before, m);
    const current = opts.again !== undefined ? stored ?? [] : opts.updates === undefined ? [] : grants.keys(opts.updates);
    staged.heading = importHeading(m, keys);
    staged.asks = keys.map((key) => {
      const words = wordsFor(key, { microapp: m, lookup: (id) => installed.get(id), cap: gate.capOf(m.id) });
      // A key declared before keeps its switch; a new one starts as decision 5 says, and a folder never on. Reviewed
      // again with grants.json unreadable, nothing starts on.
      const startOn = added.includes(key)
        ? words.weight === "normal" && !key.startsWith("folder:") && stored !== undefined
        : current.some((c) => c.key === key && c.on);
      return { ...words, startOn };
    });
    if (opts.again !== undefined) {
      // Every tool counts as changed, so the review always needs approval.
      const version = opts.again.version;
      staged.update = { fromVersion: typeof version === "string" ? version : "", added,
        removed: (stored ?? []).map((s) => s.key as PermissionKey).filter((k) => !keys.includes(k)),
        toolsChanged: (m.tools ?? []).map((t) => t.name), needsApproval: true };
    } else if (before !== undefined) {
      const was = permissionsOf(before);
      const toolsChanged = changedTools(before, m);
      // Taking its session button off Lobby's bar is asked like a new permission; giving it back is only shown.
      const controls = before.ownSessionControls === m.ownSessionControls ? undefined : m.ownSessionControls ? "added" : "removed";
      staged.update = { fromVersion: before.version, added, removed: was.filter((k) => !keys.includes(k)), toolsChanged,
        needsApproval: added.length > 0 || toolsChanged.length > 0 || controls === "added",
        ...(controls === undefined ? {} : { sessionControls: controls }) };
      // Every file the same as the installed copy's, by folderDigest: there is nothing to update to. A digest that
      // can't be taken counts as a change, so the review still opens.
      const same = await Promise.all([folderDigest(copy), folderDigest(before.dir)]).then(([a, b]) => a === b, () => false);
      if (same) staged.upToDate = true;
    }
    if (opts.updates === undefined) return open(staged, { copy, microapp: m });
    const review = { copy, microapp: m, updates: opts.updates };
    return open(staged, opts.again === undefined ? review : { ...review, again: true });
  }

  async function approveNow(review: Review, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
    const { staged, copy, microapp: m, updates, again } = review;
    if (staged.refusal !== undefined) return { ok: false, reason: staged.refusal };
    if (copy === undefined || m === undefined) return { ok: false, reason: NO_REVIEW };
    // A folder is granted only by picking it (Task 72), so a folder key in `on` is dropped.
    const wanted = Array.isArray(on) ? on.filter((k) => typeof k !== "string" || !k.startsWith("folder:")) : [undefined];
    const asked = permissionsOf(m);
    if (!wanted.every((k): k is PermissionKey => typeof k === "string" && asked.includes(k as PermissionKey))) {
      return { ok: false, reason: NOT_ASKED };
    }

    let keys: PermissionKey[];
    let added: PermissionKey[] = [];
    if (updates === undefined) {
      if (installed.sourceOf(m.id) !== undefined) return { ok: false, reason: ALREADY };
      keys = wanted;
    } else if (again) {
      // Still changed on disk: once listed again, by another review or an install, or removed, this review is stale.
      const changed = installed.changedRecordOf(updates);
      if (changed === undefined || !IMPORTED_KINDS.includes(changed.record.source.kind)) return { ok: false, reason: NO_UPDATE };
      // Read again now, so a key switched off while the review was open stays off. A folder is added, so it ends off.
      const stored = grants.stored(updates);
      added = addedAgain(m, asked, stored);
      const isOn = (k: PermissionKey) => stored?.some((s) => s.key === k && s.on) === true;
      keys = asked.filter((k) => (added.includes(k) ? wanted.includes(k) : isOn(k) && wanted.includes(k)));
    } else {
      // Read again now, not at stage time, so a key switched off while the review was open stays off. Read before
      // install, which changes the keys grants reads from the registry.
      const before = installed.get(updates);
      if (before === undefined || !isImported(updates)) return { ok: false, reason: NO_UPDATE };
      added = addedKeys(before, m);
      const current = grants.keys(updates);
      const isOn = (k: PermissionKey) => current.some((c) => c.key === k && c.on);
      keys = asked.filter((k) => {
        if (added.includes(k)) return wanted.includes(k);
        if (k.startsWith("folder:")) return isOn(k);
        return isOn(k) && wanted.includes(k);
      });
    }

    try {
      await installed.install(copy, staged.source);
    } catch (e) {
      return { ok: false, reason: e instanceof InstallError ? e.message : NOT_ADDED };
    }
    try {
      await grants.approve(m.id, keys);
    } catch {
      if (updates === undefined) {
        // Nothing stays installed holding anything.
        await installed.uninstall(m.id).catch(() => undefined);
        return { ok: false, reason: NOT_ADDED };
      }
      // A key added back, or a folder whose entry changed, may still hold an older entry: switched off one by one.
      for (const k of added) {
        if (grants.has(m.id, k)) await grants.set(m.id, k, false).catch(() => undefined);
      }
      return { ok: false, reason: UPDATE_UNSAVED };
    }
    return { ok: true, id: m.id };
  }

  async function removeNow(id: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const source = installed.sourceOf(id);
    if (source?.kind === "shipped") return { ok: false, reason: SHIPPED };
    if (source === undefined || !IMPORTED_KINDS.includes(source.kind)) return { ok: false, reason: NOT_IMPORTED };

    // Marked first, so no start path begins new work for it from here on (decision 19).
    removingIds.add(id);
    try {
      return await removeMarked(id);
    } finally {
      removingIds.delete(id);
    }
  }

  async function removeMarked(id: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    // Commands look the id up in the registry, so they run first; a refusal (not open, not on the board) is ignored.
    for (const name of ["close_microapp", "remove_widget"]) await commands.run(name, { id }).catch(() => undefined);
    let failed = false;
    // One listener that fails stops neither the others nor the removal.
    const tell = async () => {
      for (const cb of [...listeners]) {
        try {
          await cb(id);
        } catch {
          failed = true;
        }
      }
    };
    // The listeners run before the files and grants go, so its running agent tasks are cancelled and their asks
    // denied while it is still installed.
    await tell();
    try {
      await installed.uninstall(id);
    } catch {
      if (installed.sourceOf(id) !== undefined) return { ok: false, reason: NOT_REMOVED };
      failed = true;
    }
    // The record is gone: every later step runs, whichever failed before it. The listeners run again, so work
    // that a start path not told of the removal began in between is cancelled once the registry refuses new work.
    await tell();
    for (const step of [() => grants.forget(id), () => state.drop(id), () => gate.forget(id)]) {
      try {
        await step();
      } catch {
        failed = true;
      }
    }
    return failed ? { ok: false, reason: NOT_FORGOTTEN } : { ok: true };
  }

  function refusedReview(source: Source, refusal: string): Staged {
    return open({ token: randomBytes(32).toString("hex"), id: "", name: "", version: "", description: "", source, heading: "",
      asks: [], findings: [], refusal });
  }

  // Fetches and stages the fetched folder, then removes it, whether the review opened or was refused. An invited address
  // never uses the login, and its source stays marked invited.
  async function fetchAndStage(fetchGit: NonNullable<typeof deps.fetchGit>, url: string, subfolder: string | undefined,
    failure: string, refused: (refusal: string) => Staged, from: { login: boolean; invited: boolean }, updates?: string): Promise<Staged> {
    let fetched: { dir: string; source: Source };
    try {
      fetched = await fetchGit(url, subfolder, { login: from.login && !from.invited });
    } catch (e) {
      // Git's own reason (not found, no lobby.json, too slow) says what to fix; anything else gets the general one.
      return refused(e instanceof GitError ? e.message : failure);
    }
    const source: Source = from.invited && fetched.source.kind === "git" ? { ...fetched.source, invited: true } : fetched.source;
    try {
      // The fetched folder is Lobby's own, so only the "holds it" half of the own-folder rule applies.
      return await stage(fetched.dir, source, updates === undefined ? { inside: false } : { updates, inside: false });
    } finally {
      await rm(fetched.dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // Makes the artifact's folder, stages it and removes it. Without `updates` the id it was given says whether it is new.
  async function convertAndStage(from: ArtifactFrom, updates?: string): Promise<Staged> {
    // Checked here for an update too: installed.json is a file on disk. A refused review never holds the text it refused.
    const url = "url" in from ? artifactLink(from.url) : undefined;
    if ("url" in from && url === undefined) return refusedReview({ kind: "artifact" }, NOT_A_LINK);
    const checked: ArtifactFrom = url === undefined ? from : { url, claude: "claude" in from && from.claude === true };
    const source: Source = "path" in from ? { kind: "artifact", path: from.path } : { kind: "artifact", url: url! };
    let made: { dir: string; id: string; notes: string[] };
    try {
      if (deps.convertArtifact === undefined) throw new ArtifactError(NOT_CONVERTED);
      made = await deps.convertArtifact(checked);
    } catch (e) {
      if (e instanceof PrivateArtifact) return Object.assign(refusedReview(source, NOT_PUBLIC), { private: true as const });
      return refusedReview(source, e instanceof ArtifactError ? e.message : NOT_CONVERTED);
    }
    try {
      const replaces = updates ?? (installed.sourceOf(made.id)?.kind === "artifact" ? made.id : undefined);
      const staged = await stage(made.dir, source, replaces === undefined ? { inside: false } : { updates: replaces, inside: false });
      if (made.notes.length > 0) staged.notes = made.notes;
      return staged;
    } finally {
      await rm(made.dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // Review again (decision 31): Lobby's own copy of a microapp changed on disk is staged as an update of its id. The
  // recorded source is never fetched or read. copyIn follows a link at the root, so the folder is first checked to be a
  // plain one, and it lies inside Lobby's own folder, so only the "holds it" half of the own-folder rule applies.
  async function stageAgain(id: string, record: InstalledRecord, dir: string): Promise<Staged> {
    const source = sourceAgain(record.source);
    const plain = await lstat(dir).then((s) => s.isDirectory(), () => false);
    if (!plain) return refusedReview(source, NOT_COPIED);
    return stage(dir, source, { updates: id, inside: false, again: record });
  }

  // approve and remove run one at a time, in the order they were called.
  function queued<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  }

  return {
    stageFolder(path, source, opts) {
      const from: Source = source ?? { kind: "folder", path };
      const inside = from.kind === "folder";
      return stage(path, from, opts?.updates === undefined ? { inside } : { updates: opts.updates, inside });
    },

    async stageUpdate(id, opts) {
      const source = installed.get(id) !== undefined && isImported(id) ? installed.sourceOf(id) : undefined;
      const changed = source === undefined ? installed.changedRecordOf(id) : undefined;
      if (changed !== undefined && IMPORTED_KINDS.includes(changed.record.source.kind)) return stageAgain(id, changed.record, changed.dir);
      const refused = (refusal: string): Staged => refusedReview(source ?? { kind: "folder", path: "" }, refusal);
      if (source === undefined || source.kind === "shipped") return refused(NO_UPDATE);
      if (source.kind === "draft") return refused(DRAFT);
      if (source.kind === "session") return refused(SESSION);
      if (source.kind === "folder") return stage(source.path, source, { updates: id, inside: true });
      if (source.kind === "artifact") return convertAndStage(typeof source.url === "string" ? { url: source.url, claude: true } : { path: source.path ?? "" }, id);
      if (deps.fetchGit === undefined) return refused(NO_GIT);
      // installed.json is a file on disk, so what it recorded is checked again before git starts.
      const checked = checkGitUrl(source.url);
      if (!checked.ok) return refused(checked.reason);
      if (source.subfolder !== undefined && !plainSubfolder(source.subfolder)) return refused(SUBFOLDER);
      return fetchAndStage(deps.fetchGit, checked.url.href, source.subfolder, NOT_COPIED, refused,
        { login: opts?.login === true, invited: source.invited === true }, id);
    },

    async stageGit(url, subfolder, opts) {
      // A refused review never holds the address it refused.
      const refused = (refusal: string): Staged => refusedReview({ kind: "git", url: "", commit: "" }, refusal);
      const checked = checkGitUrl(url);
      if (!checked.ok) return refused(checked.reason);
      if (subfolder !== undefined && !plainSubfolder(subfolder)) return refused(SUBFOLDER);
      if (deps.fetchGit === undefined) return refused(NO_GIT_FETCH);
      return fetchAndStage(deps.fetchGit, checked.url.href, subfolder, NOT_FETCHED, refused,
        { login: opts?.login === true, invited: opts?.invited === true }, opts?.updates);
    },

    async stageArtifact(from) {
      const staged = await convertAndStage(from);
      if (staged.upToDate !== true) return staged;
      await this.discard(staged.token);
      return refusedReview(staged.source, ALREADY);
    },

    async stagedDigest(token) {
      const copy = typeof token === "string" ? reviews.get(token)?.copy : undefined;
      if (copy === undefined) return undefined;
      try {
        return await folderDigest(copy);
      } catch {
        return undefined;
      }
    },

    stagedIcon(token) {
      const review = typeof token === "string" ? reviews.get(token) : undefined;
      const icon = review?.microapp?.icon;
      return review?.copy === undefined || icon === undefined ? undefined : { dir: review.copy, icon };
    },

    approve(token, on) {
      const review = typeof token === "string" ? reviews.get(token) : undefined;
      if (review === undefined) return Promise.resolve({ ok: false, reason: NO_REVIEW });
      // Closed the moment approve starts, so a second approve of the token is refused.
      reviews.delete(token);
      return queued(async () => {
        try {
          const answer = await approveNow(review, on);
          if (answer.ok) {
            for (const cb of [...approvedListeners]) {
              try {
                cb(answer.id);
              } catch {
                // One listener's failure never changes the answer, nor stops the other listeners.
              }
            }
          }
          return answer;
        } catch {
          return { ok: false, reason: NOT_ADDED };
        } finally {
          if (review.copy !== undefined) await rm(review.copy, { recursive: true, force: true }).catch(() => undefined);
        }
      });
    },

    async discard(token) {
      const review = reviews.get(token);
      if (review === undefined) return;
      reviews.delete(token);
      if (review.copy !== undefined) await rm(review.copy, { recursive: true, force: true }).catch(() => undefined);
    },

    remove(id) {
      return queued(() => removeNow(id));
    },

    async discardAll() {
      reviews.clear();
      let names: string[];
      try {
        names = await readdir(stagingDir);
      } catch {
        return;
      }
      // Entries left by an earlier run go too (decision 21).
      await Promise.all(names.map((name) => rm(join(stagingDir, name), { recursive: true, force: true }).catch(() => undefined)));
    },

    onRemove(cb) {
      const own = (id: string) => cb(id);
      listeners.add(own);
      return () => { listeners.delete(own); };
    },

    onApproved(cb) {
      const own = (id: string) => cb(id);
      approvedListeners.add(own);
      return () => { approvedListeners.delete(own); };
    },

    removing(id) {
      return removingIds.has(id);
    },
  };
}

// A relative POSIX path of plain folder names: not empty, no `.` or `..`, no leading `/`, no backslash, no NUL. The same
// rule as fetchFromGit's in git.ts, checked here before git starts.
function plainSubfolder(path: string): boolean {
  return typeof path === "string" && path !== "" && !path.includes("\\") && !path.includes("\0")
    && path.split("/").every((name) => name !== "" && name !== "." && name !== "..");
}

// The keys of the new manifest the old one did not declare, each folder:<n> whose purpose or write differs from the
// old n-th entry, so a folder reordered or made writable is held off until it is approved again, and "local" when its
// ports differ, since one switch covers them all.
function addedKeys(before: Microapp, after: Microapp): PermissionKey[] {
  const was = permissionsOf(before);
  const ports = (m: Microapp) => [...(m.local ?? [])].sort((a, b) => a - b).join(",");
  return permissionsOf(after).filter((k) => {
    if (!was.includes(k)) return true;
    if (k === "local") return ports(before) !== ports(after);
    if (!k.startsWith("folder:")) return false;
    const n = Number(k.slice("folder:".length));
    const old = before.folders?.[n];
    const now = after.folders?.[n];
    return old?.purpose !== now?.purpose || old?.write !== now?.write;
  });
}

// The keys a microapp changed on disk declares that grants.json holds no name for, every folder:<n>, whose purpose was
// not kept, so it can never be shown unchanged, and every strong key, which must be switched on again whatever is
// stored (the product owner, 2026-12-08). With grants.json unreadable, every key.
function addedAgain(m: Microapp, keys: PermissionKey[], stored: { key: string; on: boolean }[] | undefined): PermissionKey[] {
  const strong = (k: PermissionKey) => wordsFor(k, { microapp: m, lookup: () => undefined }).weight !== "normal";
  return keys.filter((k) => stored === undefined || k.startsWith("folder:") || strong(k) || !stored.some((s) => s.key === k));
}

// The source recorded again for a microapp changed on disk: its files no longer match a git commit or a session's
// digest, so neither is kept. A folder or draft names where it came from and claims nothing about its bytes. An invited
// git address stays invited.
function sourceAgain(source: Source): Source {
  if (source.kind === "git") {
    return { kind: "git", url: source.url, ...(source.subfolder === undefined ? {} : { subfolder: source.subfolder }),
      ...(source.invited === true ? { invited: true as const } : {}) };
  }
  if (source.kind === "session") return { kind: "session" };
  if (source.kind === "folder") return { kind: "folder", path: source.path };
  if (source.kind === "draft") return { kind: "draft", draft: source.draft };
  return source;
}

// The new manifest's tools that are new, or whose description or input schema differs, in its order.
function changedTools(before: Microapp, after: Microapp): string[] {
  return (after.tools ?? []).filter((t) => {
    const old = before.tools?.find((o) => o.name === t.name);
    return old === undefined || old.description !== t.description || JSON.stringify(old.inputSchema) !== JSON.stringify(t.inputSchema);
  }).map((t) => t.name);
}

// True when the folder at `path` is Lobby's own folder or holds it, or, with `inside`, lies inside it. Folders are
// compared by device and inode, never by path, so a second path to the same folder is caught. A path that cannot
// be read is left to the copy, which refuses it.
async function touchesOwn(ownDir: string, path: string, inside: boolean): Promise<boolean> {
  let folder: string;
  try {
    folder = await realpath(path);
  } catch {
    return false;
  }
  const own = await realpath(ownDir);
  const folderId = await identity(folder);
  const ownId = await identity(own);
  if ((await Promise.all(upFrom(own).map(identity))).includes(folderId)) return true;
  return inside && (await Promise.all(upFrom(folder).map(identity))).includes(ownId);
}

// The path and every folder above it, up to the root.
function upFrom(path: string): string[] {
  const out = [path];
  for (let up = dirname(path); up !== out[out.length - 1]; up = dirname(up)) out.push(up);
  return out;
}

// As bigints: an inode can be larger than a number holds exactly.
async function identity(path: string): Promise<string> {
  const { dev, ino } = await stat(path, { bigint: true });
  return `${dev}:${ino}`;
}
