import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_TASK_MODEL, loadOrCreateConfig, saveConfig, writeIngestAddresses, type LobbyConfig } from "./config";

// Made-up test values, never a real token.
const TOKEN_A = "a".repeat(64);
const TOKEN_B = "0123456789abcdef".repeat(4);

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-config-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function modeOf(file: string): Promise<number> {
  return (await stat(file)).mode & 0o777;
}

describe("config", () => {
  it("created once with a 64-hex token and mode 0600, and reused on the next load", async () => {
    const file = join(dir, "config.json");
    const first = await loadOrCreateConfig(dir);
    expect(first.ingestToken).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isInteger(first.ingestPort) && first.ingestPort >= 1 && first.ingestPort <= 65535).toBe(true);
    expect(await modeOf(file)).toBe(0o600);

    const before = await stat(file);
    const second = await loadOrCreateConfig(dir);
    expect(second).toEqual(first);
    // A rewrite goes through rename, which would give the file a new inode.
    expect((await stat(file)).ino).toBe(before.ino);
    // Only config.json is left: the temp file was renamed over it.
    expect(await readdir(dir)).toEqual(["config.json"]);
  });

  it("writeIngestAddresses writes one address file per harness with mode 0600", async () => {
    const cfg: LobbyConfig = { ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: "sonnet" };
    await writeIngestAddresses(dir, cfg, ["claude-code", "codex", "cursor"]);
    expect((await readdir(dir)).sort()).toEqual(["ingest-claude-code.conf", "ingest-codex.conf", "ingest-cursor.conf"]);
    for (const harness of ["claude-code", "codex", "cursor"]) {
      expect(await modeOf(join(dir, `ingest-${harness}.conf`)), harness).toBe(0o600);
    }
  });

  it('an address file holds exactly one line of the form url = "http://127.0.0.1:<port>/hooks/<harness>/<token>"', async () => {
    const cfg: LobbyConfig = { ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: "sonnet" };
    await writeIngestAddresses(dir, cfg, ["claude-code", "codex"]);
    for (const harness of ["claude-code", "codex"]) {
      const content = await readFile(join(dir, `ingest-${harness}.conf`), "utf8");
      expect(content === `url = "http://127.0.0.1:41000/hooks/${harness}/${TOKEN_A}"\n`, harness).toBe(true);
    }
  });

  it("a second call with a new port rewrites the address files", async () => {
    const file = join(dir, "ingest-claude-code.conf");
    // An existing file with a looser mode still ends up 0600.
    await writeFile(file, "old\n", { mode: 0o644 });
    await writeIngestAddresses(dir, { ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: "sonnet" }, ["claude-code"]);
    await writeIngestAddresses(dir, { ingestPort: 42_000, ingestToken: TOKEN_B, taskModel: "sonnet" }, ["claude-code"]);
    const content = await readFile(file, "utf8");
    expect(content === `url = "http://127.0.0.1:42000/hooks/claude-code/${TOKEN_B}"\n`).toBe(true);
    expect(await modeOf(file)).toBe(0o600);
    expect(await readdir(dir)).toEqual(["ingest-claude-code.conf"]);
  });

  it("a new config has taskModel DEFAULT_TASK_MODEL", async () => {
    expect(DEFAULT_TASK_MODEL).toBe("sonnet");
    expect((await loadOrCreateConfig(dir)).taskModel).toBe(DEFAULT_TASK_MODEL);
  });

  it("a config file written without taskModel loads with the default", async () => {
    await writeFile(join(dir, "config.json"), JSON.stringify({ ingestPort: 41_000, ingestToken: TOKEN_A }), { mode: 0o600 });
    expect(await loadOrCreateConfig(dir)).toEqual({ ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: DEFAULT_TASK_MODEL });
    await writeFile(join(dir, "config.json"), JSON.stringify({ ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: 3 }));
    expect((await loadOrCreateConfig(dir)).taskModel).toBe(DEFAULT_TASK_MODEL);
  });

  it("saveConfig keeps mode 0600 and the next load returns the saved taskModel", async () => {
    const created = await loadOrCreateConfig(dir);
    await saveConfig(dir, { ...created, taskModel: "opus" });
    expect(await modeOf(join(dir, "config.json"))).toBe(0o600);
    expect(await loadOrCreateConfig(dir)).toEqual({ ...created, taskModel: "opus" });
    expect(await readdir(dir)).toEqual(["config.json"]);
  });

  it("a broken config file rejects with its path and none of its contents", async () => {
    const file = join(dir, "config.json");
    const bad = [
      `{"ingestPort": 41000, "ingestToken": "${TOKEN_A}"`,
      JSON.stringify({ ingestPort: 41_000, ingestToken: "abc" }),
      JSON.stringify({ ingestPort: 41_000, ingestToken: TOKEN_A.toUpperCase() }),
      JSON.stringify({ ingestPort: 0, ingestToken: TOKEN_A }),
      JSON.stringify({ ingestPort: 70_000, ingestToken: TOKEN_A }),
      JSON.stringify({ ingestPort: 41_000.5, ingestToken: TOKEN_A }),
      JSON.stringify([TOKEN_A]),
    ];
    for (const content of bad) {
      await writeFile(file, content);
      const error = await loadOrCreateConfig(dir).then(() => undefined, (e: unknown) => e as Error);
      expect(error).toBeInstanceOf(Error);
      expect(error!.message).toContain(file);
      expect(error!.message).not.toContain(TOKEN_A);
      expect(error!.message.toLowerCase()).not.toContain(TOKEN_A.slice(0, 8));
      expect(error!.cause).toBeUndefined();
      // The file is left as it was, not regenerated.
      expect(await readFile(file, "utf8")).toBe(content);
    }
  });
});
