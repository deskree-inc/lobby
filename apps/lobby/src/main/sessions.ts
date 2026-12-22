// Everything the main process runs for the sessions, without a screen: Lobby's config, the hook endpoint and
// its address files, the glance store and its snapshot, and each harness's hook state. Both paths come in
// through opts, so nothing here reads a real harness file unless the caller names it.
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CLAUDE_EFFORTS, TASK_HARNESSES } from "../shared/task-agents";
import { isHarnessId } from "../shared/harness-ids";
import type { HarnessId, HarnessStatus, SessionRecord, SessionStatus } from "../shared/types";
import { CHOICE_VALUE, DEFAULT_TASK_MODEL, loadOrCreateConfig, type TaskChoice, updateConfig, writeIngestAddresses, type LobbyConfig } from "./config";
import { findPresence, PRESENCE, stillThere, type Presence } from "./connectors/detect";
import { startIngestServer, type IngestServer } from "./glance/ingest-server";
import { normalizeAntigravity } from "./glance/normalize-antigravity";
import { normalizeClaude } from "./glance/normalize-claude";
import { normalizeCodex } from "./glance/normalize-codex";
import { normalizeCursor } from "./glance/normalize-cursor";
import { normalizeOpencode } from "./glance/normalize-opencode";
import { GlanceStore } from "./glance/store";
import { antigravityInstaller } from "./hooks/antigravity";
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
  installed(id: HarnessId): Promise<boolean>;      // its program or desktop app is found, looked up as the hooks' rows are
  taskModel(): string;
  setTaskModel(model: string): Promise<void>;
  taskAgent(): HarnessId;                          // the agent Lobby's tasks run on (ADR 0083)
  setTaskAgent(id: HarnessId): Promise<void>;
  taskChoice(id: HarnessId): TaskChoice;           // that agent's saved model and effort; Claude Code's model is taskModel
  setTaskChoice(id: HarnessId, choice: TaskChoice): Promise<void>;
  store: GlanceStore;                              // Task 13 writes Lobby's own sessions through it
  clear(): Promise<void>;                          // empties the list and its snapshot; a harness's next event adds again
  close(): Promise<void>;                          // saves the snapshot, stops the endpoint
}

const STATUSES: readonly string[] = ["running", "waiting", "idle", "finished", "stale"] satisfies SessionStatus[];
// The model becomes the one argument after --model, so it may not start with a dash or hold a space.
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/;
// How soon a harness is looked for again, found or not.
const LOOK_AGAIN_MS = 60_000;

function isModel(model: string): boolean {
  return model.length >= 1 && model.length <= 100 && MODEL.test(model);
}

// Codex's, Cursor's and Antigravity's hook files and OpenCode's settings folder are optional here: a caller that names
// none offers only Claude Code (ADR 0075, 0076, 0085).
export async function startSessions(opts: {
  dir: string; claudeSettingsPath: string; codexHooksPath?: string; cursorHooksPath?: string; opencodeConfigDir?: string;
  antigravityHooksPath?: string;
  // Where a harness's desktop app may be (/Applications on macOS, %LOCALAPPDATA% on Windows); none by default, so a test
  // never sees the machine's.
  appFolders?: string[];
  platform?: NodeJS.Platform;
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

  // Codex, Cursor, OpenCode and Antigravity: each one's installer, made only when the caller named its file or folder. Every harness
  // counts as installed when its program or desktop app is found (ADR 0077, 0082): a folder left by an old install or
  // another tool is not enough, and a harness never run yet, with no folder, still counts.
  type Other = { installer: HookInstaller; folder: string; presence: Presence };
  const others = new Map<HarnessId, Other>();
  if (opts.codexHooksPath !== undefined) {
    others.set("codex", {
      installer: hookInstaller({ target: codexTarget(opts.codexHooksPath), supportDir: dir }), folder: dirname(opts.codexHooksPath),
      presence: PRESENCE.codex,
    });
  }
  if (opts.cursorHooksPath !== undefined) {
    others.set("cursor", {
      installer: hookInstaller({ target: cursorTarget(opts.cursorHooksPath), supportDir: dir }), folder: dirname(opts.cursorHooksPath),
      presence: PRESENCE.cursor,
    });
  }
  if (opts.opencodeConfigDir !== undefined) {
    others.set("opencode", {
      installer: opencodeInstaller({ configDir: opts.opencodeConfigDir, supportDir: dir }), folder: opts.opencodeConfigDir,
      presence: PRESENCE.opencode,
    });
  }
  if (opts.antigravityHooksPath !== undefined) {
    others.set("antigravity", {
      installer: antigravityInstaller({ file: opts.antigravityHooksPath, supportDir: dir }), folder: dirname(opts.antigravityHooksPath),
      presence: PRESENCE.antigravity,
    });
  }

  const NORMALIZERS: Record<HarnessId, (payload: unknown, now: number) => GlanceEvent | null> = {
    "claude-code": normalizeClaude, codex: normalizeCodex, cursor: normalizeCursor, opencode: normalizeOpencode,
    antigravity: normalizeAntigravity,
  };
  // A harness Lobby was not given a file for is answered by the endpoint and dropped here.
  function onEvent(harness: HarnessId, payload: unknown): void {
    if (closed) return;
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
  // Looked up on first use, then again a minute later at the soonest, found or not: a login shell can take seconds, and
  // start never waits on it. So a harness installed or removed while Lobby runs shows without a restart, and a page that
  // reads sessions often does not start a login shell each time.
  // A harness found before is first checked at the path it was found at, so a slow or failing login shell never turns
  // a connected harness into "Not installed".
  const presence = new Map<HarnessId, { at: number; where: Promise<string | null> }>();
  function present(id: HarnessId, which: Presence): Promise<boolean> {
    const known = presence.get(id);
    if (known !== undefined && opts.now() - known.at < LOOK_AGAIN_MS) return known.where.then((where) => where !== null);
    const lookup = () => findPresence(which, { env: opts.env, platform: opts.platform, appFolders: opts.appFolders });
    const where = known === undefined
      ? lookup()
      : known.where.then(async (before) => before !== null && await stillThere(before) ? before : lookup());
    presence.set(id, { at: opts.now(), where });
    return where.then((found) => found !== null);
  }

  async function claudeStatus(): Promise<HarnessStatus> {
    const status: HarnessStatus = { id: "claude-code", installed: await present("claude-code", PRESENCE["claude-code"]), hooks: "not-installed" };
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

  async function otherStatus(id: HarnessId): Promise<HarnessStatus> {
    const other = others.get(id)!;
    const status: HarnessStatus = { id, installed: await present(id, other.presence), hooks: "not-installed" };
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
      // An installed harness never run yet has no folder of its own: Lobby makes it, empty, as the harness would.
      const folder = id === "claude-code" ? dirname(opts.claudeSettingsPath) : others.get(id)?.folder;
      if (folder !== undefined && (id === "claude-code" ? (await claudeStatus()).installed : true)) await mkdir(folder, { recursive: true });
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

    installed(id) {
      return present(id, PRESENCE[id]);
    },

    taskModel() {
      return isModel(cfg.taskModel) ? cfg.taskModel : DEFAULT_TASK_MODEL;
    },

    async setTaskModel(model) {
      if (!isModel(model)) throw new Error("The model name is not valid");
      cfg = await updateConfig(dir, (saved) => ({ ...saved, taskModel: model }));
    },

    taskAgent() {
      return cfg.taskAgent !== undefined && TASK_HARNESSES.includes(cfg.taskAgent) ? cfg.taskAgent : "claude-code";
    },

    async setTaskAgent(id) {
      if (!TASK_HARNESSES.includes(id)) throw new Error("That agent can't run Lobby's tasks");
      cfg = await updateConfig(dir, (saved) => ({ ...saved, taskAgent: id }));
    },

    taskChoice(id) {
      const choice = cfg.taskChoices?.[id] ?? {};
      if (id !== "claude-code") return { ...choice };
      // Claude Code's effort becomes the argument after --effort, so only its own levels are kept.
      const effort = (CLAUDE_EFFORTS as readonly string[]).includes(choice.effort ?? "") ? choice.effort : undefined;
      return { model: isModel(cfg.taskModel) ? cfg.taskModel : DEFAULT_TASK_MODEL, ...(effort === undefined ? {} : { effort }) };
    },

    async setTaskChoice(id, choice) {
      if (!TASK_HARNESSES.includes(id)) throw new Error("That agent can't run Lobby's tasks");
      const valid = (v: unknown) => v === undefined || (typeof v === "string" && CHOICE_VALUE.test(v));
      if (!valid(choice.model) || !valid(choice.effort)) throw new Error("The model or effort is not valid");
      if (id === "claude-code") {
        if (choice.model !== undefined && !isModel(choice.model)) throw new Error("The model name is not valid");
        if (choice.effort !== undefined && !(CLAUDE_EFFORTS as readonly string[]).includes(choice.effort)) throw new Error("The effort is not valid");
      }
      const next: TaskChoice = {
        ...(choice.model === undefined || id === "claude-code" ? {} : { model: choice.model }),
        ...(choice.effort === undefined ? {} : { effort: choice.effort }),
      };
      cfg = await updateConfig(dir, (saved) => ({
        ...saved,
        ...(id === "claude-code" && choice.model !== undefined ? { taskModel: choice.model } : {}),
        taskChoices: { ...saved.taskChoices, [id]: next },
      }));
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
  if (!isHarnessId(v.harness)) return null;
  if (typeof v.sessionId !== "string" || typeof v.cwd !== "string") return null;
  if (v.key !== `${v.harness}:${v.sessionId}`) return null;
  if (v.origin !== "outside" && v.origin !== "lobby") return null;
  if (typeof v.status !== "string" || !STATUSES.includes(v.status)) return null;
  if (typeof v.lastEventAt !== "number" || !Number.isFinite(v.lastEventAt)) return null;
  if (Object.hasOwn(v, "title") && typeof v.title !== "string") return null;
  if (Object.hasOwn(v, "waitingTool") && typeof v.waitingTool !== "string") return null;

  const status = v.status === "running" ? "stale" : (v.status as SessionStatus);
  const record: SessionRecord = {
    key: v.key, harness: v.harness, sessionId: v.sessionId, cwd: v.cwd, origin: v.origin, status,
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
