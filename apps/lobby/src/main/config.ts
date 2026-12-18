// Lobby's own settings, at app.getPath("userData")/config.json. That file and the ingest-<harness>.conf
// address files are the only places the ingest port and token are stored, all of them mode 0600.
import { randomBytes } from "node:crypto";
import { open, readFile, rename, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import type { HarnessId } from "../shared/types";

export interface LobbyConfig {
  ingestPort: number; ingestToken: string; // token: 64 hex chars
  taskModel: string;                       // passed as --model to every claude Lobby launches (Task 12)
  connectorPort?: number; connectorToken?: string; // token: 64 hex chars; both absent until first asked for
  agentOn?: HarnessId[];                                      // the harnesses whose "Let my agent operate Lobby" switch is on
  taskAgent?: HarnessId;                                      // the agent Lobby's tasks run on; absent: Claude Code (ADR 0083)
  // Each agent's model and effort for those tasks, as the agent names them. Claude Code's model is taskModel.
  taskChoices?: Partial<Record<HarnessId, TaskChoice>>;
}

export interface TaskChoice { model?: string; effort?: string }

export const DEFAULT_TASK_MODEL = "sonnet";

const TOKEN = /^[0-9a-f]{64}$/;
const HARNESS_IDS: readonly string[] = ["claude-code", "codex", "cursor", "opencode"] satisfies HarnessId[];

export async function loadOrCreateConfig(dir: string): Promise<LobbyConfig> {
  const file = join(dir, "config.json");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const cfg = { ingestPort: await freePort(), ingestToken: randomBytes(32).toString("hex"), taskModel: DEFAULT_TASK_MODEL };
    await saveConfig(dir, cfg);
    return cfg;
  }

  // A broken file is never regenerated, which would rotate the token, and its contents never reach the error.
  const invalid = () => new Error(`Lobby's config file is not valid: ${file}`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw invalid();
  const { ingestPort, ingestToken, taskModel, connectorPort, connectorToken, agentOn, taskAgent, taskChoices } = raw as Record<string, unknown>;
  if (typeof ingestToken !== "string" || !TOKEN.test(ingestToken)) throw invalid();
  if (!isPort(ingestPort)) throw invalid();
  const cfg: LobbyConfig = { ingestPort, ingestToken, taskModel: typeof taskModel === "string" ? taskModel : DEFAULT_TASK_MODEL };
  if (agentOn !== undefined) {
    if (!Array.isArray(agentOn) || !agentOn.every((id) => typeof id === "string" && HARNESS_IDS.includes(id))) throw invalid();
    cfg.agentOn = agentOn as HarnessId[];
  }
  // Preferences: one that is not valid is left out, never a reason to refuse the file.
  if (typeof taskAgent === "string" && HARNESS_IDS.includes(taskAgent)) cfg.taskAgent = taskAgent as HarnessId;
  const choices = readChoices(taskChoices);
  if (choices !== undefined) cfg.taskChoices = choices;
  // The connector's address is both fields or neither.
  if (connectorPort === undefined && connectorToken === undefined) return cfg;
  if (!isPort(connectorPort) || typeof connectorToken !== "string" || !TOKEN.test(connectorToken)) throw invalid();
  return { ...cfg, connectorPort, connectorToken };
}

export async function saveConfig(dir: string, cfg: LobbyConfig): Promise<void> {
  const { ingestPort, ingestToken, taskModel, connectorPort, connectorToken, agentOn, taskAgent, taskChoices } = cfg;
  const saved: Record<string, unknown> = connectorPort !== undefined && connectorToken !== undefined
    ? { ingestPort, ingestToken, taskModel, connectorPort, connectorToken }
    : { ingestPort, ingestToken, taskModel };
  if (agentOn !== undefined) saved.agentOn = agentOn;
  if (taskAgent !== undefined) saved.taskAgent = taskAgent;
  if (taskChoices !== undefined) saved.taskChoices = taskChoices;
  await writePrivate(dir, "config.json", `${JSON.stringify(saved, null, 2)}\n`);
}

type WithConnector = LobbyConfig & { connectorPort: number; connectorToken: string };

const configQueues = new Map<string, Promise<unknown>>(); // by config folder

// Runs one change to a folder's config.json after every one started before it, so no two saves interleave.
function queued<T>(dir: string, change: () => Promise<T>): Promise<T> {
  const run = (configQueues.get(dir) ?? Promise.resolve()).then(change);
  const settled = run.catch(() => {});
  configQueues.set(dir, settled);
  void settled.then(() => {
    if (configQueues.get(dir) === settled) configQueues.delete(dir);
  });
  return run;
}

// The one way to save config.json: what is on disk is loaded on the queue, changed and saved, so a caller's
// stale copy never writes back a field someone else saved.
export function updateConfig(dir: string, change: (saved: LobbyConfig) => LobbyConfig): Promise<LobbyConfig> {
  return queued(dir, async () => {
    const next = change(await loadOrCreateConfig(dir));
    await saveConfig(dir, next);
    return next;
  });
}

// The connector's port and token, made and saved the first time and the saved ones after that. Calls for one
// folder run one after another, and a saved address always wins over the caller's copy, so the token is never
// rotated by accident.
export function ensureConnectorAddress(dir: string, cfg: LobbyConfig): Promise<LobbyConfig & { connectorPort: number; connectorToken: string }> {
  return queued(dir, () => makeConnectorAddress(dir, cfg));
}

// Runs on the queue already. A new address is saved with what is on disk, never the caller's other fields.
async function makeConnectorAddress(dir: string, cfg: LobbyConfig): Promise<WithConnector> {
  if (hasConnector(cfg)) return cfg;
  const saved = await loadOrCreateConfig(dir);
  if (hasConnector(saved)) return { ...cfg, connectorPort: saved.connectorPort, connectorToken: saved.connectorToken };
  let connectorPort = await freePort();
  while (connectorPort === cfg.ingestPort || connectorPort === saved.ingestPort) connectorPort = await freePort();
  const address = { connectorPort, connectorToken: randomBytes(32).toString("hex") };
  await saveConfig(dir, { ...saved, ...address });
  return { ...cfg, ...address };
}

function hasConnector(cfg: LobbyConfig): cfg is WithConnector {
  return cfg.connectorPort !== undefined && cfg.connectorToken !== undefined;
}

// A model or effort name as an agent gives it: short, printable, and never the start of a command-line option.
export const CHOICE_VALUE = /^[A-Za-z0-9][\x21-\x7e]{0,199}$/;

function readChoices(raw: unknown): Partial<Record<HarnessId, TaskChoice>> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: Partial<Record<HarnessId, TaskChoice>> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!HARNESS_IDS.includes(id) || typeof value !== "object" || value === null) continue;
    const { model, effort } = value as Record<string, unknown>;
    const choice: TaskChoice = {};
    if (typeof model === "string" && CHOICE_VALUE.test(model)) choice.model = model;
    if (typeof effort === "string" && CHOICE_VALUE.test(effort)) choice.effort = effort;
    out[id as HarnessId] = choice;
  }
  return out;
}

function isPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

export async function writeIngestAddresses(dir: string, cfg: LobbyConfig, harnesses: HarnessId[]): Promise<void> {
  for (const harness of harnesses) {
    const url = `http://127.0.0.1:${cfg.ingestPort}/hooks/${harness}/${cfg.ingestToken}`;
    await writePrivate(dir, `ingest-${harness}.conf`, `url = "${url}"\n`);
  }
}

// A new temp file, created 0600 and exclusive so it is never readable by others, then renamed over the
// target: the mode holds even when the target already existed with another one.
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

// Asks the OS for a free loopback port.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}
