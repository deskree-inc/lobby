// The bridge on Windows as Lobby keeps it (ADR 0106): the program and its tool list in Lobby's own folder, and the
// switches of the agents that need no program of their own to be turned on. The keeping is tested on every system, with
// a few made-up bytes as the program; what starts it runs on Windows, where build:bridge has built the real one.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Commands } from "../commands";
import { createAgentConnector, type AgentConnector } from "./agent";
import { BRIDGE_ADDRESS_FILE, BRIDGE_PROGRAM_FILE, BRIDGE_TOOLS_FILE, NO_BRIDGE_PROGRAM, writeBridgeProgram } from "./bridge";
import { mcpFileInstaller } from "./mcp-file";
import { opencodeToolsInstaller } from "./opencode-tools";
import { connectorTools } from "./tools";

const BUILT = join(dirname(fileURLToPath(import.meta.url)), "../../../native/bridge/build", BRIDGE_PROGRAM_FILE);
const runs = process.platform === "win32" && (existsSync(BUILT) || !!process.env.CI);

let root: string;
let dir: string;                                               // Lobby's own folder
let built: string;                                             // a program that came with a Lobby
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-bridge-program-"));
  dir = join(root, "Lobby's folder & more é");
  await mkdir(dir);
  built = join(root, "built.exe");
  await writeFile(built, "one");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const files = async () => (await readdir(dir)).sort();

describe("the bridge program in Lobby's folder", () => {
  it("is put there with the tool list beside it, and an identical one is left untouched", async () => {
    const path = join(dir, BRIDGE_PROGRAM_FILE);
    expect(await writeBridgeProgram(dir, connectorTools(), built)).toBe(path);
    expect(await files()).toEqual([BRIDGE_TOOLS_FILE, BRIDGE_PROGRAM_FILE].sort());
    expect(await readFile(path, "utf8")).toBe("one");
    expect(JSON.parse(await readFile(join(dir, BRIDGE_TOOLS_FILE), "utf8"))).toEqual({ tools: connectorTools() });
    const before = await stat(path);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await writeBridgeProgram(dir, connectorTools().slice(0, 1), built);
    expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
    expect(JSON.parse(await readFile(join(dir, BRIDGE_TOOLS_FILE), "utf8")).tools).toHaveLength(1);
  });

  it("is replaced at the same path by a newer Lobby's, with nothing left over and no other file touched", async () => {
    await writeBridgeProgram(dir, [], built);
    await writeFile(built, "two");
    await writeFile(join(dir, "lobby-bridge.old-mine.exe"), "not Lobby's");
    await writeFile(join(dir, "lobby-bridge.old-0123456789abcdef.exe"), "left by an earlier update");
    await writeBridgeProgram(dir, [], built);
    expect(await readFile(join(dir, BRIDGE_PROGRAM_FILE), "utf8")).toBe("two");
    expect(await files()).toEqual([BRIDGE_TOOLS_FILE, BRIDGE_PROGRAM_FILE, "lobby-bridge.old-mine.exe"].sort());
  });

  it("when this Lobby's own is missing, the one in place goes on being used, and with none it is an error", async () => {
    await expect(writeBridgeProgram(dir, [], join(root, "gone.exe"))).rejects.toThrow(NO_BRIDGE_PROGRAM);
    await writeBridgeProgram(dir, [], built);
    await writeFile(join(dir, ".lobby-bridge.exe.0123456789abcdef.tmp"), "half");
    await writeBridgeProgram(dir, connectorTools(), join(root, "gone.exe"));
    expect(await readFile(join(dir, BRIDGE_PROGRAM_FILE), "utf8")).toBe("one");
    expect(JSON.parse(await readFile(join(dir, BRIDGE_TOOLS_FILE), "utf8")).tools).toHaveLength(connectorTools().length);
    expect(await files()).toEqual([BRIDGE_TOOLS_FILE, BRIDGE_PROGRAM_FILE].sort());
  });
});

describe("the switches when the bridge program is missing", () => {
  const grok = () => join(root, ".cursor", "mcp.json");
  const connectorWith = (bridgeProgram: string) => createAgentConnector({ dir, bridgeProgram, installed: async () => true,
    commands: { run: async () => ({ ok: true, value: {} }) as never, onBoardChange: () => () => {} },
    installers: { cursor: mcpFileInstaller({ name: "Grok Build", file: grok(), entry: { type: "stdio", command: join(dir, BRIDGE_PROGRAM_FILE) } }) } });
  const address = () => existsSync(join(dir, BRIDGE_ADDRESS_FILE));

  it("one can't be turned on, says why, and leaves nothing listening and nothing written in the agent's file", async () => {
    const connector = connectorWith(join(root, "gone.exe"));
    await expect(connector.connect("cursor")).rejects.toThrow(NO_BRIDGE_PROGRAM);
    expect(await connector.status("cursor")).toMatchObject({ on: false, reachable: false, reason: NO_BRIDGE_PROGRAM });
    expect(address()).toBe(false);
    expect(existsSync(grok())).toBe(false);
    await connector.close();
  });

  it("one that was on goes on working with the copy in place; without a copy it says why, and can be turned off", async () => {
    const before = connectorWith(built);
    await before.connect("cursor");
    await before.close();
    const next = connectorWith(join(root, "gone.exe"));
    await next.start();
    expect(await next.status("cursor")).toMatchObject({ on: true, reachable: true });
    expect(address()).toBe(true);
    await next.close();
    await rm(join(dir, BRIDGE_PROGRAM_FILE));
    const last = connectorWith(join(root, "gone.exe"));
    await last.start();
    expect(await last.status("cursor")).toMatchObject({ on: true, reachable: false, reason: NO_BRIDGE_PROGRAM });
    expect(address()).toBe(false);
    await last.disconnect("cursor");
    expect(await last.status("cursor")).toMatchObject({ on: false });
    expect(JSON.parse(await readFile(grok(), "utf8")).mcpServers?.lobby).toBeUndefined();
    await last.close();
  });
});

const rpc = (id: number, method: string, params?: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
// What an agent's entry runs, started as the agent would, for the given requests.
function exchange(command: string, lines: string[]): Promise<Record<string, any>[]> {
  return new Promise((resolve, reject) => {
    execFile(command, [], { cwd: root }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)));
    }).stdin!.end(lines.join("\n") + "\n");
  });
}

describe.skipIf(!runs)("the real bridge program, on Windows", () => {
  it("one that a session is running is replaced all the same, goes on answering, and is cleared away later", async () => {
    // Any other program that is a little longer: Windows runs one with bytes after its end.
    const older = join(root, "older.exe");
    await writeFile(older, Buffer.concat([await readFile(BUILT), Buffer.from("older")]));
    const path = await writeBridgeProgram(dir, [], older);
    const session = spawn(path, [], { stdio: ["pipe", "pipe", "inherit"] });
    const over = new Promise((resolve) => session.once("exit", resolve));
    const say = (line: string) => new Promise<string>((resolve) => {
      session.stdout.once("data", (d: Buffer) => resolve(d.toString("utf8")));
      session.stdin.write(`${line}\n`);
    });
    try {
      expect(JSON.parse(await say(rpc(1, "ping"))).result).toEqual({});
      await writeBridgeProgram(dir, connectorTools(), BUILT);
      expect((await readFile(path)).equals(await readFile(BUILT))).toBe(true);
      expect((await files()).filter((f) => f.startsWith("lobby-bridge.old-"))).toHaveLength(1);
      // The running one reads the new list when it is asked for it.
      expect(JSON.parse(await say(rpc(2, "tools/list"))).result.tools).toEqual(connectorTools());
    } finally {
      session.stdin.end();
      await over;
    }
    await writeBridgeProgram(dir, connectorTools(), BUILT);
    expect(await files()).toEqual([BRIDGE_TOOLS_FILE, BRIDGE_PROGRAM_FILE].sort());
  });

  it("Grok Build's, OpenCode's and Antigravity's switches each add an entry that reaches Lobby's tools, and take it out again", async () => {
    const bridgePath = join(dir, BRIDGE_PROGRAM_FILE);
    const grok = join(root, ".cursor", "mcp.json");
    const antigravity = join(root, ".gemini", "config", "mcp_config.json");
    const opencode = join(root, ".config", "opencode");
    const commands: Commands = { run: async (name) => ({ ok: true, value: { ran: name } }) as never, onBoardChange: () => () => {} };
    const connector: AgentConnector = createAgentConnector({ dir, commands, bridgeProgram: BUILT, installed: async () => true, installers: {
      cursor: mcpFileInstaller({ name: "Grok Build", file: grok, entry: { type: "stdio", command: bridgePath } }),
      opencode: opencodeToolsInstaller({ configDir: opencode, bridgePath }),
      antigravity: mcpFileInstaller({ name: "Antigravity", file: antigravity, entry: { command: bridgePath } }),
    } });
    const inFile = async (file: string) => JSON.parse(await readFile(file, "utf8")).mcpServers?.lobby?.command as string | undefined;
    const fromPlugin = async () => {
      const plugin = join(opencode, "plugins", "lobby-tools.js");
      if (!existsSync(plugin)) return undefined;
      const config: { mcp?: { lobby?: { command: string[] } } } = {};
      await (await (await import(/* @vite-ignore */ pathToFileURL(plugin).href)).LobbyTools()).config(config);
      expect(config.mcp?.lobby?.command).toHaveLength(1);
      return config.mcp?.lobby?.command[0];
    };
    const entries = [["cursor", () => inFile(grok)], ["opencode", fromPlugin], ["antigravity", () => inFile(antigravity)]] as const;
    try {
      for (const [id, entry] of entries) {
        await connector.connect(id);
        expect(await connector.status(id)).toMatchObject({ on: true, reachable: true });
        const command = await entry();
        expect(command).toBe(bridgePath);
        const [hello, listed, called] = await exchange(command!, [rpc(1, "initialize", { protocolVersion: "2025-06-18" }), rpc(2, "tools/list"), rpc(3, "tools/call", { name: "read_board", arguments: {} })]);
        expect(hello!.result.serverInfo.name).toBe("lobby");
        expect(listed!.result.tools).toEqual(connectorTools());
        expect(JSON.parse(called!.result.content[0].text)).toEqual({ ok: true, value: { ran: "read_board" } });
      }
      for (const [id, entry] of entries) {
        await connector.disconnect(id);
        expect(await entry()).toBeUndefined();
      }
      expect(existsSync(join(dir, BRIDGE_ADDRESS_FILE))).toBe(false);
      const [down] = await exchange(bridgePath, [rpc(4, "tools/call", { name: "read_board", arguments: {} })]);
      expect(down!.result.isError).toBe(true);
    } finally {
      await connector.close();
    }
  });
});
