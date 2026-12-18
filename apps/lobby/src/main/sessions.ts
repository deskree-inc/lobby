// Everything the main process runs for the sessions, without a screen: Lobby's config, the hook endpoint and
// its address files, the glance store and its snapshot, and each harness's hook state. Both paths come in
// through opts, so nothing here reads a real harness file unless the caller names it.
import { randomBytes } from "node:crypto";
import { open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HarnessId, HarnessStatus, SessionRecord, SessionStatus } from "../shared/types";
import { DEFAULT_TASK_MODEL, loadOrCreateConfig, updateConfig, writeIngestAddresses, type LobbyConfig } from "./config";
import { resolveProgram } from "./connectors/resolve-program";
import { startIngestServer, type IngestServer } from "./glance/ingest-server";
import { normalizeClaude } from "./glance/normalize-claude";
import { normalizeCodex } from "./glance/normalize-codex";
import { normalizeCursor } from "./glance/normalize-cursor";
import { normalizeOpencode } from "./glance/normalize-opencode";
import { GlanceStore } from "./glance/store";
import { hookInstaller, type HookInstaller } from "./hooks/installer";
import { opencodeInstaller } from "./hooks/opencode-plugin";
import { claudeCodeTarget, codexTarget, cursorTarget } from "./hooks/targets";
import type { GlanceEvent } from "./glance/state";

export interface SessionsState { records: SessionRecord[]; harnesses: HarnessStatus[] }
export interface SessionsService {
  state(): Promise<SessionsState>;
  onChange(cb: () => void): () => void;            // a record changed, or a harness's hook state did
  harnessPlan(id: HarnessId): Promise<string>;
  harnessConnect(id: HarnessId): Promise<HarnessStatus>;
  harnessDisconnect(id: HarnessId): Promise<HarnessStatus>;
  taskModel(): string;
  setTaskModel(model: string): Promise<void>;
  store: GlanceStore;                              // Task 13 writes Lobby's own sessions through it
  clear(): Promise<void>;                          // empties the list and its snapshot; a harness's next event adds again
  close(): Promise<void>;                          // saves the snapshot, stops the endpoint
}

const HARNESS_IDS: readonly string[] = ["claude-code", "codex", "cursor", "opencode"] satisfies HarnessId[];
const STATUSES: readonly string[] = ["running", "waiting", "idle", "finished", "stale"] satisfies SessionStatus[];
// The model becomes the one argument after --model, so it may not start with a dash or hold a space.
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/;
// How soon Claude Code, not found, is looked for again.
const NOT_FOUND_AGAIN_MS = 60_000;

function isModel(model: string): boolean {
  return model.length >= 1 && model.length <= 100 && MODEL.test(model);
}

// Codex's and Cursor's hook files and OpenCode's settings folder are optional here: a caller that names none offers only
// Claude Code (ADR 0075, 0076).
export async function startSessions(opts: {
  dir: string; claudeSettingsPath: string; codexHooksPath?: string; cursorHooksPath?: string; opencodeConfigDir?: string;
  // Where a harness's desktop app may be, as <name>.app on macOS; none by default, so a test never sees the machine's.
  appFolders?: string[];
  env: NodeJS.ProcessEnv; now(): number;
}): Promise<SessionsService> {
  const { dir } = opts;
  let cfg: LobbyConfig = await loadOrCreateConfig(dir);

  const listeners = new Set<{ cb: () => void }>();
  let closed = false;
  // While a hook event is applied the store's own notice is held back, so the event notifies exactly once.
  let applying = false;
  function notify(): void {
    if (closed) return;
    for (const listener of [...listeners]) {
      try {
        listener.cb();
      } catch {
        // One listener's failure never reaches the endpoint, the sweep or the other listeners.
      }
    }
  }

  const store = new GlanceStore({ now: opts.now, onChange: () => { if (!applying) notify(); } });
  store.load(await readSnapshot(dir));

  // Codex, Cursor and OpenCode: each one's installer, made only when the caller named its file or folder. Each counts as
  // installed when the folder Lobby writes into, or under, exists, which is all connecting needs.
  // Codex, Cursor and OpenCode also need their program or desktop app, as Claude Code needs claude: a folder left by an old install, an editor
  // extension or another tool is not enough (the product owner, 2026-12-17, saw Codex offered on a Mac without it).
  type Other = { installer: HookInstaller; folder: string; programs?: string[]; apps?: string[] };
  const others = new Map<HarnessId, Other>();
  if (opts.codexHooksPath !== undefined) {
    others.set("codex", {
      installer: hookInstaller({ target: codexTarget(opts.codexHooksPath), supportDir: dir }), folder: dirname(opts.codexHooksPath),
      programs: ["codex"], apps: ["Codex.app"],
    });
  }
  if (opts.cursorHooksPath !== undefined) {
    // Cursor's desktop app, now also named Grok Build, or its command-line agent (agent, or the editor's cursor command).
    others.set("cursor", {
      installer: hookInstaller({ target: cursorTarget(opts.cursorHooksPath), supportDir: dir }), folder: dirname(opts.cursorHooksPath),
      programs: ["agent", "cursor"], apps: ["Cursor.app", "Grok Build.app"],
    });
  }
  if (opts.opencodeConfigDir !== undefined) {
    others.set("opencode", {
      installer: opencodeInstaller({ configDir: opts.opencodeConfigDir, supportDir: dir }), folder: opts.opencodeConfigDir,
      programs: ["opencode"], apps: ["OpenCode.app"],
    });
  }

  const NORMALIZERS: Record<HarnessId, (payload: unknown, now: number) => GlanceEvent | null> = {
    "claude-code": normalizeClaude, codex: normalizeCodex, cursor: normalizeCursor, opencode: normalizeOpencode,
  };
  // A harness Lobby was not given a file for is answered by the endpoint and dropped here.
  function onEvent(harness: HarnessId, payload: unknown): void {
    if (closed || !Object.hasOwn(NORMALIZERS, harness)) return;
    if (harness !== "claude-code" && !others.has(harness)) return;
    const e = NORMALIZERS[harness](payload, opts.now());
    if (e === null) return;
    applying = true;
    try {
      store.applyFromHooks(e);
    } finally {
      applying = false;
    }
    // Even an event the store ignores moved the harness's last-hook time.
    notify();
  }


  let server: IngestServer;
  try {
    server = await startIngestServer({ port: cfg.ingestPort, token: cfg.ingestToken, onEvent });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    server = await startIngestServer({ port: 0, token: cfg.ingestToken, onEvent });
  }
  try {
    if (server.port !== cfg.ingestPort) {
      cfg = await updateConfig(dir, (saved) => ({ ...saved, ingestPort: server.port }));
    }
    await writeIngestAddresses(dir, cfg, ["claude-code", ...others.keys()]);
  } catch (error) {
    await server.close();
    throw error;
  }
  store.startSweeping();

  const installer = hookInstaller({ target: claudeCodeTarget(opts.claudeSettingsPath), supportDir: dir });
  // Looked up on first use, and kept once found: a login shell can take seconds, and start never waits on it. Not
  // found is looked up again a minute later at the soonest, so Claude Code installed while Lobby runs shows without a
  // restart, and a page that reads sessions often does not start a login shell each time.
  let program: Promise<string | null> | undefined;
  let lookedAt = 0;

  async function claudeStatus(): Promise<HarnessStatus> {
    if (program !== undefined && (await program) === null && opts.now() - lookedAt >= NOT_FOUND_AGAIN_MS) program = undefined;
    if (program === undefined) {
      lookedAt = opts.now();
      program = resolveProgram("claude", opts.env);
    }
    const status: HarnessStatus = { id: "claude-code", installed: (await program) !== null, hooks: "not-installed" };
    const last = store.lastHookEventAt("claude-code");
    if (last !== undefined) status.lastHookEventAt = last;
    let connected: boolean;
    try {
      connected = await installer.isInstalled();
    } catch (error) {
      status.reason = (error as Error).message;
      return status;
    }
    if (connected) status.hooks = last === undefined ? "installed-silent" : "receiving";
    return status;
  }

  // As for Claude Code: kept once found, looked for again a minute later at the soonest when not.
  const presence = new Map<HarnessId, { at: number; found: Promise<boolean> }>();
  async function present(id: HarnessId, other: Other): Promise<boolean> {
    if (other.programs === undefined) return true;
    const known = presence.get(id);
    if (known !== undefined && ((await known.found) || opts.now() - known.at < NOT_FOUND_AGAIN_MS)) return known.found;
    const found = (async () => {
      for (const app of other.apps ?? []) {
        for (const folder of opts.appFolders ?? []) {
          if ((await stat(join(folder, app)).catch(() => undefined))?.isDirectory()) return true;
        }
      }
      for (const name of other.programs ?? []) if ((await resolveProgram(name, opts.env)) !== null) return true;
      return false;
    })();
    presence.set(id, { at: opts.now(), found });
    return found;
  }

  async function otherStatus(id: HarnessId): Promise<HarnessStatus> {
    const other = others.get(id)!;
    const found = await stat(other.folder).catch(() => undefined);
    const status: HarnessStatus = { id, installed: found?.isDirectory() === true && await present(id, other), hooks: "not-installed" };
    const { installer: other2 } = other;
    const last = store.lastHookEventAt(id);
    if (last !== undefined) status.lastHookEventAt = last;
    let connected: boolean;
    try {
      connected = await other2.isInstalled();
    } catch (error) {
      status.reason = (error as Error).message;
      return status;
    }
    if (connected) status.hooks = last === undefined ? "installed-silent" : "receiving";
    return status;
  }

  function installerFor(id: HarnessId): HookInstaller {
    if (id === "claude-code") return installer;
    const other = others.get(id);
    if (other === undefined) throw new Error("This harness is not supported yet");
    return other.installer;
  }

  function statusOf(id: HarnessId): Promise<HarnessStatus> {
    return id === "claude-code" ? claudeStatus() : otherStatus(id);
  }

  // Codex reads hooks from hooks.json or from [hooks] in config.toml, and not from both in the same folder.
  async function checkCodexConfig(): Promise<void> {
    const folder = others.get("codex")?.folder;
    if (folder === undefined) return;
    const toml = await readFile(join(folder, "config.toml"), "utf8").catch(() => "");
    if (/^[ \t]*\[\[?[ \t]*hooks[ \t]*[.\]]/m.test(toml)) {
      throw new Error("Codex's hooks are set in its config.toml, and Codex wants them in config.toml or hooks.json, not both. Move them to hooks.json, then connect again.");
    }
  }

  let closing: Promise<void> | undefined;

  return {
    store,

    async state() {
      return { records: store.snapshot(), harnesses: [await claudeStatus(), ...await Promise.all([...others.keys()].map(otherStatus))] };
    },

    onChange(cb) {
      const listener = { cb };
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async harnessPlan(id) {
      const plan = await installerFor(id).plan();
      // Codex skips a hook nobody has trusted yet (ADR 0075).
      return id === "codex" ? `${plan}\nCodex runs a new hook only once you trust it: open Codex and type /hooks.` : plan;
    },

    async harnessConnect(id) {
      const chosen = installerFor(id);
      // The page offers Connect only for an installed harness; the main process holds to that too.
      if (id !== "claude-code" && !(await otherStatus(id)).installed) throw new Error("It isn't installed on this computer");
      if (id === "codex") await checkCodexConfig();
      await chosen.install();
      notify();
      return statusOf(id);
    },

    async harnessDisconnect(id) {
      await installerFor(id).remove();
      notify();
      return statusOf(id);
    },

    taskModel() {
      return isModel(cfg.taskModel) ? cfg.taskModel : DEFAULT_TASK_MODEL;
    },

    async setTaskModel(model) {
      if (!isModel(model)) throw new Error("The model name is not valid");
      cfg = await updateConfig(dir, (saved) => ({ ...saved, taskModel: model }));
    },

    // The Privacy page's Clear (widget board plan Task 113). Only the records go: the harnesses' last-hook times and the
    // keys of Lobby's own sessions stay, and nothing outside Lobby's folder is touched. The snapshot is written at once,
    // so a crash after a Clear cannot bring the old list back.
    async clear() {
      store.load([]);
      await writePrivate(dir, "snapshot.json", "[]\n");
      notify();
    },

    close() {
      // A second call writes nothing again and resolves once the first is done.
      if (closing !== undefined) return closing.catch(() => {});
      closed = true;
      closing = (async () => {
        let failure: { error: unknown } | undefined;
        try {
          await writePrivate(dir, "snapshot.json", `${JSON.stringify(store.snapshot())}\n`);
        } catch (error) {
          failure = { error };
        }
        await server.close();
        if (failure !== undefined) throw failure.error;
      })();
      return closing;
    },
  };
}

// The records saved at the last close, each running one now stale. A missing or broken file is no snapshot,
// so a bad saved file never stops Lobby from opening.
async function readSnapshot(dir: string): Promise<SessionRecord[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(dir, "snapshot.json"), "utf8"));
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const records = new Map<string, SessionRecord>();
  for (const entry of raw) {
    const record = savedRecord(entry);
    if (record !== null && !records.has(record.key)) records.set(record.key, record);
  }
  return [...records.values()];
}

// Built field by field, like normalizeClaude builds its event, so no other key in the file is kept.
function savedRecord(value: unknown): SessionRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.harness !== "string" || !HARNESS_IDS.includes(v.harness)) return null;
  if (typeof v.sessionId !== "string" || typeof v.cwd !== "string") return null;
  if (v.key !== `${v.harness}:${v.sessionId}`) return null;
  if (v.origin !== "outside" && v.origin !== "lobby") return null;
  if (typeof v.status !== "string" || !STATUSES.includes(v.status)) return null;
  if (typeof v.lastEventAt !== "number" || !Number.isFinite(v.lastEventAt)) return null;
  if (Object.hasOwn(v, "title") && typeof v.title !== "string") return null;
  if (Object.hasOwn(v, "waitingTool") && typeof v.waitingTool !== "string") return null;

  const status = v.status === "running" ? "stale" : (v.status as SessionStatus);
  const record: SessionRecord = {
    key: v.key, harness: v.harness as HarnessId, sessionId: v.sessionId, cwd: v.cwd, origin: v.origin, status,
    lastEventAt: v.lastEventAt,
  };
  if (typeof v.title === "string") record.title = v.title;
  if (typeof v.waitingTool === "string") record.waitingTool = v.waitingTool;
  return record;
}

// As config.ts writes its files: a new temp file, created 0600 and exclusive, then renamed over the target,
// so the mode holds even when the target already existed with another one.
async function writePrivate(dir: string, name: string, content: string): Promise<void> {
  const target = join(dir, name);
  const temp = join(dir, `.${name}.${randomBytes(8).toString("hex")}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(temp, { force: true });
    throw error;
  }
  await handle.close();
  try {
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
