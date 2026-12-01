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
}

export const DEFAULT_TASK_MODEL = "sonnet";

const TOKEN = /^[0-9a-f]{64}$/;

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
  const { ingestPort, ingestToken, taskModel } = raw as Record<string, unknown>;
  if (typeof ingestToken !== "string" || !TOKEN.test(ingestToken)) throw invalid();
  if (typeof ingestPort !== "number" || !Number.isInteger(ingestPort) || ingestPort < 1 || ingestPort > 65535) {
    throw invalid();
  }
  return { ingestPort, ingestToken, taskModel: typeof taskModel === "string" ? taskModel : DEFAULT_TASK_MODEL };
}

export async function saveConfig(dir: string, cfg: LobbyConfig): Promise<void> {
  const { ingestPort, ingestToken, taskModel } = cfg;
  await writePrivate(dir, "config.json", `${JSON.stringify({ ingestPort, ingestToken, taskModel }, null, 2)}\n`);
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
