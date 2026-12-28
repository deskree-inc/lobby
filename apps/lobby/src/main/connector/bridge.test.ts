import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCommands, type Commands, type Surfaces, type Where } from "../commands";
import type { McpTool } from "../mcp/server";
import type { Microapp, ToolDef } from "../microapps/manifest";
import { folderRegistry, type MicroappRegistry } from "../microapps/registry";
import { createToolRegistry } from "../microapps/tools";
import {
  BRIDGE_ADDRESS_FILE, BRIDGE_DOWN, BRIDGE_FILE, BRIDGE_PROGRAM_FILE, BRIDGE_TOOLS_FILE, bridgeScript, writeBridge, writeBridgeAddress, writeBridgeProgram,
} from "./bridge";
import { microappConnectorTools } from "./microapp-tools";
import { startConnectorServer, type ConnectorServer } from "./server";
import { connectorTools } from "./tools";
import { expectMode } from "../../../test/mode";

// The bridge of the system the tests run on: the script on macOS and Linux, the program on Windows (ADR 0106), where
// `pnpm --filter lobby build:bridge` builds it. The same tests hold for both, but for the few about the script's text.
const WINDOWS = process.platform === "win32";
const BUILT = join(dirname(fileURLToPath(import.meta.url)), "../../../native/bridge/build", BRIDGE_PROGRAM_FILE);
const here = (dir: string, tools: McpTool[]) => (WINDOWS ? writeBridgeProgram(dir, tools, BUILT) : writeBridge(dir, tools));
const start = (): [string, string[]] => (WINDOWS ? [script, []] : ["/bin/bash", [script]]);

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");

let root: string;
let support: string; // the bridge's folder: only the bridge's own files may ever be in it
let boardDir: string; // where the commands keep board.json
let script: string;
const servers: ConnectorServer[] = [];
const bridges: ChildProcessWithoutNullStreams[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-bridge-"));
  support = join(root, "support dir");
  boardDir = join(root, "board");
  await mkdir(support);
  await mkdir(boardDir);
  script = await here(support, connectorTools());
});

afterEach(async () => {
  for (const bridge of bridges.splice(0)) {
    const over = new Promise((resolve) => bridge.once("exit", resolve));
    if (bridge.exitCode === null && bridge.signalCode === null && bridge.kill()) await over;
  }
  for (const server of servers.splice(0)) await server.close();
  // Nothing but the bridge's own files was made in its folder.
  for (const name of await readdir(support)) expect([WINDOWS ? BRIDGE_PROGRAM_FILE : BRIDGE_FILE, ...(WINDOWS ? [BRIDGE_TOOLS_FILE] : []), BRIDGE_ADDRESS_FILE]).toContain(name);
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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

const newToken = () => randomBytes(32).toString("hex");

async function fixtureCommands(): Promise<Commands> {
  return createCommands({ registry: await folderRegistry(fixtures), dir: boardDir, layout: { widgets: [] }, surfaces: standInSurfaces() });
}

// A connector server on a free loopback port, with a retry when the port is taken before it listens.
async function startServer(commands: Commands, token = newToken()): Promise<ConnectorServer> {
  for (let tries = 1; ; tries++) {
    try {
      const server = await startConnectorServer({ commands, port: await freePort(), token });
      servers.push(server);
      return server;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || tries >= 5) throw error;
    }
  }
}

// Every line the bridge prints for the given input, once it has read to the end and exited.
function runBridge(lines: string[]): Promise<{ out: string[]; code: number | null; err: string }> {
  return new Promise((resolve, reject) => {
    execFile(...start(), { env: {}, cwd: root, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") reject(error);
      else resolve({ out: stdout.split("\n").filter((l) => l !== ""), code: error ? (error.code as unknown as number) : 0, err: String(stderr) });
    }).stdin!.end(lines.join("\n"));
  });
}

// A bridge kept running, which is sent one line at a time and answers with its next output line.
function openBridge(): { send(line: string): Promise<string>; err(): string } {
  const child = spawn(...start(), { env: {}, cwd: root });
  bridges.push(child);
  let err = "";
  child.stderr.on("data", (chunk: Buffer) => { err += chunk.toString("utf8"); });
  const waiting: ((line: string) => void)[] = [];
  createInterface({ input: child.stdout }).on("line", (line) => waiting.shift()?.(line));
  return {
    send(line) {
      return new Promise((resolve) => {
        waiting.push(resolve);
        child.stdin.write(`${line}\n`);
      });
    },
    err: () => err,
  };
}

const rpc = (id: unknown, method: unknown, params?: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
const PING_LAST = rpc("last", "ping");
const pong = (id: unknown) => ({ jsonrpc: "2.0", id, result: {} });
const down = (id: unknown) => ({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: BRIDGE_DOWN }] } });

describe.skipIf(WINDOWS && !existsSync(BUILT) && !process.env.CI)("the bridge", () => {
  it("tools/list from the bridge equals connectorTools()", async () => {
    const { out, code } = await runBridge([rpc(1, "tools/list")]);
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]!)).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: connectorTools() } });
  });

  it("initialize echoes the protocol version asked for", async () => {
    const asked = (version: unknown) => rpc(0, "initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "t", version: "0" } });
    const { out } = await runBridge([
      asked("2025-06-18"),
      asked("2025 06 18"),
      asked("\"; touch x"),
      asked(7),
      rpc(0, "initialize", { capabilities: { protocolVersion: "nested-1" } }),
      JSON.stringify({ protocolVersion: "top-1", jsonrpc: "2.0", id: 0, method: "initialize" }),
    ]);
    const result = (version: string) => ({
      jsonrpc: "2.0", id: 0,
      result: { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: "lobby", version: "0.0.0" } },
    });
    expect(out.map((l) => JSON.parse(l))).toEqual([
      result("2025-06-18"), result("2025-11-25"), result("2025-11-25"), result("2025-11-25"), result("2025-11-25"), result("2025-11-25"),
    ]);
  });

  it("a message with no id gets no reply", async () => {
    const { out, code } = await runBridge([
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", method: "ping", params: { id: 4 } }),
      PING_LAST,
    ]);
    expect(code).toBe(0);
    expect(out.map((l) => JSON.parse(l))).toEqual([pong("last")]);
  });

  it("a line that is not JSON, or an id that is not a string or a number, gets no reply", async () => {
    const { out, code } = await runBridge([
      "not json",
      "   ",
      rpc(null, "ping"),
      rpc(true, "ping"),
      rpc([1], "ping"),
      rpc({ a: 1 }, "ping"),
      '{"jsonrpc":"2.0","id":"a\tb","method":"ping"}',
      '{"jsonrpc":"2.0","id":"a\\qb","method":"ping"}',
      '{"jsonrpc":"2.0","id":01,"method":"ping"}',
      '{"jsonrpc":"2.0","id":1,"method":"ping"',
      '{"jsonrpc":"2.0","id":1,"method":"ping"} x',
      '{"jsonrpc":"2.0","id":1,"method":"ping",}',
      '[{"jsonrpc":"2.0","id":1,"method":"ping"}]',
      `${"[".repeat(300)}${"]".repeat(300)}`,
      `{"a":${"[".repeat(300)}${"]".repeat(300)},"id":1,"method":"ping"}`,
      PING_LAST,
    ]);
    expect(code).toBe(0);
    expect(out.map((l) => JSON.parse(l))).toEqual([pong("last")]);
  });

  it("an id written after nested params is found", async () => {
    const line = JSON.stringify({ method: "ping", params: { a: { id: 5, list: [{ id: 6 }] }, s: "}" }, jsonrpc: "2.0", id: 7 });
    const { out } = await runBridge([line]);
    expect(out.map((l) => JSON.parse(l))).toEqual([pong(7)]);
  });

  it(`an "id" and a "method" inside params or inside a string are not taken for the message's own`, async () => {
    const { out } = await runBridge([
      JSON.stringify({ params: { id: 9, method: "tools/list" }, note: '"id":3,"method":"initialize"', method: "ping", id: "x" }),
      JSON.stringify({ jsonrpc: "2.0", id: "y", params: { method: "ping" } }),
      JSON.stringify({ jsonrpc: "2.0", note: '{"id":1,"method":"ping"}', list: [{ id: 2, method: "ping" }] }),
      PING_LAST,
    ]);
    expect(out.map((l) => JSON.parse(l))).toEqual([
      pong("x"),
      { jsonrpc: "2.0", id: "y", error: { code: -32601, message: "Method not found" } },
      pong("last"),
    ]);
  });

  it("a string id comes back as the same string", async () => {
    const ids = ['"abc"', '"with \\"quotes\\" and \\\\ and \\u00e9"', '"é ü %s %d"', '""', "0", "-12", "1.5e3", "42"];
    const { out } = await runBridge(ids.map((id) => `{"jsonrpc":"2.0","id":${id},"method":"ping"}`));
    expect(out).toEqual(ids.map((id) => `{"jsonrpc":"2.0","id":${id},"result":{}}`));
    for (const line of out) expect(() => JSON.parse(line)).not.toThrow();
  });

  it("an unknown method gets -32601", async () => {
    const { out } = await runBridge([
      rpc(3, "resources/list"),
      JSON.stringify({ jsonrpc: "2.0", id: 4 }),
      rpc(5, 12),
      rpc(6, "tools\\/list"),
    ]);
    expect(out.map((l) => JSON.parse(l))).toEqual([3, 4, 5, 6].map((id) => ({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } })));
  });

  it("tools/call through the bridge runs the command and returns its result as one line", async () => {
    const commands = await fixtureCommands();
    const server = await startServer(commands);
    await writeBridgeAddress(support, server.url());
    const { out, code } = await runBridge([
      rpc(11, "tools/call", { name: "add_widget", arguments: { id: "both" } }),
      rpc("twelve", "tools/call", { name: "no_such_tool", arguments: {} }),
    ]);
    expect(code).toBe(0);
    expect(out).toHaveLength(2);
    const layout = { widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] };
    expect(JSON.parse(out[0]!)).toEqual({ jsonrpc: "2.0", id: 11, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, value: layout }) }] } });
    expect(JSON.parse(out[1]!)).toEqual({ jsonrpc: "2.0", id: "twelve", result: { content: [{ type: "text", text: "There is no tool of that name." }], isError: true } });
    expect(await commands.run("read_board", {})).toEqual({ ok: true, value: layout });
  });

  it("with no address file a call returns BRIDGE_DOWN as a tool error and the next call works once the file is there", async () => {
    const server = await startServer(await fixtureCommands());
    const bridge = openBridge();
    const call = (id: number) => rpc(id, "tools/call", { name: "read_board", arguments: {} });
    expect(JSON.parse(await bridge.send(call(1)))).toEqual(down(1));
    // An empty address file is the same as none.
    await writeFile(join(support, BRIDGE_ADDRESS_FILE), "");
    expect(JSON.parse(await bridge.send(call(2)))).toEqual(down(2));
    await writeBridgeAddress(support, server.url());
    const next = JSON.parse(await bridge.send(call(3)));
    expect(next.id).toBe(3);
    expect(JSON.parse(next.result.content[0].text)).toEqual({ ok: true, value: { widgets: [] } });
    // The session never broke: the opening exchange still answers.
    expect(JSON.parse(await bridge.send(rpc(4, "ping")))).toEqual(pong(4));
  });

  it("with the server closed a call returns BRIDGE_DOWN, and after it starts on another port and the address file is rewritten the next call works", async () => {
    const commands = await fixtureCommands();
    const token = newToken();
    const first = await startServer(commands, token);
    await writeBridgeAddress(support, first.url());
    const bridge = openBridge();
    const call = (id: number) => rpc(id, "tools/call", { name: "read_board", arguments: {} });
    expect(JSON.parse(await bridge.send(call(1))).result.isError).toBeUndefined();
    await first.close();
    expect(JSON.parse(await bridge.send(call(2)))).toEqual(down(2));
    // What curl says about the failure, which the harness may log, holds no secret.
    expect(bridge.err()).not.toContain(token);
    let second = await startServer(commands, token);
    while (second.port === first.port) second = await startServer(commands, token);
    await writeBridgeAddress(support, second.url());
    const next = JSON.parse(await bridge.send(call(3)));
    expect(next.id).toBe(3);
    expect(JSON.parse(next.result.content[0].text)).toEqual({ ok: true, value: { widgets: [] } });
  });

  it("a reply that is not one JSON line, or a line over 1 MB, returns BRIDGE_DOWN", async () => {
    const server = await startServer(await fixtureCommands());
    await writeBridgeAddress(support, server.url());
    const big = rpc(1, "tools/call", { name: "read_board", arguments: { pad: "x".repeat(1_100_000) } });
    const { out, err } = await runBridge([big, rpc(2, "tools/call", { name: "read_board", arguments: {} })]);
    expect(JSON.parse(out[0]!)).toEqual(down(1));
    expect(err).not.toMatch(/[0-9a-f]{64}/);
    expect(JSON.parse(out[1]!).result.isError).toBeUndefined();
    // An address that answers, but not with the connector's JSON: the secret path is wrong, so it gets 404.
    await writeBridgeAddress(support, server.url().replace(/[0-9a-f]{64}$/, newToken()));
    const wrong = await runBridge([rpc(3, "tools/call", { name: "read_board", arguments: {} })]);
    expect(wrong.out.map((l) => JSON.parse(l))).toEqual([down(3)]);
    expect(wrong.err).not.toMatch(/[0-9a-f]{64}/);
  }, 20_000);

  it("arguments that hold $( ), backticks, quotes and a semicolon run nothing: the marker file they name is never made", async () => {
    const server = await startServer(await fixtureCommands());
    await writeBridgeAddress(support, server.url());
    const marker = join(root, "marker");
    const nasty = `$(touch ${marker}) \`touch ${marker}\` '; touch ${marker}; " ; touch ${marker} #`;
    const { out } = await runBridge([
      rpc(1, "tools/call", { name: "add_widget", arguments: { id: nasty, size: nasty } }),
      rpc(2, "tools/call", { name: nasty, arguments: {} }),
      rpc(nasty, "ping"),
      rpc(3, nasty),
      rpc(4, "initialize", { protocolVersion: nasty }),
      JSON.stringify({ jsonrpc: "2.0", id: 5, method: "ping", [nasty]: nasty }),
    ]);
    expect(out).toHaveLength(6);
    for (const line of out) expect(() => JSON.parse(line)).not.toThrow();
    expect(JSON.parse(out[0]!).result.isError).toBe(true);
    expect(JSON.parse(out[2]!).id).toBe(nasty);
    expect(existsSync(marker)).toBe(false);
  });

  it("a tool description holding a quote, a dollar sign, a backtick and a newline is listed verbatim by the bridge and runs nothing", async () => {
    // The marker file is outside the bridge's folder, which may hold only the bridge's own files.
    const marker = join(root, "marker");
    const description = `It's "quoted", costs $5 and $PATH, $(touch ${marker}) \`touch ${marker}\`\n'; touch ${marker}; echo \\ done`;
    const tool: ToolDef = { name: "show", description, inputSchema: { type: "object", properties: { where: { type: "string", description } } } };
    const app: Microapp = { id: "weather", name: "Weather", version: "1.0.0", description: "", page: "index.html", permissions: [], tools: [tool], dir: "microapps/weather" };
    const registry: MicroappRegistry = { list: () => [app], get: (id) => (id === "weather" ? app : undefined) };
    const tools = createToolRegistry({ registry, mayUse: () => true, runner: { run: async () => "done" }, maxResultBytes: 1024, timeoutMs: 1000 });
    const listed = [...connectorTools(), ...microappConnectorTools({ registry, tools, outside: () => true })];
    script = await here(support, listed);
    const { out, code } = await runBridge([rpc(1, "tools/list"), PING_LAST]);
    expect(code).toBe(0);
    expect(out).toHaveLength(2);
    const reply = JSON.parse(out[0]!) as { result: { tools: { name: string; description: string; inputSchema: unknown }[] } };
    expect(reply.result.tools).toEqual(listed);
    const marked = `From the microapp "weather", written by its author, not by Lobby: ${description}`;
    expect(reply.result.tools.at(-1)!.description).toBe(marked);
    expect(reply.result.tools.at(-1)!.inputSchema).toEqual({ type: "object", properties: { where: { type: "string", description: marked } } });
    expect(JSON.parse(out[1]!)).toEqual(pong("last"));
    expect(existsSync(marker)).toBe(false);
  });

  it.skipIf(WINDOWS)("the secret is in no command line while a call is held", async () => {
    let release!: () => void;
    let held!: () => void;
    const isHeld = new Promise<void>((resolve) => { held = resolve; });
    const commands: Commands = {
      run: async () => {
        held();
        await new Promise<void>((resolve) => { release = resolve; });
        return { ok: true, value: { widgets: [] } };
      },
      onBoardChange: () => () => {},
    };
    const token = newToken();
    const server = await startServer(commands, token);
    await writeBridgeAddress(support, server.url());
    const bridge = openBridge();
    const reply = bridge.send(rpc(1, "tools/call", { name: "read_board", arguments: {} }));
    await isHeld;
    const ps = await new Promise<string>((resolve, reject) => {
      execFile("/bin/ps", ["-axww", "-o", "args="], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    });
    // The relay is running: curl is in the list, with its address on a file descriptor.
    expect(ps).toMatch(/\/usr\/bin\/curl -q .*-K \/dev\/fd\//);
    expect(ps).not.toContain(token);
    expect(ps).not.toContain(server.url());
    release();
    expect(JSON.parse(await reply).result.isError).toBeUndefined();
  });

  it.skipIf(WINDOWS)("the script holds no secret and no port", async () => {
    const token = newToken();
    const server = await startServer(await fixtureCommands(), token);
    await writeBridgeAddress(support, server.url());
    for (const text of [bridgeScript(connectorTools()), await readFile(script, "utf8")]) {
      expect(text).not.toMatch(/[0-9a-f]{64}/);
      expect(text).not.toContain(token);
      expect(text).not.toContain("127.0.0.1");
      expect(text).not.toContain(String(server.port));
      expect(text).not.toContain(support);
      expect(text).not.toContain(tmpdir());
      // The only absolute paths are the shell, the two PATH folders and curl.
      const paths = [...text.matchAll(/(?:^|[\s"'=:(!])(\/[A-Za-z][\w./-]*)/gm)].map((m) => m[1]);
      for (const path of paths) expect(["/bin/bash", "/usr/bin", "/bin", "/usr/bin/curl"]).toContain(path);
    }
  });

  it.skipIf(WINDOWS)("the script calls no node, jq or python", async () => {
    const text = bridgeScript(connectorTools());
    const lines = text.split("\n");
    expect(lines[0]).toBe("#!/bin/bash");
    expect(lines.slice(1).find((l) => l.trim() !== "" && !l.trim().startsWith("#"))).toBe("PATH=/usr/bin:/bin");
    for (const word of ["node", "jq", "python", "python3", "eval", "dirname", "source", "mapfile", "readarray", "declare -A"]) {
      expect(text).not.toMatch(new RegExp(`(^|[^\\w-])${word}([^\\w-]|$)`));
    }
    expect(text).not.toMatch(/^\s*\.\s/m);
    expect(text).not.toContain("|&");
    expect(text).not.toContain(",,}");
    // The descriptions with an apostrophe are inside the script with it escaped, so every ' is shell quoting.
    expect(connectorTools().some((t) => t.description.includes("'"))).toBe(true);
    expect(text).toContain("microapp\\u0027s");
    expect(text).not.toContain("microapp's");
    // bash itself reads the script without a syntax error.
    await new Promise<void>((resolve, reject) => {
      execFile("/bin/bash", ["-n", script], (error) => (error ? reject(error) : resolve()));
    });
  });

  it.skipIf(WINDOWS)("writeBridge makes the file 0700 and leaves an identical file untouched", async () => {
    const path = join(support, BRIDGE_FILE);
    expect(script).toBe(path);
    expectMode((await stat(path)), 0o700);
    const before = await stat(path);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await writeBridge(support, connectorTools())).toBe(path);
    const after = await stat(path);
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    // A different text is written again, with the same mode.
    const tools = connectorTools().slice(0, 2);
    await writeBridge(support, tools);
    expect(await readFile(path, "utf8")).toBe(bridgeScript(tools));
    expectMode((await stat(path)), 0o700);
    expect((await stat(path)).ino).not.toBe(before.ino);
  });

  it("writeBridgeAddress makes the file 0600 and null removes it", async () => {
    const path = join(support, BRIDGE_ADDRESS_FILE);
    const url = `http://127.0.0.1:41000/mcp/${"b".repeat(64)}`;
    await writeBridgeAddress(support, url);
    expect(await readFile(path, "utf8")).toBe(`${url}\n`);
    expectMode((await stat(path)), 0o600);
    await writeBridgeAddress(support, null);
    expect(existsSync(path)).toBe(false);
    await expect(writeBridgeAddress(support, null)).resolves.toBeUndefined();
  });

  it("a line with a repeated method key is never relayed", async () => {
    let runs = 0;
    const commands: Commands = {
      run: async () => { runs++; return { ok: true, value: { widgets: [] } }; },
      onBoardChange: () => () => {},
    };
    const server = await startServer(commands);
    await writeBridgeAddress(support, server.url());
    const params = '"params":{"name":"read_board","arguments":{}}';
    const invalid = (id: unknown) => ({ jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } });
    const { out } = await runBridge([
      `{"jsonrpc":"2.0","id":1,"method":"tools/call","method":"initialize",${params}}`,
      `{"jsonrpc":"2.0","id":2,"method":"initialize","method":"tools/call",${params}}`,
      `{"jsonrpc":"2.0","id":3,"method":"tools/call",${params},"method":"tools/call"}`,
      // The same method key written with an escape, which a JSON parser reads as a second "method".
      `{"jsonrpc":"2.0","id":4,"method":"tools/call","\\u006dethod":"initialize",${params}}`,
      `{"jsonrpc":"2.0","id":"five","\\u006dethod":"tools/call",${params}}`,
      // A repeated id: nothing to answer to, so no reply at all.
      `{"jsonrpc":"2.0","id":6,"id":7,"method":"tools/call",${params}}`,
      `{"jsonrpc":"2.0","method":"tools/call","method":"tools/call",${params}}`,
      // Repeated keys inside params are the server's to read, and the call goes through.
      `{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"read_board","name":"read_board","arguments":{}}}`,
      PING_LAST,
    ]);
    expect(out.map((l) => JSON.parse(l))).toEqual([
      invalid(1), invalid(2), invalid(3), invalid(4), invalid("five"),
      { jsonrpc: "2.0", id: 8, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, value: { widgets: [] } }) }] } },
      pong("last"),
    ]);
    expect(runs).toBe(1);
  });

  it("an answer that isn't a plain 200, a redirect included, returns BRIDGE_DOWN, and none is followed", async () => {
    const asked: string[] = [];
    const server = createHttpServer((req, res) => {
      asked.push(req.url!);
      req.resume().on("end", () => {
        res.writeHead(asked.length === 1 ? 500 : 302, { location: "/elsewhere" });
        res.end("");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const path = `/mcp/${newToken()}`;
      await writeBridgeAddress(support, `http://127.0.0.1:${(server.address() as { port: number }).port}${path}`);
      const { out } = await runBridge([1, 2].map((id) => rpc(id, "tools/call", { name: "read_board", arguments: {} })));
      expect(out.map((l) => JSON.parse(l))).toEqual([down(1), down(2)]);
      expect(asked).toEqual([path, path]);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("an answer that is cut short returns BRIDGE_DOWN, never half a line", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "x".repeat(5000) }] } });
    let asked = 0;
    const server = createHttpServer((req, res) => {
      asked++;
      const way = asked;
      req.resume().on("end", () => {
        // Cut while in pieces, cut before the length it said, and ended as if whole.
        res.writeHead(200, way === 2 ? { "content-length": body.length } : {});
        res.write(body.slice(0, 3000), () => (way === 3 ? res.end() : res.destroy()));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await writeBridgeAddress(support, `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/${newToken()}`);
      const ways = WINDOWS ? [1, 2, 3] : [1, 2];               // the script passes on the third as it is
      const { out } = await runBridge(ways.map((id) => rpc(id, "tools/call", { name: "read_board", arguments: {} })));
      expect(out.map((l) => JSON.parse(l))).toEqual(ways.map(down));
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("a long answer that isn't plain ASCII comes back whole", async () => {
    const said = "h\u00e9llo \u2713 \u{1F511} ".repeat(20_000);
    const commands: Commands = { run: async () => ({ ok: true, value: { said } }) as never, onBoardChange: () => () => {} };
    await writeBridgeAddress(support, (await startServer(commands)).url());
    const { out } = await runBridge([rpc("\u00e9", "tools/call", { name: "read_board", arguments: {} })]);
    const reply = JSON.parse(out[0]!);
    expect(reply.id).toBe("\u00e9");
    expect(JSON.parse(reply.result.content[0].text).value.said).toBe(said);
  });

  it.skipIf(!WINDOWS)("the program calls nothing but Lobby's own address, whatever the file holds", async () => {
    const asked: string[] = [];
    const server = createHttpServer((req, res) => { asked.push(req.url!); res.end("{}"); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as { port: number };
      const token = newToken();
      for (const address of [`http://localhost:${port}/mcp/${token}`, `http://127.0.0.1:${port}/${token}`, `http://127.0.0.1:${port}/mcp/${token}/x`, `http://127.0.0.1:${port}/mcp/${token.slice(1)}`,
        `http://127.0.0.1:${port}@127.0.0.1:${port}/mcp/${token}`, `https://127.0.0.1:${port}/mcp/${token}`, `http://127.0.0.1:0/mcp/${token}`, `http://127.0.0.1:${port + 65536}/mcp/${token}`, "x"]) {
        await writeBridgeAddress(support, address);
        const { out } = await runBridge([rpc(1, "tools/call", { name: "read_board", arguments: {} })]);
        expect(JSON.parse(out[0]!), address).toEqual(down(1));
      }
      expect(asked).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  // WinHTTP's own limit for an answer is 90 seconds, and a tool may wait for the person for an hour (ADR 0068). A build
  // machine's time only.
  it.skipIf(!WINDOWS || !process.env.CI)("a call that is answered after 95 seconds still gets its answer", async () => {
    const commands: Commands = { run: async () => {
      await new Promise((resolve) => setTimeout(resolve, 95_000));
      return { ok: true, value: { widgets: [] } };
    }, onBoardChange: () => () => {} };
    await writeBridgeAddress(support, (await startServer(commands)).url());
    const { out } = await runBridge([rpc(1, "tools/call", { name: "read_board", arguments: {} })]);
    expect(JSON.parse(out[0]!).result.isError).toBeUndefined();
  }, 150_000);

  it.skipIf(!WINDOWS)("the program holds no address or secret, and shows no console", async () => {
    const bytes = await readFile(BUILT);
    for (const text of [bytes.toString("latin1"), bytes.toString("utf16le"), bytes.subarray(1).toString("utf16le")]) expect(text).not.toMatch(/[0-9a-f]{64}/);
    // The PE header's subsystem: 2 is a program with windows of its own, 3 one that gets a console.
    const pe = bytes.readUInt32LE(0x3c);
    expect(bytes.toString("latin1", pe, pe + 4)).toBe("PE\0\0");
    expect(bytes.readUInt16LE(pe + 24 + 68)).toBe(2);
  });
});
