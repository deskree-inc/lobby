import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { connect as tcpConnect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessId } from "../../shared/types";
import { createCommands, type Commands, type Surfaces, type Where } from "../commands";
import { ensureConnectorAddress, loadOrCreateConfig, updateConfig } from "../config";
import { folderRegistry } from "../microapps/registry";
import { createAgentConnector, type AgentConnector } from "./agent";
import { BRIDGE_ADDRESS_FILE, BRIDGE_FILE, bridgeScript } from "./bridge";
import { claudeCodeAgentInstaller, codexAgentInstaller, type AgentInstaller } from "./installer";
import type { ConnectorServer } from "./server";
import { connectorTools } from "./tools";

// Every server the switch starts, so a test can stop one from outside the switch, as if it stopped on its own.
const made = vi.hoisted(() => [] as ConnectorServer[]);
vi.mock("./server", async (importOriginal) => {
  const real = await importOriginal<typeof import("./server")>();
  return {
    ...real,
    startConnectorServer: async (opts: Parameters<typeof real.startConnectorServer>[0]) => {
      const server = await real.startConnectorServer(opts);
      made.push(server);
      return server;
    },
  };
});

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fakes/claude-mcp.mjs");
const CODEX = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fakes/codex-mcp.mjs");
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");
const REMOVE_YOURSELF = "Lobby could not take its entry out of Claude Code. To take it out yourself, run: claude mcp remove -s user lobby";

let root: string;
let dir: string; // Lobby's own folder: config.json, the bridge and its address
let config: string; // the stand-in's CLAUDE_CONFIG_DIR
let log: string;
let commands: Commands;
const connectors: AgentConnector[] = [];
const blockers: Server[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-agent-"));
  dir = join(root, "support dir");
  config = join(root, "config");
  log = join(root, "fake-mcp.log");
  await mkdir(dir);
  await mkdir(config);
  await mkdir(join(root, "board"));
  commands = createCommands({ registry: await folderRegistry(fixtures), dir: join(root, "board"), layout: { widgets: [] }, surfaces: standInSurfaces() });
});

afterEach(async () => {
  made.length = 0;
  for (const connector of connectors.splice(0)) await connector.close();
  for (const blocker of blockers.splice(0)) await new Promise<void>((resolve) => blocker.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
});

function standInSurfaces(): Surfaces {
  const opened = new Map<string, Where>();
  return {
    where: (id) => opened.get(id) ?? "no",
    open: async (id, where) => { opened.set(id, where); },
    close: async (id) => { opened.delete(id); },
    bringForward: () => {},
  };
}

function occupyPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const blocker = createServer();
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", () => {
      blockers.push(blocker);
      resolve((blocker.address() as { port: number }).port);
    });
  });
}

// True when this test can bind the port itself, so nothing else is listening on it.
function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tcpConnect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

function installerFor(extra: Record<string, string> = {}): AgentInstaller {
  return claudeCodeAgentInstaller({
    program: async () => FAKE,
    // Built here, never a copy of the test runner's own environment.
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, CLAUDE_CONFIG_DIR: config, FAKE_MCP_LOG: log, ...extra },
    bridgePath: join(dir, BRIDGE_FILE),
  });
}

function connector(
  installers: Partial<Record<HarnessId, AgentInstaller>> = { "claude-code": installerFor() }, installed = async (_id: HarnessId) => true,
): AgentConnector {
  const made = createAgentConnector({ dir, commands, installers, installed });
  connectors.push(made);
  return made;
}

async function runs(): Promise<string[][]> {
  if (!existsSync(log)) return [];
  return (await readFile(log, "utf8")).split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { args: string[] }).args);
}

async function lobbyEntry(): Promise<unknown> {
  if (!existsSync(join(config, ".claude.json"))) return undefined;
  return (JSON.parse(await readFile(join(config, ".claude.json"), "utf8")) as { mcpServers?: Record<string, unknown> }).mcpServers?.lobby;
}

const addressFile = () => join(dir, BRIDGE_ADDRESS_FILE);
const bridgeFile = () => join(dir, BRIDGE_FILE);
const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

describe("the agent connector", () => {
  it("with no switch on nothing listens and start() starts no server", async () => {
    const { connectorPort } = await ensureConnectorAddress(dir, await loadOrCreateConfig(dir));
    const agent = connector();
    await agent.start();
    expect(await canBind(connectorPort)).toBe(true);
    expect(await runs()).toEqual([]);
    expect(existsSync(bridgeFile())).toBe(false);
    expect(existsSync(addressFile())).toBe(false);
    expect(await agent.status("claude-code")).toEqual({ on: false, reachable: false, covers: "terminal", installed: true });
  });

  it("connect starts the server, writes the bridge and the address, installs, and saves the switch", async () => {
    const agent = connector();
    await agent.connect("claude-code");
    const saved = await loadOrCreateConfig(dir);
    expect(saved.agentOn).toEqual(["claude-code"]);
    expect(await accepts(saved.connectorPort!)).toBe(true);
    expect(await readFile(addressFile(), "utf8")).toBe(`http://127.0.0.1:${saved.connectorPort}/mcp/${saved.connectorToken}\n`);
    expect(await modeOf(addressFile())).toBe(0o600);
    expect(await readFile(bridgeFile(), "utf8")).toBe(bridgeScript(connectorTools()));
    expect(await modeOf(bridgeFile())).toBe(0o700);
    expect(await modeOf(join(dir, "config.json"))).toBe(0o600);
    expect(await lobbyEntry()).toEqual({ type: "stdio", command: bridgeFile(), args: [] });
    expect(await agent.status("claude-code")).toEqual({ on: true, reachable: true, covers: "terminal", installed: true });
    expect(await agent.status("codex")).toEqual({ on: false, reachable: false, covers: "terminal", installed: true });
  });

  it("a taken port: not reachable with the reason, and the harness's program is never run", async () => {
    const port = await occupyPort();
    await updateConfig(dir, (saved) => ({ ...saved, connectorPort: port, connectorToken: "d".repeat(64) }));
    const agent = connector();
    const reason = `Lobby could not listen on its connector port ${port}: another program is using it.`;
    await expect(agent.connect("claude-code")).rejects.toThrow(new Error(reason));
    expect(await agent.status("claude-code")).toEqual({ on: false, reachable: false, reason, covers: "terminal", installed: true });
    expect(await runs()).toEqual([]);
    expect(existsSync(addressFile())).toBe(false);
    expect((await loadOrCreateConfig(dir)).agentOn).toBeUndefined();
    // A saved switch with the port still taken: start resolves, says why, and runs nothing either.
    await updateConfig(dir, (saved) => ({ ...saved, agentOn: ["claude-code"] }));
    const later = connector();
    await expect(later.start()).resolves.toBeUndefined();
    expect(await later.status("claude-code")).toEqual({ on: true, reachable: false, reason, covers: "terminal", installed: true });
    expect(await runs()).toEqual([]);
    expect(existsSync(addressFile())).toBe(false);
  });

  it("a failed install closes the server again and saves nothing", async () => {
    const agent = connector({ "claude-code": installerFor({ FAKE_MCP_FAIL: "1" }) });
    await expect(agent.connect("claude-code")).rejects.toThrow(new Error("Claude Code's claude program could not add Lobby's entry."));
    const saved = await loadOrCreateConfig(dir);
    expect(saved.agentOn).toBeUndefined();
    expect(await canBind(saved.connectorPort!)).toBe(true);
    expect(existsSync(addressFile())).toBe(false);
    expect(await lobbyEntry()).toBeUndefined();
    expect(await agent.status("claude-code")).toEqual({ on: false, reachable: false, covers: "terminal", installed: true });
  });

  it("disconnect removes the entry, closes the server and removes the address file", async () => {
    const agent = connector();
    await agent.connect("claude-code");
    const { connectorPort } = await loadOrCreateConfig(dir);
    await agent.disconnect("claude-code");
    expect(await lobbyEntry()).toBeUndefined();
    expect(await canBind(connectorPort!)).toBe(true);
    expect(existsSync(addressFile())).toBe(false);
    expect((await loadOrCreateConfig(dir)).agentOn).toEqual([]);
    expect(await agent.status("claude-code")).toEqual({ on: false, reachable: false, covers: "terminal", installed: true });
    expect((await runs()).filter((args) => args[1] === "remove")).toEqual([["mcp", "remove", "-s", "user", "lobby"]]);
  });

  it("a failed remove still turns the switch off and names the command to run", async () => {
    await connector().connect("claude-code");
    const { connectorPort } = await loadOrCreateConfig(dir);
    await connectors.shift()!.close();
    const agent = connector({ "claude-code": installerFor({ FAKE_MCP_FAIL: "1" }) });
    await agent.start();
    expect(await accepts(connectorPort!)).toBe(true);
    const error = await agent.disconnect("claude-code").then(() => undefined, (e: unknown) => e as Error);
    expect(error?.message).toBe(REMOVE_YOURSELF);
    expect(error?.message).toContain("claude mcp remove -s user lobby");
    expect((await loadOrCreateConfig(dir)).agentOn).not.toContain("claude-code");
    expect(await canBind(connectorPort!)).toBe(true);
    expect(existsSync(addressFile())).toBe(false);
  });

  it("start() with a saved switch listens without running the harness's program", async () => {
    await connector().connect("claude-code");
    const { connectorPort } = await loadOrCreateConfig(dir);
    await connectors.shift()!.close();
    // close() leaves the switch and the entry, and stops listening.
    expect(await canBind(connectorPort!)).toBe(true);
    expect(existsSync(addressFile())).toBe(false);
    expect(await lobbyEntry()).toEqual({ type: "stdio", command: bridgeFile(), args: [] });
    const before = (await runs()).length;
    const bridgeBefore = await stat(bridgeFile());
    const agent = connector();
    await agent.start();
    expect(await accepts(connectorPort!)).toBe(true);
    const { connectorToken } = await loadOrCreateConfig(dir);
    expect(await readFile(addressFile(), "utf8")).toBe(`http://127.0.0.1:${connectorPort}/mcp/${connectorToken}\n`);
    expect((await stat(bridgeFile())).ino).toBe(bridgeBefore.ino);
    expect(await agent.status("claude-code")).toEqual({ on: true, reachable: true, covers: "terminal", installed: true });
    expect((await runs()).length).toBe(before);
  });

  it("a harness with no installer is refused", async () => {
    const agent = connector();
    const refusal = new Error("Lobby cannot connect an agent for this harness yet");
    await expect(agent.connect("codex")).rejects.toThrow(refusal);
    await expect(agent.disconnect("cursor")).rejects.toThrow(refusal);
    await expect(agent.plan("codex")).rejects.toThrow(refusal);
    expect(existsSync(join(dir, "config.json"))).toBe(false);
    expect(existsSync(bridgeFile())).toBe(false);
    expect(await runs()).toEqual([]);
    expect(await agent.plan("claude-code")).toContain(`${FAKE} mcp add-json -s user lobby '{"type":"stdio"`);
  });

  it("a harness that is not installed is refused with nothing written, says so in its status, and can still be switched off", async () => {
    const present = new Set<HarnessId>();
    const agent = connector({ "claude-code": installerFor() }, async (id) => present.has(id));
    expect(await agent.status("claude-code")).toEqual({ on: false, reachable: false, covers: "terminal", installed: false });
    await expect(agent.connect("claude-code")).rejects.toThrow(new Error("It isn't installed on this computer"));
    expect(await runs()).toEqual([]);
    expect(existsSync(bridgeFile())).toBe(false);
    expect(existsSync(addressFile())).toBe(false);
    expect((await loadOrCreateConfig(dir)).agentOn).toBeUndefined();

    present.add("claude-code");
    await agent.connect("claude-code");
    expect(await agent.status("claude-code")).toEqual({ on: true, reachable: true, covers: "terminal", installed: true });
    // Removed from the computer after: the switch shows it, and turning it off takes Lobby's entry out.
    present.delete("claude-code");
    expect(await agent.status("claude-code")).toEqual({ on: true, reachable: true, covers: "terminal", installed: false });
    await agent.disconnect("claude-code");
    expect(await lobbyEntry()).toBeUndefined();
    expect((await loadOrCreateConfig(dir)).agentOn).toEqual([]);
  });

  it("each harness's switch is its own: one off leaves the other's entry and the server", async () => {
    const codexHome = join(root, "codex home");
    await mkdir(codexHome);
    const codex = codexAgentInstaller({
      program: async () => CODEX,
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, CODEX_HOME: codexHome },
      bridgePath: bridgeFile(),
    });
    const agent = connector({ "claude-code": installerFor(), codex });
    await agent.connect("claude-code");
    await agent.connect("codex");
    expect((await loadOrCreateConfig(dir)).agentOn).toEqual(["claude-code", "codex"]);
    const codexEntry = async () => JSON.parse(await readFile(join(codexHome, "fake-mcp.json"), "utf8")).lobby;
    expect(await codexEntry()).toEqual({ command: bridgeFile(), args: [] });
    await agent.disconnect("claude-code");
    expect(await lobbyEntry()).toBeUndefined();
    expect(await codexEntry()).toEqual({ command: bridgeFile(), args: [] });
    expect(await agent.status("codex")).toEqual({ on: true, reachable: true, covers: "terminal", installed: true });
    await agent.disconnect("codex");
    expect(await codexEntry()).toBeUndefined();
    expect(existsSync(addressFile())).toBe(false);
  });

  it("two connects started together install once", async () => {
    const agent = connector();
    await Promise.all([agent.connect("claude-code"), agent.connect("claude-code")]);
    expect((await runs()).filter((args) => args[1] === "add-json")).toHaveLength(1);
    expect((await loadOrCreateConfig(dir)).agentOn).toEqual(["claude-code"]);
    expect(await agent.status("claude-code")).toEqual({ on: true, reachable: true, covers: "terminal", installed: true });
  });

  it("a stale address file from an earlier run is removed at start, before anything listens", async () => {
    const stale = `http://127.0.0.1:41000/mcp/${"e".repeat(64)}\n`;
    // No switch on: start removes the file and listens on nothing.
    await writeFile(addressFile(), stale, { mode: 0o600 });
    await connector().start();
    expect(existsSync(addressFile())).toBe(false);
    expect(made).toHaveLength(0);
    // A saved switch with its port taken: the file is gone and nothing listens.
    const port = await occupyPort();
    await updateConfig(dir, (saved) => ({ ...saved, connectorPort: port, connectorToken: "d".repeat(64), agentOn: ["claude-code"] }));
    await writeFile(addressFile(), stale, { mode: 0o600 });
    await connector().start();
    expect(existsSync(addressFile())).toBe(false);
    expect(made).toHaveLength(0);
    // With the port free, the file holds the new address, never the stale one.
    await new Promise<void>((resolve) => blockers.shift()!.close(() => resolve()));
    await writeFile(addressFile(), stale, { mode: 0o600 });
    const agent = connector();
    await agent.start();
    const saved = await loadOrCreateConfig(dir);
    expect(await readFile(addressFile(), "utf8")).toBe(`http://127.0.0.1:${saved.connectorPort}/mcp/${saved.connectorToken}\n`);
    expect(await runs()).toEqual([]);
  });

  it("the address file is removed when the server closes or errors on its own", async () => {
    const agent = connector();
    await agent.connect("claude-code");
    expect(existsSync(addressFile())).toBe(true);
    expect(made).toHaveLength(1);
    // Stopped from outside the switch, as a server that fails or is closed on its own would be.
    await made[0]!.close();
    expect(existsSync(addressFile())).toBe(false);
    expect(await agent.status("claude-code")).toEqual({ on: true, reachable: false, covers: "terminal", installed: true });
    // The next start listens again and writes the address again.
    await agent.start();
    expect(existsSync(addressFile())).toBe(true);
    expect(await agent.status("claude-code")).toEqual({ on: true, reachable: true, covers: "terminal", installed: true });
  });

  it("a taken port at start rotates the token", async () => {
    const port = await occupyPort();
    const old = "d".repeat(64);
    await updateConfig(dir, (saved) => ({ ...saved, connectorPort: port, connectorToken: old, agentOn: ["claude-code"] }));
    await connector().start();
    const afterStart = await loadOrCreateConfig(dir);
    expect(afterStart.connectorPort).toBe(port);
    expect(afterStart.connectorToken).toMatch(/^[0-9a-f]{64}$/);
    expect(afterStart.connectorToken).not.toBe(old);
    expect(afterStart.agentOn).toEqual(["claude-code"]);
    // connect on the taken port rotates it again.
    await expect(connector().connect("claude-code")).rejects.toThrow();
    const afterConnect = await loadOrCreateConfig(dir);
    expect(afterConnect.connectorPort).toBe(port);
    expect(afterConnect.connectorToken).not.toBe(afterStart.connectorToken);
    expect(await runs()).toEqual([]);
  });

  it("every start that listens uses a new token", async () => {
    await connector().connect("claude-code");
    const seen = new Set<string>();
    let port: number | undefined;
    for (let run = 0; run < 3; run++) {
      const saved = await loadOrCreateConfig(dir);
      port ??= saved.connectorPort;
      // The port rule is unchanged: the saved port is kept.
      expect(saved.connectorPort).toBe(port);
      expect(saved.connectorToken).toMatch(/^[0-9a-f]{64}$/);
      expect(seen.has(saved.connectorToken!)).toBe(false);
      seen.add(saved.connectorToken!);
      expect(await readFile(addressFile(), "utf8")).toBe(`http://127.0.0.1:${port}/mcp/${saved.connectorToken}\n`);
      await connectors.shift()!.close();
      await connector().start();
    }
    // A second connect while listening keeps the token the server is using.
    const listening = (await loadOrCreateConfig(dir)).connectorToken;
    await connectors[0]!.connect("claude-code");
    expect((await loadOrCreateConfig(dir)).connectorToken).toBe(listening);
  });

  it("a call with the previous run's token is refused", async () => {
    await connector().connect("claude-code");
    const previous = (await readFile(addressFile(), "utf8")).trim();
    await connectors.shift()!.close();
    await connector().start();
    const current = (await readFile(addressFile(), "utf8")).trim();
    expect(current).not.toBe(previous);
    const call = (url: string) => new Promise<number>((resolve, reject) => {
      const target = new URL(url);
      const req = request({
        host: "127.0.0.1", port: target.port, method: "POST", path: target.pathname, setHost: false,
        headers: { host: target.host, "content-type": "application/json", accept: "application/json" },
      }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_board", arguments: {} } }));
    });
    expect(await call(previous)).toBe(404);
    expect(await call(current)).toBe(200);
  });

  it("the drafts service given to the switch reaches the connector's server", async () => {
    const path = join(root, "drafts", "1");
    let calls = 0;
    const drafts = { newFolder: async () => { calls += 1; return { draft: "1", path, guide: "the guide" }; } };
    const agent = createAgentConnector({ dir, commands, installers: { "claude-code": installerFor() }, installed: async () => true, drafts });
    connectors.push(agent);
    await agent.connect("claude-code");
    // The bridge lists it, and a call on the bridge's one-shot path reaches the stand-in.
    expect(await readFile(bridgeFile(), "utf8")).toBe(bridgeScript(connectorTools()));
    expect(connectorTools().map((t) => t.name)).toContain("start_microapp_draft");
    const target = new URL((await readFile(addressFile(), "utf8")).trim());
    const reply = await new Promise<string>((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port: target.port, method: "POST", path: target.pathname, setHost: false,
        headers: { host: target.host, "content-type": "application/json", accept: "application/json" },
      }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => { body += chunk; });
        res.on("end", () => resolve(body));
      });
      req.on("error", reject);
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "start_microapp_draft", arguments: {} } }));
    });
    expect(calls).toBe(1);
    const { result } = JSON.parse(reply) as { result: { content: { type: string; text: string }[]; isError?: boolean } };
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain(`Lobby made a new draft folder for a microapp at ${path}\n`);
    expect(result.content[0]!.text.endsWith("\n\nthe guide")).toBe(true);
  });
});
