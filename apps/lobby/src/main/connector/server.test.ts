import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { connect as tcpConnect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { COMMAND_NAMES, createCommands, type Commands, type Surfaces, type Where } from "../commands";
import type { Microapp, ToolDef } from "../microapps/manifest";
import { folderRegistry, type MicroappRegistry } from "../microapps/registry";
import { createToolRegistry, type ToolRegistry } from "../microapps/tools";
import { startConnectorServer, type ConnectorServer } from "./server";
import { connectorTools } from "./tools";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");

let dir: string;
const servers: ConnectorServer[] = [];
const clients: Client[] = [];
const blockers: Server[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-connector-server-"));
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) await server.close();
  for (const blocker of blockers.splice(0)) await new Promise<void>((resolve) => blocker.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

// A stand-in for the real windows, which remembers what is open.
function standInSurfaces(): Surfaces {
  const opened = new Map<string, Where>();
  return {
    where: (id) => opened.get(id) ?? "no",
    open: async (id, where) => { opened.set(id, where); },
    close: async (id) => { opened.delete(id); },
    bringForward: () => {},
  };
}

// A loopback port the OS says is free now.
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

// Holds a loopback port open until the test ends.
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

const newToken = () => randomBytes(32).toString("hex");

async function start(microapps?: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean }): Promise<{ server: ConnectorServer; commands: Commands; token: string }> {
  const commands = createCommands({ registry: await folderRegistry(fixtures), dir, layout: { widgets: [] }, surfaces: standInSurfaces() });
  const token = newToken();
  // The free port can be taken by another process before the server listens, so a clash picks another.
  for (let tries = 1; ; tries++) {
    try {
      const server = await startConnectorServer({ commands, port: await freePort(), token, ...(microapps ? { microapps } : {}) });
      servers.push(server);
      return { server, commands, token };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || tries >= 5) throw error;
    }
  }
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ name: "connector-test", version: "0.0.0" });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}

function rawPost(url: string, headers: Record<string, string>): Promise<number> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: "POST",
      setHost: false,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(body);
  });
}

function refusesConnections(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tcpConnect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(false); });
    socket.once("error", () => resolve(true));
  });
}

type ToolReply = { content: { type: string; text: string }[]; isError?: boolean };

describe("connector server", () => {
  it("the client lists eight tools when no microapp has outside-tools on", async () => {
    // A microapp that lists a tool, with its outside-tools switch off.
    const show: ToolDef = { name: "show", description: "Shows the weather.", inputSchema: { type: "object", properties: {} } };
    const weather: Microapp = { id: "weather", name: "Weather", version: "1.0.0", description: "", page: "index.html", permissions: [], tools: [show], dir: "microapps/weather" };
    const registry: MicroappRegistry = { list: () => [weather], get: (id) => (id === "weather" ? weather : undefined) };
    const tools = createToolRegistry({ registry, mayUse: () => true, runner: { run: async () => "done" }, maxResultBytes: 1024, timeoutMs: 1000 });
    const { server, token } = await start({ registry, tools, outside: () => false });
    expect(server.url()).toBe(`http://127.0.0.1:${server.port}/mcp/${token}`);
    const client = await connect(server.url());
    const listed = (await client.listTools()).tools;
    expect(listed.map((t) => t.name)).toEqual([...COMMAND_NAMES]);
    expect(listed.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))).toEqual(connectorTools());
  });

  it("add_widget through the client is in the layout the commands hold and in board.json", async () => {
    const { server, commands } = await start();
    const client = await connect(server.url());
    const reply = await client.callTool({ name: "add_widget", arguments: { id: "both" } }) as ToolReply;
    expect(reply.isError).toBeFalsy();
    const layout = { widgets: [{ id: "both", size: "medium" }] };
    expect(JSON.parse(reply.content[0]!.text)).toEqual({ ok: true, value: layout });
    expect(await commands.run("read_board", {})).toEqual({ ok: true, value: layout });
    expect(JSON.parse(await readFile(join(dir, "board.json"), "utf8"))).toEqual(layout);
  });

  it("a refused command reaches the client as an error result, not as a dropped connection", async () => {
    const { server } = await start();
    const client = await connect(server.url());
    const refused = await client.callTool({ name: "remove_widget", arguments: { id: "both" } }) as ToolReply;
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0]!.text)).toEqual({ ok: false, reason: "That widget is not on the board." });
    const unknown = await client.callTool({ name: "install", arguments: {} }) as ToolReply;
    expect(unknown.isError).toBe(true);
    const next = await client.callTool({ name: "read_board", arguments: {} }) as ToolReply;
    expect(next.isError).toBeFalsy();
    expect(JSON.parse(next.content[0]!.text)).toEqual({ ok: true, value: { widgets: [] } });
  });

  it("a request with the wrong token gets no tool", async () => {
    const { server, token } = await start();
    const url = new URL(server.url());
    const wrong = new URL(url.href);
    let other = newToken();
    while (other === token) other = newToken();
    wrong.pathname = `/mcp/${other}`;
    await expect(connect(wrong.href)).rejects.toThrow();
    expect(await rawPost(wrong.href, { host: url.host })).toBe(404);
    wrong.pathname = "/mcp";
    await expect(connect(wrong.href)).rejects.toThrow();
    expect(await rawPost(wrong.href, { host: url.host })).toBe(404);
    wrong.pathname = `/mcp/${token.toUpperCase()}`;
    expect(await rawPost(wrong.href, { host: url.host })).toBe(404);
    expect(await rawPost(url.href, { host: url.host })).not.toBe(404);
  });

  it("a request with an Origin header or a foreign Host is refused", async () => {
    const { server } = await start();
    const url = new URL(server.url());
    expect(await rawPost(url.href, { host: url.host, origin: "http://example.test" })).toBe(403);
    expect(await rawPost(url.href, { host: url.host, origin: "null" })).toBe(403);
    expect(await rawPost(url.href, { host: `localhost:${url.port}` })).toBe(403);
    expect(await rawPost(url.href, { host: `example.test:${url.port}` })).toBe(403);
    expect(await rawPost(url.href, { host: url.host })).not.toBe(403);
  });

  it("a port that is taken rejects with code EADDRINUSE", async () => {
    const commands = createCommands({ registry: await folderRegistry(fixtures), dir, layout: { widgets: [] }, surfaces: standInSurfaces() });
    const port = await occupyPort();
    const token = newToken();
    const error = await startConnectorServer({ commands, port, token }).then(
      (server) => { servers.push(server); return undefined; },
      (e: unknown) => e as NodeJS.ErrnoException,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error!.code).toBe("EADDRINUSE");
    expect(error!.message).not.toContain(token);
  });

  it("after close nothing listens on the port", async () => {
    const { server } = await start();
    const client = await connect(server.url());
    await client.listTools();
    expect(server.stopped()).toBe(false);
    await server.close();
    expect(server.stopped()).toBe(true);
    expect(await refusesConnections(server.port)).toBe(true);
  });

  it("a token that is not 64 hex characters, or a port that is not 1 to 65535, is refused before listening", async () => {
    const commands = createCommands({ registry: await folderRegistry(fixtures), dir, layout: { widgets: [] }, surfaces: standInSurfaces() });
    const good = newToken();
    const port = await freePort();
    const badTokens = [good.toUpperCase(), good.slice(1), `${good}0`, "", `${good.slice(0, 63)}g`];
    for (const token of badTokens) {
      const error = await startConnectorServer({ commands, port, token }).then(() => undefined, (e: unknown) => e as Error);
      expect(error).toBeInstanceOf(Error);
      if (token) expect(error!.message).not.toContain(token);
      expect(error!.message.toLowerCase()).not.toContain(good.slice(0, 8));
    }
    for (const bad of [0, -1, 65_536, 1.5, Number.NaN]) {
      const error = await startConnectorServer({ commands, port: bad, token: good }).then(() => undefined, (e: unknown) => e as Error);
      expect(error).toBeInstanceOf(Error);
      expect(error!.message).not.toContain(good);
    }
    // Nothing was left listening on the port that was free.
    expect(await refusesConnections(port)).toBe(true);
  });
});
