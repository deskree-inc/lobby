import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HarnessId, SessionRecord } from "../shared/types";
import { startSessions, type SessionsService } from "./sessions";
import { ensureConnectorAddress, loadOrCreateConfig, updateConfig } from "./config";
import { expectMode } from "../../test/mode";

const FIXTURES = fileURLToPath(new URL("../../test/fixtures/claude-code/hooks/", import.meta.url));
const SUFFIX = 'hook-forward.sh" claude-code';

type Json = Record<string, unknown>;

function fixture(name: string, fields: Json = {}): Json {
  return { ...(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as Json), ...fields };
}

let root: string;
let dir: string;
let settings: string;
let bin: string;
let env: NodeJS.ProcessEnv;
let clock: number;
let started: SessionsService[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-sessions-"));
  dir = join(root, "data");
  bin = join(root, "bin");
  await mkdir(dir);
  await mkdir(bin);
  await mkdir(join(root, "claude"));
  settings = join(root, "claude", "settings.json");
  // Built here, never the test runner's own: an empty PATH folder and no SHELL, so no claude is found.
  env = { PATH: bin };
  clock = 1_000_000;
  started = [];
});

afterEach(async () => {
  for (const service of started) await service.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
});

async function start(): Promise<SessionsService> {
  const service = await startSessions({ dir, claudeSettingsPath: settings, env, now: () => clock });
  started.push(service);
  return service;
}

async function savedConfig(): Promise<{ ingestPort: number; ingestToken: string; taskModel: string }> {
  return JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
}

// A plain node:http post, so Host is 127.0.0.1:<port> and no Origin is sent.
async function post(payload: unknown, harness: HarnessId = "claude-code"): Promise<number> {
  const { ingestPort, ingestToken } = await savedConfig();
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1", port: ingestPort, agent: false, method: "POST",
      path: `/hooks/${harness}/${ingestToken}`, headers: { "content-type": "application/json" },
    }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(JSON.stringify(payload));
  });
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

describe("the sessions service", () => {
  it("a PermissionRequest fixture posted to the endpoint shows as waiting with its tool's name, and SessionEnd removes it", async () => {
    const service = await start();
    expect(await post(fixture("PermissionRequest"))).toBe(200);
    expect((await service.state()).records).toMatchObject([
      { key: "claude-code:00000000-0000-4000-8000-000000000001", origin: "outside", status: "waiting",
        waitingTool: "Write", lastEventAt: clock },
    ]);
    expect(await post(fixture("SessionEnd"))).toBe(200);
    expect((await service.state()).records).toEqual([]);
  });

  it("a Stop fixture with a session_title shows as idle", async () => {
    const service = await start();
    await post(fixture("Stop", { session_title: "<scrubbed>" }));
    expect((await service.state()).records).toMatchObject([{ status: "idle", title: "<scrubbed>" }]);
  });

  it("onChange fires once per posted event", async () => {
    const service = await start();
    let calls = 0;
    const stop = service.onChange(() => calls++);
    for (const name of ["SessionStart", "UserPromptSubmit", "PermissionRequest", "PostToolUse", "Stop"]) {
      await post(fixture(name));
    }
    expect(calls).toBe(5);
    // A payload that does not normalise changes nothing.
    await post({ hook_event_name: "Unknown" });
    expect(calls).toBe(5);

    // A session Lobby started: its own event notifies once, and a hook event the store ignores still notifies
    // once, because the harness's last-hook time moved.
    const lobbys = "00000000-0000-4000-8000-000000000009";
    service.store.applyFromLobby({ harness: "claude-code", sessionId: lobbys, cwd: "/work/a", at: clock, kind: "started" });
    expect(calls).toBe(6);
    await post(fixture("UserPromptSubmit", { session_id: lobbys }));
    expect(calls).toBe(7);
    expect((await service.state()).records.find((r) => r.sessionId === lobbys)?.status).toBe("idle");

    stop();
    await post(fixture("SessionEnd"));
    expect(calls).toBe(7);
  });

  it("before connecting a harness is not-installed, after connecting installed-silent, and after one event receiving", async () => {
    const service = await start();
    let calls = 0;
    service.onChange(() => calls++);
    expect((await service.state()).harnesses).toEqual([{ id: "claude-code", installed: false, hooks: "not-installed" }]);

    const connected = await service.harnessConnect("claude-code");
    expect(connected).toEqual({ id: "claude-code", installed: false, hooks: "installed-silent" });
    expect((await service.state()).harnesses).toEqual([connected]);
    expect(calls).toBe(1);

    clock += 5_000;
    await post(fixture("SessionStart"));
    expect((await service.state()).harnesses).toEqual([
      { id: "claude-code", installed: false, hooks: "receiving", lastHookEventAt: clock },
    ]);
    expect(calls).toBe(2);

    const disconnected = await service.harnessDisconnect("claude-code");
    expect(disconnected).toEqual({ id: "claude-code", installed: false, hooks: "not-installed", lastHookEventAt: clock });
    expect(calls).toBe(3);
  });

  it("harnessConnect changes the settings file only as harnessPlan said, and harnessDisconnect leaves it equal, as parsed JSON, to what it was", async () => {
    const before = {
      model: "a-model",
      hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done" }] }] },
      other: [1, 2],
    };
    await writeFile(settings, JSON.stringify(before, null, 2));
    const service = await start();

    const plan = await service.harnessPlan("claude-code");
    expect(plan).toContain(settings);
    expect(plan).toContain(join(dir, "hook-forward.sh"));
    expect(plan).toContain("with a timeout of 2 seconds, in the background (async).");
    const command = /^Each hook runs: (.+)$/m.exec(plan)?.[1];
    expect(command?.endsWith(SUFFIX)).toBe(true);
    const events = [...plan.matchAll(/^ {2}(\S+)(?: \(matcher: (.+)\))?$/gm)].map((m) => ({ name: m[1], matcher: m[2] }));
    expect(events).toHaveLength(10);

    // What the plan says: one group per listed event, appended after any existing ones, and nothing else.
    const expected = structuredClone(before) as Json & { hooks: Record<string, unknown[]> };
    for (const event of events) {
      const handler = { type: "command", command, timeout: 2, async: true };
      const group = event.matcher === undefined ? { hooks: [handler] } : { matcher: event.matcher, hooks: [handler] };
      (expected.hooks[event.name] ??= []).push(group);
    }

    await service.harnessConnect("claude-code");
    expect(JSON.parse(await readFile(settings, "utf8"))).toEqual(expected);
    // A second connect changes nothing more.
    await service.harnessConnect("claude-code");
    expect(JSON.parse(await readFile(settings, "utf8"))).toEqual(expected);

    await service.harnessDisconnect("claude-code");
    expect(JSON.parse(await readFile(settings, "utf8"))).toEqual(before);
  });

  it("a settings file that did not exist before holds no Lobby entry after disconnect", async () => {
    const service = await start();
    await service.harnessConnect("claude-code");
    expect(await readFile(settings, "utf8")).toContain("hook-forward.sh");
    await service.harnessDisconnect("claude-code");
    const left = (await exists(settings)) ? await readFile(settings, "utf8") : "";
    expect(left).not.toContain("hook-forward.sh");
    expect((await service.state()).harnesses[0].hooks).toBe("not-installed");
  });

  it("a harness whose program is not found is installed false", async () => {
    const service = await start();
    expect((await service.state()).harnesses[0].installed).toBe(false);
    await service.close();

    // The same folder with a claude program in the PATH folder: a new service finds it.
    await writeFile(join(bin, "claude"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "claude"), 0o755);
    const found = await start();
    expect((await found.state()).harnesses[0].installed).toBe(true);
  });

  it("with no hook file named for them, Codex and Cursor reject", async () => {
    const service = await start();
    let calls = 0;
    service.onChange(() => calls++);
    await expect(service.harnessPlan("cursor")).rejects.toThrow("This harness is not supported yet");
    await expect(service.harnessConnect("codex")).rejects.toThrow("This harness is not supported yet");
    await expect(service.harnessDisconnect("cursor")).rejects.toThrow("This harness is not supported yet");
    expect(calls).toBe(0);
    expect(await exists(settings)).toBe(false);
  });

  it("close writes snapshot.json with mode 0600, and a restart loads it with running records marked stale", async () => {
    const file = join(dir, "snapshot.json");
    await writeFile(file, "[]");
    await chmod(file, 0o644);

    const service = await start();
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    await post(fixture("UserPromptSubmit", { session_id: id(1) }));
    await post(fixture("Stop", { session_id: id(2), session_title: "<scrubbed>" }));
    await post(fixture("PermissionRequest", { session_id: id(3) }));
    await service.close();

    expectMode((await stat(file)), 0o600);
    const text = await readFile(file, "utf8");
    expect(text).not.toContain((await savedConfig()).ingestToken);
    const saved = JSON.parse(text) as SessionRecord[];
    expect(saved.map((r) => r.status)).toEqual(["running", "idle", "waiting"]);

    const restarted = await start();
    expect((await restarted.state()).records).toEqual(
      saved.map((r) => (r.status === "running" ? { ...r, status: "stale" } : r)),
    );
  });

  it("a saved port that is taken is replaced, saved, and written to the address file", async () => {
    await (await start()).close();
    const first = await savedConfig();

    const holder: Server = createServer();
    await new Promise<void>((resolve, reject) => {
      holder.once("error", reject);
      holder.listen(first.ingestPort, "127.0.0.1", () => resolve());
    });
    try {
      const service = await start();
      const now = await savedConfig();
      expect(now.ingestPort).not.toBe(first.ingestPort);
      expect(now.ingestToken).toBe(first.ingestToken);
      expect(now.taskModel).toBe(first.taskModel);
      expect(await readFile(join(dir, "ingest-claude-code.conf"), "utf8")).toContain(`127.0.0.1:${now.ingestPort}`);
      expect(await post(fixture("SessionStart"))).toBe(200);
      expect((await service.state()).records).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  });

  it("the task agent and each agent's model and effort are in config.json after a restart (ADR 0083)", async () => {
    const service = await start();
    expect(service.taskAgent()).toBe("claude-code");
    await service.setTaskAgent("opencode");
    await service.setTaskChoice("opencode", { model: "fake/fake", effort: "high" });
    await service.setTaskChoice("claude-code", { model: "opus", effort: "max" });
    await service.close();

    const restarted = await start();
    expect(restarted.taskAgent()).toBe("opencode");
    expect(restarted.taskChoice("opencode")).toEqual({ model: "fake/fake", effort: "high" });
    expect(restarted.taskChoice("claude-code")).toEqual({ model: "opus", effort: "max" });
    expect(restarted.taskModel()).toBe("opus");
    await restarted.setTaskChoice("opencode", {});
    expect(restarted.taskChoice("opencode")).toEqual({});
  });

  it("an agent Lobby does not know, and a model or effort that is not valid, are refused", async () => {
    const service = await start();
    await expect(service.setTaskAgent("some-other-agent" as HarnessId)).rejects.toThrow("can't run Lobby's tasks");
    await expect(service.setTaskChoice("claude-code", { effort: "huge" })).rejects.toThrow("not valid");
    await expect(service.setTaskChoice("cursor", { model: "-x" })).rejects.toThrow("not valid");
    await expect(service.setTaskChoice("cursor", { model: "a b" })).rejects.toThrow("not valid");
    expect(service.taskAgent()).toBe("claude-code");
    expect(service.taskChoice("cursor")).toEqual({});
  });

  it("setTaskModel is in config.json after a restart", async () => {
    const service = await start();
    expect(service.taskModel()).toBe("sonnet");
    const token = (await savedConfig()).ingestToken;
    await service.setTaskModel("opus");
    expect(service.taskModel()).toBe("opus");
    await service.close();

    const restarted = await start();
    expect(restarted.taskModel()).toBe("opus");
    expect((await savedConfig()).ingestToken).toBe(token);
  });

  it("startSessions touches no harness file", async () => {
    await (await start()).close();
    expect(await exists(settings)).toBe(false);

    const bytes = Buffer.from('{\n  "model": "a-model"\n}\n');
    await writeFile(settings, bytes);
    await utimes(settings, new Date(1_000_000_000), new Date(1_000_000_000));
    const mtime = (await stat(settings)).mtimeMs;
    await (await start()).close();
    expect(await readFile(settings)).toEqual(bytes);
    expect((await stat(settings)).mtimeMs).toBe(mtime);

    expect(await readdir(join(root, "claude"))).toEqual(["settings.json"]);
    expect((await readdir(dir)).filter((name) => name === "hook-forward.sh" || name.endsWith(".lobby-backup"))).toEqual([]);
  });

  it("a broken snapshot.json counts as no snapshot and a record of the wrong shape is dropped", async () => {
    const file = join(dir, "snapshot.json");
    for (const broken of ["not json", "{}", "null"]) {
      await writeFile(file, broken);
      const service = await start();
      expect((await service.state()).records).toEqual([]);
      await service.close();
    }

    const good: SessionRecord = {
      key: "claude-code:s1", harness: "claude-code", sessionId: "s1", cwd: "/work/a", title: "a title",
      origin: "outside", status: "waiting", waitingTool: "Bash", lastEventAt: 5,
    };
    const second: SessionRecord = {
      key: "claude-code:s2", harness: "claude-code", sessionId: "s2", cwd: "/work/b", origin: "lobby",
      status: "running", lastEventAt: 6,
    };
    await writeFile(file, JSON.stringify([
      { ...good, extra: "dropped" },
      { ...good, cwd: "/work/repeated" },             // the same key again: the first is kept
      second,
      { ...good, key: "claude-code:other" },          // key does not match
      { ...good, key: "nobody:s1", harness: "nobody" },
      { ...good, key: "claude-code:s3", sessionId: "s3", status: "lost" },
      { ...good, key: "claude-code:s4", sessionId: "s4", origin: "elsewhere" },
      { ...good, key: "claude-code:s5", sessionId: "s5", lastEventAt: "5" },
      { ...good, key: "claude-code:s6", sessionId: "s6", title: 7 },
      { ...good, key: "claude-code:s7", sessionId: "s7", waitingTool: null },
      { ...good, key: "claude-code:s8", sessionId: "s8", cwd: undefined },
      "a string",
      null,
    ]));
    const service = await start();
    expect((await service.state()).records).toEqual([good, { ...second, status: "stale" }]);
  });

  it("a settings file that is not a JSON object shows not-installed with a reason, and state does not reject", async () => {
    await writeFile(settings, "[1, 2]");
    const service = await start();
    const { harnesses } = await service.state();
    expect(harnesses).toEqual([{
      id: "claude-code", installed: false, hooks: "not-installed",
      reason: `The hook settings file is not a valid JSON object: ${settings}`,
    }]);
    await expect(service.harnessConnect("claude-code")).rejects.toThrow("not a valid JSON object");
    expect(await readFile(settings, "utf8")).toBe("[1, 2]");
  });

  it("setTaskModel refuses an empty value, a leading dash, whitespace and control characters, and leaves config.json unchanged", async () => {
    const service = await start();
    const file = join(dir, "config.json");
    const bytes = await readFile(file);
    for (const bad of ["", "-x", "--model", "a b", " opus", "opus\n", "a\u0007", "a\u0000", "x".repeat(101)]) {
      await expect(service.setTaskModel(bad)).rejects.toThrow("The model name is not valid");
    }
    expect(await readFile(file)).toEqual(bytes);
    expect(service.taskModel()).toBe("sonnet");
    await service.setTaskModel("claude-sonnet-4-5[1m]");
    expect(service.taskModel()).toBe("claude-sonnet-4-5[1m]");
    await service.close();

    // A hand-edited model that is not valid reads as the default, and the file is left as it is.
    await writeFile(file, JSON.stringify({ ...(await savedConfig()), taskModel: "-x" }));
    const edited = await readFile(file);
    const restarted = await start();
    expect(restarted.taskModel()).toBe("sonnet");
    expect(await readFile(file)).toEqual(edited);
  });

  it("a listener that throws does not stop the endpoint or the other listeners", async () => {
    const service = await start();
    let calls = 0;
    service.onChange(() => {
      throw new Error("a listener fails");
    });
    service.onChange(() => calls++);
    expect(await post(fixture("SessionStart"))).toBe(200);
    expect(await post(fixture("UserPromptSubmit"))).toBe(200);
    expect(calls).toBe(2);
    expect((await service.state()).records).toMatchObject([{ status: "running" }]);

    await service.close();
    // Closed: nothing is called again, and a second close resolves.
    service.store.applyFromLobby({ harness: "claude-code", sessionId: "s9", cwd: "/work/a", at: clock, kind: "started" });
    await expect(service.close()).resolves.toBeUndefined();
    expect(calls).toBe(2);
  });

  it("a payload posted for a harness with no hook file named changes nothing", async () => {
    const service = await start();
    let calls = 0;
    service.onChange(() => calls++);
    expect(await post(fixture("SessionStart"), "cursor")).toBe(200);
    expect(await post(fixture("SessionStart"), "codex")).toBe(200);
    expect(await post({ not: "a hook" })).toBe(200);
    expect(calls).toBe(0);
    expect(await service.state()).toEqual({
      records: [],
      harnesses: [{ id: "claude-code", installed: false, hooks: "not-installed" }],
    });
  });

  it("a task-model change after ensureConnectorAddress leaves the port, the token and agentOn as they were", async () => {
    const service = await start();
    const address = await ensureConnectorAddress(dir, await loadOrCreateConfig(dir));
    await updateConfig(dir, (saved) => ({ ...saved, agentOn: ["claude-code"] }));
    await service.setTaskModel("haiku");
    expect(service.taskModel()).toBe("haiku");
    const saved = JSON.parse(await readFile(join(dir, "config.json"), "utf8")) as Record<string, unknown>;
    expect(saved.connectorPort).toBe(address.connectorPort);
    expect(saved.connectorToken).toBe(address.connectorToken);
    expect(saved.agentOn).toEqual(["claude-code"]);
    expect(saved.taskModel).toBe("haiku");
    expectMode((await stat(join(dir, "config.json"))), 0o600);
  });

  it("a saved ingest port that is taken is replaced without dropping the connector's fields", async () => {
    await (await start()).close();
    const address = await ensureConnectorAddress(dir, await loadOrCreateConfig(dir));
    await updateConfig(dir, (saved) => ({ ...saved, agentOn: ["claude-code"] }));
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(address.ingestPort, "127.0.0.1", () => resolve()));
    try {
      await start();
      const saved = await loadOrCreateConfig(dir);
      expect(saved.ingestPort).not.toBe(address.ingestPort);
      expect(saved).toEqual({ ...address, ingestPort: saved.ingestPort, agentOn: ["claude-code"] });
    } finally {
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  });
});

describe("Codex, Cursor and OpenCode (ADR 0075, 0076)", () => {
  let codexFile: string;
  let cursorFile: string;
  let opencodeDir: string;

  beforeEach(async () => {
    codexFile = join(root, "codex", "hooks.json");
    cursorFile = join(root, "cursor", "hooks.json");
    opencodeDir = join(root, "opencode");
    // Stand-ins for the programs, on the test's own PATH.
    for (const name of ["codex", "opencode", "agent"]) {
      await writeFile(join(bin, name), "#!/bin/sh\nexit 0\n");
      await chmod(join(bin, name), 0o755);
    }
  });

  async function startAll(): Promise<SessionsService> {
    const service = await startSessions({ dir, claudeSettingsPath: settings, codexHooksPath: codexFile, cursorHooksPath: cursorFile, opencodeConfigDir: opencodeDir, env, now: () => clock });
    started.push(service);
    return service;
  }

  it("with their programs found, each is installed even before its folder exists, and starting touches neither file", async () => {
    const service = await startAll();
    expect((await service.state()).harnesses).toEqual([
      { id: "claude-code", installed: false, hooks: "not-installed" },
      { id: "codex", installed: true, hooks: "not-installed" },
      { id: "cursor", installed: true, hooks: "not-installed" },
      { id: "opencode", installed: true, hooks: "not-installed" },
    ]);
    expect(await exists(join(root, "codex"))).toBe(false);
    await mkdir(join(root, "codex"));
    await mkdir(join(root, "cursor"));
    await mkdir(opencodeDir);
    expect((await service.state()).harnesses.map((h) => h.installed)).toEqual([false, true, true, true]);
    expect(await readdir(opencodeDir)).toEqual([]);
    expect(await exists(join(dir, "ingest-opencode.conf"))).toBe(true);
    expect(await readdir(join(root, "codex"))).toEqual([]);
    expect(await readdir(join(root, "cursor"))).toEqual([]);
    expect(await exists(join(dir, "ingest-codex.conf"))).toBe(true);
    expect(await exists(join(dir, "ingest-cursor.conf"))).toBe(true);
  });

  it("Codex: connect, a session that waits on a permission, then disconnect leaves the file as it was", async () => {
    await mkdir(join(root, "codex"));
    const before = { hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done" }] }] } };
    await writeFile(codexFile, JSON.stringify(before));
    const service = await startAll();
    expect(await service.harnessPlan("codex")).toContain("type /hooks");
    expect(await service.harnessConnect("codex")).toEqual({ id: "codex", installed: true, hooks: "installed-silent" });

    const base = { session_id: "s-1", transcript_path: "/t", cwd: "/w", model: "m" };
    clock += 1_000;
    expect(await post({ ...base, hook_event_name: "PermissionRequest", tool_name: "Bash" }, "codex")).toBe(200);
    const state = await service.state();
    expect(state.records).toEqual([expect.objectContaining({ key: "codex:s-1", harness: "codex", cwd: "/w", status: "waiting", waitingTool: "Bash" })]);
    expect(state.harnesses[1]).toEqual({ id: "codex", installed: true, hooks: "receiving", lastHookEventAt: clock });

    await service.harnessDisconnect("codex");
    expect(JSON.parse(await readFile(codexFile, "utf8"))).toEqual(before);
  });

  it("Codex: hooks set in config.toml make connect refuse and write nothing", async () => {
    await mkdir(join(root, "codex"));
    await writeFile(join(root, "codex", "config.toml"), 'model = "m"\n\n[[hooks.Stop]]\n');
    const service = await startAll();
    await expect(service.harnessConnect("codex")).rejects.toThrow("config.toml");
    expect(await exists(codexFile)).toBe(false);
  });

  it("Cursor: connect writes the flat file, a captured session shows, and disconnect takes Lobby's entries out", async () => {
    await mkdir(join(root, "cursor"));
    const service = await startAll();
    await service.harnessConnect("cursor");
    const written = JSON.parse(await readFile(cursorFile, "utf8"));
    expect(written.version).toBe(1);
    expect(written.hooks.stop).toEqual([{ command: `/bin/sh "${join(dir, "hook-forward.sh")}" cursor`, timeout: 2 }]);

    const captured = JSON.parse(await readFile(fileURLToPath(new URL("../../test/fixtures/cursor/hooks/sessionStart.json", import.meta.url)), "utf8"));
    expect(await post(captured, "cursor")).toBe(200);
    expect((await service.state()).records).toEqual([expect.objectContaining({ harness: "cursor", status: "idle", cwd: "<scrubbed>" })]);
    // Cursor's payload names the person's email address; nothing of it is kept.
    expect(JSON.stringify((await service.state()).records)).not.toContain("user_email");

    await service.harnessDisconnect("cursor");
    expect(JSON.parse(await readFile(cursorFile, "utf8"))).toEqual({ version: 1 });
  });

  it("OpenCode: connect writes Lobby's plugin, what it sends shows a session, and disconnect deletes the plugin", async () => {
    await mkdir(opencodeDir);
    const service = await startAll();
    expect(await service.harnessPlan("opencode")).toContain(join(opencodeDir, "plugins"));
    expect(await service.harnessConnect("opencode")).toEqual({ id: "opencode", installed: true, hooks: "installed-silent" });
    const plugin = join(opencodeDir, "plugins", "lobby.js");
    expect(await readFile(plugin, "utf8")).toContain(JSON.stringify(join(dir, "ingest-opencode.conf")));

    expect(await post({ hook_event_name: "permission.asked", session_id: "ses_1", cwd: "/w", tool_name: "bash" }, "opencode")).toBe(200);
    expect((await service.state()).records).toEqual([expect.objectContaining({ key: "opencode:ses_1", status: "waiting", waitingTool: "bash" })]);

    await service.harnessDisconnect("opencode");
    expect(await exists(plugin)).toBe(false);
  });

  it("a folder without the program is not installed, and Connect is refused with nothing written; the program or the app makes it installed", async () => {
    await rm(join(bin, "codex"));
    await mkdir(join(root, "codex"));
    await mkdir(join(root, "codex", "skills"));
    const apps = join(root, "Applications");
    await mkdir(apps);
    const service = await startSessions({ dir, claudeSettingsPath: settings, codexHooksPath: codexFile, appFolders: [apps], platform: "darwin", env, now: () => clock });
    started.push(service);
    expect((await service.state()).harnesses[1]).toEqual({ id: "codex", installed: false, hooks: "not-installed" });
    await expect(service.harnessConnect("codex")).rejects.toThrow("isn't installed");
    expect(await exists(codexFile)).toBe(false);

    // Not looked for again within the minute; then the desktop app counts.
    await mkdir(join(apps, "Codex.app"));
    expect((await service.state()).harnesses[1].installed).toBe(false);
    clock += 60_000;
    expect((await service.state()).harnesses[1].installed).toBe(true);
  });

  it("the program alone, found later on the PATH, makes Codex installed", async () => {
    await rm(join(bin, "codex"));
    await mkdir(join(root, "codex"));
    const service = await startAll();
    expect((await service.state()).harnesses[1].installed).toBe(false);
    await writeFile(join(bin, "codex"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "codex"), 0o755);
    clock += 60_000;
    expect((await service.state()).harnesses[1].installed).toBe(true);
  });

  it("Cursor too: its folder alone is not installed; Cursor.app or Grok Build.app is", async () => {
    await rm(join(bin, "agent"));
    await mkdir(join(root, "cursor"));
    const apps = join(root, "Applications");
    await mkdir(apps);
    const service = await startSessions({ dir, claudeSettingsPath: settings, cursorHooksPath: cursorFile, appFolders: [apps], platform: "darwin", env, now: () => clock });
    started.push(service);
    expect((await service.state()).harnesses[1]).toEqual({ id: "cursor", installed: false, hooks: "not-installed" });
    await expect(service.harnessConnect("cursor")).rejects.toThrow("isn't installed");
    expect(await exists(cursorFile)).toBe(false);
    await mkdir(join(apps, "Grok Build.app"));
    clock += 60_000;
    expect((await service.state()).harnesses[1].installed).toBe(true);
  });

  it("Connect makes the folder of an installed harness never run yet", async () => {
    const service = await startAll();
    await service.harnessConnect("codex");
    expect(JSON.parse(await readFile(codexFile, "utf8")).hooks.Stop).toHaveLength(1);
  });

  it("a harness removed after connecting shows not installed with its hooks still there, so Disconnect can take them out", async () => {
    const service = await startAll();
    await service.harnessConnect("codex");
    await rm(join(bin, "codex"));
    clock += 60_000;
    expect((await service.state()).harnesses[1]).toEqual({ id: "codex", installed: false, hooks: "installed-silent" });
    await service.harnessDisconnect("codex");
    expect((await service.state()).harnesses[1]).toEqual({ id: "codex", installed: false, hooks: "not-installed" });
  });

  it("installed() answers as each harness's row does", async () => {
    const service = await startAll();
    expect(await service.installed("claude-code")).toBe(false);
    expect(await service.installed("codex")).toBe(true);
    await rm(join(bin, "codex"));
    clock += 60_000;
    expect(await service.installed("codex")).toBe(false);
    expect((await service.state()).harnesses[1].installed).toBe(false);
  });
});

describe("Antigravity (ADR 0085)", () => {
  let hooks: string;
  beforeEach(() => {
    hooks = join(root, "gemini", "config", "hooks.json");
  });

  async function startAntigravity(apps: string[] = []): Promise<SessionsService> {
    const service = await startSessions({ dir, claudeSettingsPath: settings, antigravityHooksPath: hooks, appFolders: apps, platform: "darwin", env, now: () => clock });
    started.push(service);
    return service;
  }

  it("its agy program or either of its apps makes it installed", async () => {
    const apps = join(root, "Applications");
    await mkdir(apps);
    const service = await startAntigravity([apps]);
    expect((await service.state()).harnesses[1]).toEqual({ id: "antigravity", installed: false, hooks: "not-installed" });
    await mkdir(join(apps, "Antigravity IDE.app"));
    clock += 60_000;
    expect(await service.installed("antigravity")).toBe(true);
    await rm(join(apps, "Antigravity IDE.app"), { recursive: true });
    await writeFile(join(bin, "agy"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "agy"), 0o755);
    clock += 60_000;
    expect((await service.state()).harnesses[1].installed).toBe(true);
  });

  it.skipIf(process.platform === "win32")("connect writes Lobby's hook, a conversation shows with its status, and disconnect takes the hook out", async () => {
    await writeFile(join(bin, "agy"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "agy"), 0o755);
    const service = await startAntigravity();
    expect(await service.harnessPlan("antigravity")).toContain(hooks);
    expect(await service.harnessConnect("antigravity")).toEqual({ id: "antigravity", installed: true, hooks: "installed-silent" });
    expect(Object.keys(JSON.parse(await readFile(hooks, "utf8")))).toEqual(["lobby"]);

    const base = { conversationId: "c-1", rootConversationId: "c-1", workspacePaths: ["/w"], cwd: "/w", lastUserInput: "secret" };
    expect(await post({ ...base, hookEventName: "PreInvocation" }, "antigravity")).toBe(200);
    expect((await service.state()).records).toEqual([expect.objectContaining({ key: "antigravity:c-1", cwd: "/w", status: "running" })]);
    expect(await post({ ...base, hookEventName: "Stop", fullyIdle: true }, "antigravity")).toBe(200);
    const state = await service.state();
    expect(state.records).toEqual([expect.objectContaining({ key: "antigravity:c-1", status: "idle" })]);
    expect(state.harnesses[1].hooks).toBe("receiving");
    expect(JSON.stringify(state.records)).not.toContain("secret");

    await service.harnessDisconnect("antigravity");
    expect(JSON.parse(await readFile(hooks, "utf8"))).toEqual({});
  });
});
