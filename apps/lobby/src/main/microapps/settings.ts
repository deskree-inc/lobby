// Everything the settings view offers for microapps, as plain methods: each microapp's switches with their words, its
// cap, its folders and its remembered commands, and importing, updating and removing (Task 56). Task 63 puts them on
// channels. A switch is changed only through Grants and only for a key the manifest declares (threat-model row 24),
// and nothing here treats one microapp differently from another: what may be removed is keyed on the source alone.
import type { DirectCommands, RememberedCommand } from "../host/run-command";
import type { Approvals } from "../servers/approvals";
import type { MicroappTasks } from "./agent";
import type { AgentGate } from "./agent-gate";
import type { FolderGrants } from "./folders";
import type { ArtifactFrom } from "./artifact";
import type { Grants } from "./grants";
import type { Importer, Staged } from "./importer";
import type { InstalledMicroapps } from "./installed";
import type { Microapp, PermissionKey } from "./manifest";
import { mixWords, wordsFor, type PermissionWords } from "./words";
import { updateAll, type UpdateAllDone, type UpdateAllState } from "../../shared/update-all";

export interface MicroappSettingsEntry { id: string; name: string; version: string; source: "shipped" | "folder" | "git" | "draft" | "session" | "artifact";
  changedOnDisk: boolean; permissions: (PermissionWords & { on: boolean })[]; cap: number | null; startsInWindow: number;
  folders: { index: number; purpose: string; write: boolean; path?: string; on: boolean }[];
  alwaysRun: RememberedCommand[]; removable: boolean;
  opens?: true;                                      // it has a page, so it can be opened
  hasIcon?: true;                                    // its manifest names an icon, served at the settings view's /_icons/<id>
  update?: string;                                   // a newer version Community lists for it (ADR 0074)
  mixed?: string }                                   // decision 7's warning, asked before the switches it names are all on
export interface MicroappSettings {
  list(): MicroappSettingsEntry[];
  setPermission(id: string, key: PermissionKey, on: boolean): Promise<{ ok: true } | { ok: false; reason: string }>;
  setCap(id: string, cap: number | null): Promise<{ ok: true } | { ok: false; reason: string }>;
  chooseFolder(id: string, index: number, path: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  forgetAlwaysRun(id: string, argv: string[]): Promise<void>;
  stageFolder(path: string): Promise<Staged>;
  stageGit(url: string, subfolder?: string): Promise<Staged>;
  stageArtifact(from: ArtifactFrom): Promise<Staged>;
  approve(token: string, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discard(token: string): Promise<void>;
  checkForUpdate(id: string): Promise<Staged>;
  // Update all (ADR 0078): started here and run here, so leaving the page or closing settings does not stop it. A
  // second ask while one runs does nothing. Each step is told to onChange listeners.
  updateAll(): void;
  updateAllState(): UpdateAllState;
  remove(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  onChange(cb: () => void): () => void;
}

// Every reason is fixed words: none names an id, a key, a path, a folder's purpose or an error.
const NOT_INSTALLED = "That microapp is not installed.";
const NOT_DECLARED = "That microapp does not declare that permission.";
const CHOOSE_FIRST = "A folder is switched on by choosing it.";
const NOT_SAVED = "The switch could not be saved.";
const OUT_OF_RANGE = "A cap is a whole number from 1 to 100 an hour.";
const CAP_NOT_SAVED = "The cap could not be saved.";

export function createMicroappSettings(deps: { dir: string; installed: InstalledMicroapps; grants: Grants; gate: AgentGate; importer: Importer;
  commands: DirectCommands; folders: FolderGrants;
  // The newer version Community lists for a microapp, and when that list changes (ADR 0074). Left out: none.
  updates?: { updateOf(id: string): string | undefined; onChange(cb: () => void): () => void } }): MicroappSettings {
  const { installed, grants, gate, importer, commands, folders } = deps;
  const listeners = new Set<() => void>();

  function changed(): void {
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch {
        // One listener's failure stops neither the others nor the method that told them.
      }
    }
  }
  // A switch changed, a microapp installed or removed, by this service or any other path.
  grants.onChange(() => changed());
  installed.onChange(() => changed());
  deps.updates?.onChange(() => changed());

  let job: UpdateAllState = {};
  let running = false;

  const isListed = (id: string) => installed.list().some((m) => m.id === id);
  const isChanged = (id: string) => installed.changedOnDisk().some((c) => c.id === id);

  function listed(m: Microapp): MicroappSettingsEntry[] {
    const source = installed.sourceOf(m.id);
    if (source === undefined) return [];
    const cap = gate.capOf(m.id);
    const chosen = folders.chosen(m.id);
    const mixed = mixWords(m, grants.keys(m.id).map((k) => k.key));
    const update = deps.updates?.updateOf(m.id);
    return [{
      id: m.id, name: m.name, version: m.version, source: source.kind, changedOnDisk: false,
      permissions: grants.keys(m.id).map(({ key, on }) => ({ ...wordsFor(key, { microapp: m, lookup: (x) => installed.get(x), cap }), on })),
      cap: cap ?? null, startsInWindow: gate.startsInWindow(m.id),
      folders: (m.folders ?? []).map((f, index) => {
        const path = chosen.find((c) => c.index === index)?.path;
        return { index, purpose: f.purpose, write: f.write, ...(path === undefined ? {} : { path }), on: grants.has(m.id, `folder:${index}`) };
      }),
      alwaysRun: commands.remembered(m.id),
      removable: source.kind !== "shipped",
      ...(m.page === undefined ? {} : { opens: true as const }),
      ...(m.icon === undefined ? {} : { hasIcon: true as const }),
      ...(mixed === undefined ? {} : { mixed }),
      ...(update === undefined ? {} : { update }),
    }];
  }

  // Changed on disk since it was approved (decision 31): no manifest is read, so it shows no switches, only enough
  // to be removed.
  function changedEntry(c: { id: string; name: string }): MicroappSettingsEntry[] {
    const source = installed.sourceOf(c.id);
    if (source === undefined || isListed(c.id)) return [];
    return [{
      id: c.id, name: c.name, version: "", source: source.kind, changedOnDisk: true, permissions: [],
      cap: gate.capOf(c.id) ?? null, startsInWindow: gate.startsInWindow(c.id), folders: [], alwaysRun: [],
      removable: source.kind !== "shipped",
    }];
  }

  return {
    list() {
      return [...installed.list().flatMap(listed), ...installed.changedOnDisk().flatMap(changedEntry)];
    },

    async setPermission(id, key, on) {
      if (!isListed(id)) return { ok: false, reason: NOT_INSTALLED };
      if (!grants.keys(id).some((k) => k.key === key)) return { ok: false, reason: NOT_DECLARED };
      // A folder is granted only by picking it, so its switch goes on only once a folder is chosen.
      if (on && key.startsWith("folder:") && !folders.chosen(id).some((c) => `folder:${c.index}` === key)) {
        return { ok: false, reason: CHOOSE_FIRST };
      }
      try {
        await grants.set(id, key, on);
      } catch {
        return { ok: false, reason: NOT_SAVED };
      }
      return { ok: true };
    },

    async setCap(id, cap) {
      if (!isListed(id) && !isChanged(id)) return { ok: false, reason: NOT_INSTALLED };
      let answer: Awaited<ReturnType<AgentGate["setCap"]>>;
      try {
        answer = await gate.setCap(id, cap);
      } catch {
        return { ok: false, reason: CAP_NOT_SAVED };
      }
      if (!answer.ok) return { ok: false, reason: OUT_OF_RANGE };
      changed();
      return { ok: true };
    },

    async chooseFolder(id, index, path) {
      const answer = await folders.choose(id, index, path);
      if (answer.ok) changed();
      return answer;
    },

    async forgetAlwaysRun(id, argv) {
      await commands.forget(id, argv);
      changed();
    },

    // No source is passed, so the source is the folder.
    stageFolder(path) {
      return importer.stageFolder(path);
    },

    // The person's own Add from git and Update may use their GitHub login, when they turned it on (issue #320).
    stageGit(url, subfolder) {
      return importer.stageGit(url, subfolder, { login: true });
    },

    stageArtifact(from) {
      return importer.stageArtifact(from);
    },

    // The importer holds the open reviews, so a token is valid exactly when the importer holds it open. Install tells
    // its listeners before the switches are written, so this tells them again once the answer is in.
    updateAll() {
      if (running) return;
      // The apps Community has a newer version of that can be staged again from where they came from.
      const apps = installed.list().filter((m) => deps.updates?.updateOf(m.id) !== undefined
        && ["folder", "git"].includes(installed.sourceOf(m.id)?.kind ?? "")).map((m) => ({ id: m.id, name: m.name }));
      running = true;
      let done: UpdateAllDone = { updated: [], review: [], failed: [], upToDate: [], reviewIds: [] };
      job = { on: apps.length === 0 ? undefined : { name: apps[0]!.name, n: 1, of: apps.length } };
      changed();
      void updateAll(apps, {
        checkForUpdate: (id) => importer.stageUpdate(id, { login: true }),
        approveImport: (token, on) => importer.approve(token, on as PermissionKey[]),
        discardImport: (token) => importer.discard(token),
      }, (app, n, of) => {
        job = { on: { name: app.name, n, of } };
        changed();
      }).then((d) => { done = d; }, () => undefined).finally(() => {
        running = false;
        job = { done };
        changed();
      });
    },

    updateAllState() {
      return structuredClone(job);
    },

    async approve(token, on) {
      const answer = await importer.approve(token, on);
      if (answer.ok) changed();
      return answer;
    },

    discard(token) {
      return importer.discard(token);
    },

    // The importer skips the login for an address that came from an invitation (ADR 0050).
    checkForUpdate(id) {
      return importer.stageUpdate(id, { login: true });
    },

    async remove(id) {
      const answer = await importer.remove(id);
      changed();
      return answer;
    },

    onChange(cb) {
      const own = () => cb();
      listeners.add(own);
      return () => { listeners.delete(own); };
    },
  };
}

// The importer's removal listeners, in this order: the microapp's agent tasks are cancelled, its running direct
// commands ended and its remembered ones forgotten, its chosen folders forgotten, its page's web storage cleared
// (decision 16), and its approved server starts forgotten. Six listeners, so one that fails stops none of the others;
// each is safe to run twice, as the importer runs them before uninstall and again after the record is gone.
export function forgetOnRemove(importer: Pick<Importer, "onRemove">, deps: { tasks: Pick<MicroappTasks, "cancelAll">;
  commands: Pick<DirectCommands, "stopAll" | "forgetAll">; folders: Pick<FolderGrants, "forget">;
  storage: { clear(id: string): Promise<void> }; approvals: Pick<Approvals, "forget"> }): () => void {
  const { tasks, commands, folders, storage, approvals } = deps;
  const stops = [
    importer.onRemove((id) => tasks.cancelAll(id)),
    importer.onRemove(async (id) => { commands.stopAll(id); }),
    importer.onRemove((id) => commands.forgetAll(id)),
    importer.onRemove((id) => folders.forget(id)),
    importer.onRemove((id) => storage.clear(id)),
    importer.onRemove((id) => approvals.forget(id)),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
