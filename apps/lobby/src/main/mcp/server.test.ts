import { request, type IncomingMessage } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startMcpServer, type McpServer, type McpServerOptions, type McpTool, type McpToolResult } from "./server";

const TOOL: McpTool = {
  name: "echo",
  description: "Says back what it was given.",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
};
const SCOPES: Record<string, string> = { "/mcp/a": "scope-a", "/mcp/b": "scope-b" };

const servers: McpServer[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const s of servers.splice(0)) await s.close();
});

async function start(overrides: Partial<McpServerOptions> = {}) {
  const opts: McpServerOptions = {
    name: "test_server", version: "0.0.0",
    authorize: (path) => SCOPES[path],
    tools: () => [TOOL],
    call: async (_scope, _name, args): Promise<McpToolResult> => ({ content: [{ type: "text", text: String(args.text) }] }),
    ...overrides,
  };
  const server = await startMcpServer(opts);
  servers.push(server);
  return server;
}

type Sent = { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer };

// Sends one request with Host set by hand, and resolves with the response once its headers are in.
function send(server: McpServer, { method = "POST", path = "/mcp/a", headers = {}, body }: Sent): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1", port: server.port, method, path, setHost: false,
      headers: {
        host: `127.0.0.1:${server.port}`, accept: "application/json, text/event-stream", "content-type": "application/json",
        ...headers,
      },
    }, resolve);
    req.on("error", reject);
    req.end(body);
  });
}

async function text(res: IncomingMessage): Promise<string> {
  let out = "";
  res.setEncoding("utf8");
  for await (const chunk of res) out += chunk;
  return out;
}

const rpc = (method: string, params: Record<string, unknown> = {}, id = 1) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
const INIT = rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } }, 0);

async function initialize(server: McpServer, path = "/mcp/a"): Promise<string> {
  const res = await send(server, { path, body: INIT });
  await text(res);
  expect(res.statusCode).toBe(200);
  const sid = res.headers["mcp-session-id"];
  expect(typeof sid).toBe("string");
  return sid as string;
}

// The JSON-RPC messages in the data lines of an event stream.
const dataOf = (body: string) =>
  body.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)) as Record<string, unknown>);

describe("startMcpServer", () => {
  it("a tool call that settles after 20 s is answered on an event stream that carried at least one keepalive line", async () => {
    const server = await start({
      call: () => new Promise((resolve) => setTimeout(() => resolve({ content: [{ type: "text", text: "late" }] }), 20_000)),
    });
    const sid = await initialize(server);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const res = await send(server, {
      headers: { "mcp-session-id": sid }, body: rpc("tools/call", { name: "echo", arguments: { text: "x" } }, 7),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/event-stream");
    const body = text(res);
    await vi.advanceTimersByTimeAsync(20_000);
    const raw = await body;
    expect(raw.split("\n")).toContain(": keepalive");
    expect(dataOf(raw)).toEqual([{ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "late" }] } }]);
  });

  it("a port that is taken rejects with code EADDRINUSE", async () => {
    const first = await start();
    await expect(start({ port: first.port })).rejects.toMatchObject({ code: "EADDRINUSE" });
  });

  it("a path authorize does not know gets 404, and tools and call are never asked", async () => {
    const tools = vi.fn(() => [TOOL]);
    const call = vi.fn(async () => ({ content: [{ type: "text" as const, text: "ran" }] }));
    const server = await start({ tools, call });
    const sid = await initialize(server);
    for (const path of ["/mcp/zzz", "/mcp", "/", "/mcp/a/extra"]) {
      for (const body of [INIT, rpc("tools/list"), rpc("tools/call", { name: "echo", arguments: { text: "x" } })]) {
        const res = await send(server, { path, headers: { "mcp-session-id": sid }, body });
        await text(res);
        expect(res.statusCode).toBe(404);
      }
    }
    expect(tools).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("a session id opened under one scope gets 404 under another", async () => {
    const server = await start();
    const sid = await initialize(server, "/mcp/a");
    const other = await send(server, { path: "/mcp/b", headers: { "mcp-session-id": sid }, body: rpc("tools/list") });
    await text(other);
    expect(other.statusCode).toBe(404);
    const stream = await send(server, { method: "GET", path: "/mcp/b", headers: { "mcp-session-id": sid, accept: "text/event-stream" } });
    stream.destroy();
    expect(stream.statusCode).toBe(404);
    const unknown = await send(server, { headers: { "mcp-session-id": "00000000-0000-4000-8000-000000000001" }, body: rpc("tools/list") });
    await text(unknown);
    expect(unknown.statusCode).toBe(404);
    const own = await send(server, { path: "/mcp/a", headers: { "mcp-session-id": sid }, body: rpc("tools/list") });
    expect(own.statusCode).toBe(200);
    expect(dataOf(await text(own))[0].result).toEqual({ tools: [TOOL] });
  });

  it("an Origin header, a Host of localhost, and a Host without the port each get 403", async () => {
    const authorize = vi.fn((path: string) => SCOPES[path]);
    const server = await start({ authorize });
    for (const headers of <Record<string, string>[]>[
      { origin: "http://example.test" },
      { origin: "null" },
      { host: `localhost:${server.port}` },
      { host: "127.0.0.1" },
    ]) {
      const res = await send(server, { headers, body: INIT });
      await text(res);
      expect(res.statusCode).toBe(403);
    }
    expect(authorize).not.toHaveBeenCalled();
  });

  it("a body of 1 MB plus one byte gets 413", async () => {
    const server = await start();
    const res = await send(server, { body: Buffer.alloc(1_048_577, "x") });
    res.resume();
    expect(res.statusCode).toBe(413);
    const fits = await send(server, { body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/x", pad: "x".repeat(1_048_400) }) });
    fits.resume();
    expect(fits.statusCode).not.toBe(413);
  });

  it("a body that is not JSON gets 400", async () => {
    const server = await start();
    for (const body of ["{not json", "[]", `[${INIT}]`]) {
      const res = await send(server, { body });
      await text(res);
      expect(res.statusCode).toBe(400);
    }
  });

  it("a method nobody recorded gets a JSON-RPC error and no handler runs", async () => {
    const tools = vi.fn(() => [TOOL]);
    const call = vi.fn(async () => ({ content: [{ type: "text" as const, text: "ran" }] }));
    const server = await start({ tools, call });
    const sid = await initialize(server);
    for (const method of ["ping", "resources/list", "prompts/list", "tools/run"]) {
      const res = await send(server, { headers: { "mcp-session-id": sid }, body: rpc(method, {}, 3) });
      const [message] = dataOf(await text(res));
      expect(message).toMatchObject({ jsonrpc: "2.0", id: 3, error: { code: -32601 } });
    }
    expect(tools).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("a call handler that throws is answered with isError and nothing of the arguments is in the reply", async () => {
    const secret = "distinctive-argument-4f1c";
    const server = await start({
      call: async (_scope, _name, args) => {
        throw new Error(`failed on ${String(args.text)}`);
      },
    });
    const sid = await initialize(server);
    const res = await send(server, { headers: { "mcp-session-id": sid }, body: rpc("tools/call", { name: "echo", arguments: { text: secret } }, 4) });
    const raw = await text(res);
    expect(raw).not.toContain(secret);
    const [message] = dataOf(raw);
    expect(message.id).toBe(4);
    expect((message.result as McpToolResult).isError).toBe(true);
  });

  it("close ends a waiting event stream and stopped turns true", async () => {
    const server = await start({ call: () => new Promise(() => {}) });
    const sid = await initialize(server);
    const res = await send(server, { headers: { "mcp-session-id": sid }, body: rpc("tools/call", { name: "echo", arguments: { text: "x" } }, 5) });
    expect(res.headers["content-type"]).toBe("text/event-stream");
    const ended = new Promise<void>((resolve) => res.on("close", () => resolve()));
    let raw = "";
    res.setEncoding("utf8");
    res.on("data", (chunk: string) => (raw += chunk));
    expect(server.stopped()).toBe(false);
    await server.close();
    await ended;
    expect(server.stopped()).toBe(true);
    // The waiting call gets an error, never a result, so a client cannot read the close as an answer.
    expect(dataOf(raw)).toEqual([{ jsonrpc: "2.0", id: 5, error: { code: -32000, message: "The server closed." } }]);
    await server.close();
    expect(server.stopped()).toBe(true);
  });
});
