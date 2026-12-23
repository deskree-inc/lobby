import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_TASK_MODEL, ensureConnectorAddress, loadOrCreateConfig, saveConfig, writeIngestAddresses, type LobbyConfig } from "./config";
import { updateConfig } from "./config";
import { expectMode } from "../../test/mode";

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
    expectMode({ mode: await modeOf(file) }, 0o600);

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
      expectMode({ mode: await modeOf(join(dir, `ingest-${harness}.conf`)) }, 0o600);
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
    expectMode({ mode: await modeOf(file) }, 0o600);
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
    expectMode({ mode: await modeOf(join(dir, "config.json")) }, 0o600);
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

  it("a config.json written before this task loads with neither field", async () => {
    await writeFile(join(dir, "config.json"), JSON.stringify({ ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: "opus" }), { mode: 0o600 });
    const cfg = await loadOrCreateConfig(dir);
    expect(cfg).toEqual({ ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: "opus" });
    expect("connectorPort" in cfg).toBe(false);
    expect("connectorToken" in cfg).toBe(false);
  });

  it("a new config has neither connector field", async () => {
    const cfg = await loadOrCreateConfig(dir);
    expect("connectorPort" in cfg).toBe(false);
    expect("connectorToken" in cfg).toBe(false);
    const saved = JSON.parse(await readFile(join(dir, "config.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(saved).sort()).toEqual(["ingestPort", "ingestToken", "taskModel"]);
  });

  it("ensureConnectorAddress makes both once and returns the same ones after a restart", async () => {
    const file = join(dir, "config.json");
    const created = await loadOrCreateConfig(dir);
    const first = await ensureConnectorAddress(dir, created);
    expect(first).toEqual({ ...created, connectorPort: first.connectorPort, connectorToken: first.connectorToken });
    expect(Number.isInteger(first.connectorPort) && first.connectorPort >= 1 && first.connectorPort <= 65535).toBe(true);
    expect(first.connectorPort).not.toBe(created.ingestPort);

    const before = await stat(file);
    const again = await ensureConnectorAddress(dir, first);
    expect(again).toEqual(first);
    const restarted = await loadOrCreateConfig(dir);
    expect(restarted).toEqual(first);
    const afterRestart = await ensureConnectorAddress(dir, restarted);
    expect(afterRestart).toEqual(first);
    expect((await stat(file)).ino).toBe(before.ino);
    expect(await readdir(dir)).toEqual(["config.json"]);
  });

  it("the token is 64 hex characters and config.json keeps mode 0600", async () => {
    const cfg = await ensureConnectorAddress(dir, await loadOrCreateConfig(dir));
    expect(cfg.connectorToken).toMatch(/^[0-9a-f]{64}$/);
    expect(cfg.connectorToken).not.toBe(cfg.ingestToken);
    expectMode({ mode: await modeOf(join(dir, "config.json")) }, 0o600);
  });

  it("a later saveConfig with a new taskModel keeps both connector fields", async () => {
    const cfg = await ensureConnectorAddress(dir, await loadOrCreateConfig(dir));
    await saveConfig(dir, { ...cfg, taskModel: "opus" });
    expect(await loadOrCreateConfig(dir)).toEqual({ ...cfg, taskModel: "opus" });
    expectMode({ mode: await modeOf(join(dir, "config.json")) }, 0o600);
  });

  it("two ensureConnectorAddress calls started together return one address", async () => {
    const created = await loadOrCreateConfig(dir);
    const [a, b] = await Promise.all([ensureConnectorAddress(dir, created), ensureConnectorAddress(dir, created)]);
    expect(b).toEqual(a);
    expect(await loadOrCreateConfig(dir)).toEqual(a);
  });

  it("a stale config without the connector fields gets the ones already saved", async () => {
    const stale = await loadOrCreateConfig(dir);
    const saved = await ensureConnectorAddress(dir, stale);
    const before = await stat(join(dir, "config.json"));
    expect(await ensureConnectorAddress(dir, stale)).toEqual(saved);
    expect((await stat(join(dir, "config.json"))).ino).toBe(before.ino);
  });

  it("a config file with one connector field, or a broken one, rejects with its path and none of its contents", async () => {
    const file = join(dir, "config.json");
    const base = { ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: "sonnet" };
    const bad = [
      { ...base, connectorPort: 42_000 },
      { ...base, connectorToken: TOKEN_B },
      { ...base, connectorPort: 0, connectorToken: TOKEN_B },
      { ...base, connectorPort: 70_000, connectorToken: TOKEN_B },
      { ...base, connectorPort: 42_000.5, connectorToken: TOKEN_B },
      { ...base, connectorPort: "42000", connectorToken: TOKEN_B },
      { ...base, connectorPort: 42_000, connectorToken: TOKEN_B.toUpperCase() },
      { ...base, connectorPort: 42_000, connectorToken: TOKEN_B.slice(1) },
      { ...base, connectorPort: 42_000, connectorToken: null },
    ].map((cfg) => JSON.stringify(cfg));
    for (const content of bad) {
      await writeFile(file, content);
      const error = await loadOrCreateConfig(dir).then(() => undefined, (e: unknown) => e as Error);
      expect(error).toBeInstanceOf(Error);
      expect(error!.message).toContain(file);
      expect(error!.message).not.toContain(TOKEN_A);
      expect(error!.message.toLowerCase()).not.toContain(TOKEN_B.slice(0, 8));
      expect(error!.cause).toBeUndefined();
      expect(await readFile(file, "utf8")).toBe(content);
    }
  });

  it("a config.json written before this task loads with no agentOn", async () => {
    await writeFile(join(dir, "config.json"), JSON.stringify({ ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: "opus" }), { mode: 0o600 });
    const cfg = await loadOrCreateConfig(dir);
    expect("agentOn" in cfg).toBe(false);
    const fresh = await mkdtemp(join(tmpdir(), "lobby-config-new-"));
    try {
      const created = await loadOrCreateConfig(fresh);
      expect("agentOn" in created).toBe(false);
      expect(Object.keys(JSON.parse(await readFile(join(fresh, "config.json"), "utf8")) as object)).not.toContain("agentOn");
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
  });

  it("agentOn is saved after the connector fields, including an empty list, and loads again", async () => {
    const cfg = await ensureConnectorAddress(dir, await loadOrCreateConfig(dir));
    await saveConfig(dir, { ...cfg, agentOn: ["claude-code"] });
    const saved = JSON.parse(await readFile(join(dir, "config.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(saved)).toEqual(["ingestPort", "ingestToken", "taskModel", "connectorPort", "connectorToken", "agentOn"]);
    expect(await loadOrCreateConfig(dir)).toEqual({ ...cfg, agentOn: ["claude-code"] });
    await saveConfig(dir, { ...cfg, agentOn: [] });
    expect((await loadOrCreateConfig(dir)).agentOn).toEqual([]);
    expectMode({ mode: await modeOf(join(dir, "config.json")) }, 0o600);
  });

  it("an agentOn id this Lobby does not know, as a newer one may save, is dropped and the file still loads", async () => {
    const file = join(dir, "config.json");
    const base = { ingestPort: 41_000, ingestToken: TOKEN_A, taskModel: "sonnet" };
    const cases: [unknown, string[] | undefined][] = [
      [["claude-code", "some-later-agent", "codex"], ["claude-code", "codex"]],
      [["some-later-agent"], []],
      [[1, null, {}, "codex"], ["codex"]],
      ["claude-code", undefined],
      [{}, undefined],
      [null, undefined],
    ];
    for (const [agentOn, loaded] of cases) {
      const content = JSON.stringify({ ...base, agentOn });
      await writeFile(file, content);
      expect(await loadOrCreateConfig(dir)).toEqual({ ...base, ...(loaded === undefined ? {} : { agentOn: loaded }) });
      expect(await readFile(file, "utf8")).toBe(content);
    }
    // The task agent and the task choices drop an id they do not know too.
    await writeFile(file, JSON.stringify({ ...base, taskAgent: "some-later-agent", taskChoices: { "some-later-agent": { model: "x" }, codex: { model: "m" } } }));
    expect(await loadOrCreateConfig(dir)).toEqual({ ...base, taskChoices: { codex: { model: "m" } } });
  });

  it("updateConfig changes what is on disk, one save at a time, and keeps every other field", async () => {
    const stale = await loadOrCreateConfig(dir);
    const withAddress = await ensureConnectorAddress(dir, stale);
    const [a, b] = await Promise.all([
      updateConfig(dir, (saved) => ({ ...saved, taskModel: "opus" })),
      updateConfig(dir, (saved) => ({ ...saved, agentOn: ["claude-code"] })),
    ]);
    expect(a).toEqual({ ...withAddress, taskModel: "opus" });
    expect(b).toEqual({ ...withAddress, taskModel: "opus", agentOn: ["claude-code"] });
    expect(await loadOrCreateConfig(dir)).toEqual(b);
    // A stale copy without the address never writes it away.
    const again = await ensureConnectorAddress(dir, stale);
    expect(again).toEqual({ ...stale, connectorPort: withAddress.connectorPort, connectorToken: withAddress.connectorToken });
    expect(await loadOrCreateConfig(dir)).toEqual(b);
    expect(await readdir(dir)).toEqual(["config.json"]);
  });

  it("ensureConnectorAddress saves the file's own fields with the new address, never the caller's others", async () => {
    const created = await loadOrCreateConfig(dir);
    await saveConfig(dir, { ...created, taskModel: "opus", agentOn: ["claude-code"] });
    const result = await ensureConnectorAddress(dir, { ...created, taskModel: "stale" });
    expect(result.taskModel).toBe("stale");
    expect(await loadOrCreateConfig(dir)).toEqual({
      ...created, taskModel: "opus", agentOn: ["claude-code"], connectorPort: result.connectorPort, connectorToken: result.connectorToken,
    });
  });
});
