import { readdirSync, readFileSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

describe("startMcpServer, the one-shot path", () => {
  const CALL = (id: unknown = 9, name = "echo") => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: { text: "hi" } } });
  const oneShot = (scope: string) => scope === "scope-a";

  it("a tools/call with no session id on a one-shot scope gets one JSON reply and makes no session", async () => {
    const call = vi.fn(async (_scope: string, _name: string, args: Record<string, unknown>): Promise<McpToolResult> => ({ content: [{ type: "text", text: String(args.text) }] }));
    const server = await start({ oneShot, call });
    for (const id of [9, "nine"]) {
      const res = await send(server, { headers: { accept: "application/json" }, body: CALL(id) });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("application/json");
      expect(res.headers["mcp-session-id"]).toBeUndefined();
      expect(JSON.parse(await text(res))).toEqual({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "hi" }] } });
    }
    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenCalledWith("scope-a", "echo", { text: "hi" });
    // No session was made: a request that needs one is still refused, and a thrown call is FAILED.
    const list = await send(server, { body: rpc("tools/list") });
    expect(list.statusCode).toBe(400);
    expect(JSON.parse(await text(list)).error.message).toBe("Bad Request: Mcp-Session-Id header is required");
    const failing = await start({ oneShot, call: async () => { throw new Error("secret detail"); } });
    const res = await send(failing, { body: CALL(1) });
    const raw = await text(res);
    expect(raw).not.toContain("secret detail");
    expect(JSON.parse(raw)).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "The tool failed." }], isError: true } });
  });

  it("the same request on a scope without oneShot is refused as before", async () => {
    const call = vi.fn(async (): Promise<McpToolResult> => ({ content: [{ type: "text", text: "ran" }] }));
    const refused = async (server: McpServer, path: string, body: string) => {
      const res = await send(server, { path, body });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(await text(res))).toEqual({ jsonrpc: "2.0", error: { code: -32000, message: "Bad Request: Mcp-Session-Id header is required" }, id: null });
    };
    const without = await start({ call });
    await refused(without, "/mcp/a", CALL());
    const withOneShot = await start({ oneShot, call });
    await refused(withOneShot, "/mcp/b", CALL());
    // On the one-shot scope itself, a call with no id, or an id that is null or of another type, is refused too.
    await refused(withOneShot, "/mcp/a", JSON.stringify({ jsonrpc: "2.0", method: "tools/call", params: { name: "echo", arguments: {} } }));
    for (const id of [null, true, {}, [1]]) await refused(withOneShot, "/mcp/a", CALL(id));
    expect(call).not.toHaveBeenCalled();
  });

  it("a one-shot call with a wrong secret, an Origin header or a foreign Host gets no tool", async () => {
    const call = vi.fn(async (): Promise<McpToolResult> => ({ content: [{ type: "text", text: "ran" }] }));
    const server = await start({ oneShot: () => true, call });
    const cases: [Sent, number][] = [
      [{ path: "/mcp/zzz" }, 404],
      [{ path: "/mcp" }, 404],
      [{ headers: { origin: "http://example.test" } }, 403],
      [{ headers: { origin: "null" } }, 403],
      [{ headers: { host: `localhost:${server.port}` } }, 403],
      [{ headers: { host: "127.0.0.1" } }, 403],
      [{ headers: { "mcp-session-id": "00000000-0000-4000-8000-000000000001" } }, 404],
      [{ method: "PUT" }, 405],
      [{ body: Buffer.alloc(1_048_577, "x") }, 413],
    ];
    for (const [sent, status] of cases) {
      const res = await send(server, { body: CALL(), ...sent });
      res.resume();
      expect(res.statusCode, JSON.stringify(sent.headers ?? sent.path ?? sent.method)).toBe(status);
    }
    const notJson = await send(server, { body: "{not json" });
    await text(notJson);
    expect(notJson.statusCode).toBe(400);
    expect(call).not.toHaveBeenCalled();
  });

  it("a one-shot call that ends after close or after the client left writes nothing and throws nothing", async () => {
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => { finish = resolve; });
    const releases: (() => void)[] = [];
    const server = await start({
      oneShot: () => true,
      call: () => new Promise((resolve) => {
        releases.push(() => resolve({ content: [{ type: "text", text: "late" }] }));
        if (releases.length === 2) finish();
      }),
    });
    const left = new Promise<void>((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port: server.port, method: "POST", path: "/mcp/a", setHost: false,
        headers: { host: `127.0.0.1:${server.port}`, "content-type": "application/json" },
      });
      req.on("error", () => resolve());
      req.on("response", () => reject(new Error("answered")));
      req.end(CALL(1));
      setTimeout(() => { req.destroy(); resolve(); }, 200);
    });
    const cut = send(server, { body: CALL(2) }).then(() => "answered", () => "cut");
    await settled;
    await left;
    await server.close();
    expect(await cut).toBe("cut");
    for (const release of releases) release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.stopped()).toBe(true);
  });

  it("the recorded exchange replays unchanged", async () => {
    // What the real `claude` program and the merged endpoint said to each other, one request per file, scrubbed.
    const exchange = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/claude-code/mcp-exchange");
    type Recorded = {
      method: string; path: string;
      headers: Record<"accept" | "content-type" | "mcp-method" | "mcp-protocol-version", string | null> & { "mcp-session-id": boolean };
      body: unknown;
      reply: { status: number; contentType: string | null; body: string; open: boolean };
    };
    const recorded: Recorded[] = readdirSync(exchange).filter((f) => /^\d+\.json$/.test(f)).sort()
      .map((f) => JSON.parse(readFileSync(join(exchange, f), "utf8")));
    // As in mcp-endpoint.replay.test.ts: the JSON-RPC messages a reply carries, with ids and session ids set aside.
    const messages = (contentType: string | null, body: string): unknown[] => {
      if (body === "") return [];
      const texts = contentType === "text/event-stream"
        ? body.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim())
        : [body];
      return texts.map((t) => {
        const { id: _id, ...rest } = JSON.parse(t) as Record<string, unknown>;
        return JSON.parse(JSON.stringify(rest).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<session>"));
      });
    };
    const replyOf = (method: string) => {
      const r = recorded.find((x) => (x.body as { method?: string } | null)?.method === method)!;
      return messages(r.reply.contentType, r.reply.body)[0] as { result: Record<string, unknown> };
    };
    const serverInfo = replyOf("initialize").result.serverInfo as { name: string; version: string };
    const tools = replyOf("tools/list").result.tools as McpTool[];
    const callResult = replyOf("tools/call").result as unknown as McpToolResult;

    const server = await start({
      name: serverInfo.name, version: serverInfo.version, oneShot: () => true,
      authorize: (path) => (path === "/mcp/replay" ? "replay" : undefined),
      tools: () => tools,
      call: async () => callResult,
    });
    const open: IncomingMessage[] = [];
    let sessionId: string | undefined;
    try {
      for (const r of recorded) {
        const headers: Record<string, string> = {};
        for (const name of ["accept", "content-type", "mcp-method", "mcp-protocol-version"] as const) {
          const value = r.headers[name];
          if (value !== null) headers[name] = value;
        }
        if (r.headers["mcp-session-id"]) headers["mcp-session-id"] = sessionId ?? "";
        const res = await new Promise<IncomingMessage>((resolve, reject) => {
          const req = request({
            host: "127.0.0.1", port: server.port, method: r.method, path: r.path.replace("<token>", "replay"), setHost: false,
            headers: { host: `127.0.0.1:${server.port}`, ...headers },
          }, resolve);
          req.on("error", reject);
          req.end(r.body === null ? undefined : JSON.stringify(r.body));
        });
        expect(res.statusCode, `${r.method} ${JSON.stringify(r.body)}`).toBe(r.reply.status);
        expect(res.headers["content-type"] ?? null).toBe(r.reply.contentType);
        const sid = res.headers["mcp-session-id"];
        if (typeof sid === "string") sessionId ??= sid;
        if (r.reply.open) {
          open.push(res);
          continue;
        }
        expect(messages(res.headers["content-type"] ?? null, await text(res))).toEqual(messages(r.reply.contentType, r.reply.body));
      }
    } finally {
      for (const res of open) res.destroy();
    }
  });
});

describe("startMcpServer, onStopped", () => {
  it("onStopped is called once when the server stops, and not for a listen that fails", async () => {
    const onStopped = vi.fn();
    const server = await start({ onStopped });
    const taken = vi.fn();
    await expect(start({ port: server.port, onStopped: taken })).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(taken).not.toHaveBeenCalled();
    expect(onStopped).not.toHaveBeenCalled();
    await server.close();
    await server.close();
    expect(onStopped).toHaveBeenCalledTimes(1);
  });
});
