import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface McpTool { name: string; description: string; inputSchema: Record<string, unknown> }
export interface McpToolResult { content: { type: "text"; text: string }[]; isError?: boolean }
export interface McpServerOptions {
  name: string; version: string;
  port?: number;                                   // absent: any free loopback port
  authorize(path: string): string | undefined;     // the caller's scope for this path, or undefined for a 404
  tools(scope: string): McpTool[];
  call(scope: string, name: string, args: Record<string, unknown>): Promise<McpToolResult>;
  oneShot?(scope: string): boolean;   // true: a tools/call with no session id is answered at once, as one JSON reply, and makes no session
  onStopped?(): void;                  // called once when the server stops listening, closed or failed, by close() or on its own
}
export interface McpServer { port: number; stopped(): boolean; close(): Promise<void> }

// Everything below reproduces what the merged library answered the real `claude` program, as recorded in
// test/fixtures/claude-code/mcp-exchange/. Nothing else is answered.
const PROTOCOL_VERSION = "2025-11-25";
// The JSON-RPC methods the recording shows: server/discover, initialize, notifications/initialized, tools/list and
// tools/call. Each is answered below in its recorded form.
const MAX_BODY = 1_048_576;
const KEEPALIVE_MS = 15_000;
const IDLE_MS = 10 * 60_000;
const FAILED: McpToolResult = { content: [{ type: "text", text: "The tool failed." }], isError: true };

type Session = { scope: string; inFlight: number; lastActive: number };
type Id = string | number | null;

// Lobby's own MCP server on loopback HTTP. Nothing from a request's body is stored past the request, logged or
// put in an error: the session map holds only its id, scope and activity.
export async function startMcpServer(opts: McpServerOptions): Promise<McpServer> {
  const sessions = new Map<string, Session>(); // by MCP session id
  const streams = new Map<ServerResponse, { call?: Id }>(); // event streams still open, and the tool call each waits on
  let stopped = false;
  let told = false; // onStopped is called once, and only for a server that was listening
  let listening = false;
  let closing: Promise<void> | undefined;

  const http = createServer((req, res) => {
    try {
      handle(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  function ended(): void {
    stopped = true;
    if (told || !listening) return;
    told = true;
    try {
      opts.onStopped?.();
    } catch {
      // The owner's failure never reaches the server.
    }
  }
  http.on("close", ended);
  http.on("error", ended);
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(opts.port ?? 0, "127.0.0.1", () => {
      http.off("error", reject);
      resolve();
    });
  });
  const port = (http.address() as AddressInfo).port;
  listening = true;

  function handle(req: IncomingMessage, res: ServerResponse): void {
    // Once closing, a kept-alive connection gets no answer and no call.
    if (closing) {
      req.socket.destroy();
      return;
    }
    if (req.headers.origin !== undefined || req.headers.host !== `127.0.0.1:${port}`) {
      refuse(req, res, 403);
      return;
    }
    const scope = opts.authorize((req.url ?? "").split("?")[0]);
    if (scope === undefined) {
      refuse(req, res, 404);
      return;
    }
    // A session belongs to the scope whose address opened it.
    const sid = req.headers["mcp-session-id"];
    const session = typeof sid === "string" ? sessions.get(sid) : undefined;
    if (sid !== undefined && session?.scope !== scope) {
      refuse(req, res, 404);
      return;
    }
    if (req.method !== "POST" && req.method !== "GET") {
      refuse(req, res, 405);
      return;
    }
    if (session) {
      session.inFlight++;
      res.on("close", () => {
        session.inFlight--;
        session.lastActive = Date.now();
      });
    }
    if (req.method === "GET") {
      if (!session) {
        refuse(req, res, 400);
        return;
      }
      // The stream the program opens for messages from the server. None are sent, so it only keeps alive.
      openStream(res, sid as string);
      return;
    }
    readBody(req, res, (raw) => {
      let msg: unknown;
      try {
        msg = JSON.parse(raw);
      } catch {
        msg = undefined;
      }
      if (typeof msg !== "object" || msg === null || Array.isArray(msg)) {
        json(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null });
        return;
      }
      void post(msg as Record<string, unknown>, scope, typeof sid === "string" ? sid : undefined, res);
    });
  }

  async function post(msg: Record<string, unknown>, scope: string, sid: string | undefined, res: ServerResponse): Promise<void> {
    const method = msg.method;
    const id: Id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
    if (method === "server/discover") {
      json(res, 400, { jsonrpc: "2.0", error: { code: -32000, message: "Bad Request: Server not initialized" }, id: null });
      return;
    }
    if (method === "initialize") {
      forgetIdle();
      const newId = randomUUID();
      sessions.set(newId, { scope, inFlight: 0, lastActive: Date.now() });
      const result = { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: opts.name, version: opts.version } };
      openStream(res, newId);
      finish(res, { result, jsonrpc: "2.0", id });
      return;
    }
    if (sid === undefined && method === "tools/call" && id !== null && opts.oneShot?.(scope)) {
      // A caller that holds no session, such as the connector's bridge: one call, one JSON reply, nothing kept.
      const { name, args } = toolCall(msg);
      let result: McpToolResult;
      try {
        result = await opts.call(scope, name, args);
      } catch {
        result = FAILED;
      }
      // The connection may have been cut by close() or by the client while the call ran.
      if (!res.writableEnded && !res.destroyed) json(res, 200, { result, jsonrpc: "2.0", id });
      return;
    }
    if (sid === undefined) {
      json(res, 400, { jsonrpc: "2.0", error: { code: -32000, message: "Bad Request: Mcp-Session-Id header is required" }, id: null });
      return;
    }
    if (!("id" in msg)) {
      // A notification: none needs an answer, so each is accepted and ignored.
      res.writeHead(202).end();
      return;
    }
    if (method === "tools/list") {
      openStream(res, sid);
      finish(res, { result: { tools: opts.tools(scope) }, jsonrpc: "2.0", id });
      return;
    }
    if (method === "tools/call") {
      const { name, args } = toolCall(msg);
      // Headers go out at once, and the stream keeps alive while the call waits.
      openStream(res, sid, id);
      let result: McpToolResult;
      try {
        result = await opts.call(scope, name, args);
      } catch {
        result = FAILED;
      }
      finish(res, { result, jsonrpc: "2.0", id });
      return;
    }
    // Any other request, recorded only as a notification or not recorded at all, is a method not found.
    openStream(res, sid);
    finish(res, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  }

  // The tool's name and its arguments, as a tools/call gives them.
  function toolCall(msg: Record<string, unknown>): { name: string; args: Record<string, unknown> } {
    const params = (typeof msg.params === "object" && msg.params !== null ? msg.params : {}) as Record<string, unknown>;
    const name = typeof params.name === "string" ? params.name : "";
    const args = (typeof params.arguments === "object" && params.arguments !== null && !Array.isArray(params.arguments)
      ? params.arguments : {}) as Record<string, unknown>;
    return { name, args };
  }

  // Reads a body up to MAX_BODY. Past that, nothing more is kept, and the answer is 413 on a closing connection.
  function readBody(req: IncomingMessage, res: ServerResponse, then: (raw: string) => void): void {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      if (over) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        over = true;
        chunks.length = 0;
        res.on("finish", () => req.destroy());
        res.writeHead(413, { connection: "close" }).end();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!over) then(Buffer.concat(chunks).toString("utf8"));
    });
  }

  function refuse(req: IncomingMessage, res: ServerResponse, status: number): void {
    req.resume();
    res.writeHead(status).end();
  }

  function json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  }

  // Starts an event stream with its headers sent at once, and a keep-alive comment every 15 s until it ends.
  function openStream(res: ServerResponse, sid: string, call?: Id): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "mcp-session-id": sid });
    res.flushHeaders();
    streams.set(res, { call });
    const keepalive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(": keepalive\n\n");
    }, KEEPALIVE_MS);
    res.on("close", () => {
      clearInterval(keepalive);
      streams.delete(res);
    });
    res.on("finish", () => clearInterval(keepalive));
  }

  function finish(res: ServerResponse, message: unknown): void {
    if (res.writableEnded || res.destroyed) return;
    res.end(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
  }

  // Sessions are forgotten here rather than on a timer: one with nothing in flight for IDLE_MS is dropped.
  function forgetIdle(): void {
    const now = Date.now();
    for (const [id, s] of sessions) {
      if (s.inFlight === 0 && now - s.lastActive > IDLE_MS) sessions.delete(id);
    }
  }

  return {
    port,
    stopped: () => stopped,
    close() {
      closing ??= (async () => {
        stopped = true;
        sessions.clear();
        const done = new Promise<void>((resolve) => http.close(() => resolve()));
        // A waiting call is answered with an error before the connections go, since a client may not notice a
        // stream that is only cut once its headers are in. A GET stream just ends.
        await Promise.all([...streams].map(([res, { call }]) => new Promise<void>((resolve) => {
          res.once("close", () => resolve());
          res.once("finish", () => resolve());
          if (call === undefined) res.end();
          else finish(res, { jsonrpc: "2.0", id: call, error: { code: -32000, message: "The server closed." } });
          if (res.writableFinished || res.destroyed) resolve();
        })));
        http.closeAllConnections();
        await done;
      })();
      return closing;
    },
  };
}
