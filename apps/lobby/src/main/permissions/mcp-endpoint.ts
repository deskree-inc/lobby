import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { summarizeToolInput, type PermissionAsk } from "../connectors/types";
import type { PermissionBroker } from "./broker";

export interface PermissionRoute {
  cwd: string;                                                  // real path of the session's working folder
  onAsk(ask: PermissionAsk, toolUseId: string): Promise<{ allow: boolean }>; // toolUseId is the request's tool_use_id
}
export interface PermissionEndpoint {
  urlFor(taskId: string, route?: PermissionRoute): string;
  stopped(): boolean;   // true once the server has closed or failed, for whatever reason
  close(): Promise<void>;
}

// The tool results claude accepts (Task 1's fixtures). A deny without a message is refused by the program.
const ALLOW = { content: [{ type: "text" as const, text: JSON.stringify({ behavior: "allow" }) }] };
const DENY = { content: [{ type: "text" as const, text: JSON.stringify({ behavior: "deny", message: "The person denied this." }) }] };

type Task = { taskId: string; token: Buffer; route?: PermissionRoute };

// The loopback MCP server that `claude --permission-prompt-tool` asks. Each task has its own unguessable path,
// and the tool input it receives is never stored, logged or put in an error.
export async function startPermissionEndpoint(broker: PermissionBroker): Promise<PermissionEndpoint> {
  const tasks = new Map<string, Task>(); // by task id
  const transports = new Map<string, { transport: StreamableHTTPServerTransport; task: Task }>(); // by MCP session id
  let stopped = false;
  let closing: Promise<void> | undefined;

  const http = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  http.on("close", () => {
    stopped = true;
  });
  http.on("error", () => {
    stopped = true;
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", () => {
      http.off("error", reject);
      resolve();
    });
  });
  const port = (http.address() as AddressInfo).port;

  // Compares against every issued token in constant time, so the answer's timing says nothing about a token.
  function taskFor(path: string): Task | undefined {
    const m = /^\/mcp\/([0-9a-f]{64})$/.exec(path);
    if (!m) return undefined;
    const given = Buffer.from(m[1], "utf8");
    let found: Task | undefined;
    for (const task of tasks.values()) {
      if (timingSafeEqual(given, task.token)) found = task;
    }
    return found;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.origin !== undefined || req.headers.host !== `127.0.0.1:${port}`) {
      res.writeHead(403).end();
      return;
    }
    const task = taskFor((req.url ?? "").split("?")[0]);
    if (!task) {
      res.writeHead(404).end();
      return;
    }
    // One transport per MCP session, and a session belongs to the task whose address opened it.
    const sid = req.headers["mcp-session-id"];
    let entry = typeof sid === "string" ? transports.get(sid) : undefined;
    if (sid !== undefined && entry?.task !== task) {
      res.writeHead(404).end();
      return;
    }
    if (!entry) {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          transports.set(id, { transport, task });
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) transports.delete(transport.sessionId);
      };
      await mcpServer(task).connect(transport);
      entry = { transport, task };
    }
    await entry.transport.handleRequest(req, res);
  }

  function mcpServer(task: Task): Server {
    const server = new Server({ name: "lobby_perm", version: "0.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{
        name: "approve",
        description: "Asks the person whether a tool may run.",
        inputSchema: {
          type: "object" as const,
          properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
          required: ["tool_name", "input", "tool_use_id"],
        },
      }],
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      if (request.params.name !== "approve") return DENY;
      const args = request.params.arguments ?? {};
      const toolName = typeof args.tool_name === "string" ? args.tool_name : "";
      const toolUseId = typeof args.tool_use_id === "string" ? args.tool_use_id : "";
      const ask: PermissionAsk = {
        id: randomUUID(), taskId: task.taskId, toolName, summary: summarizeToolInput(toolName, args.input, task.route?.cwd),
      };
      try {
        const { allow } = await (task.route ? task.route.onAsk(ask, toolUseId) : broker.ask(ask));
        return allow ? ALLOW : DENY;
      } catch {
        return DENY;
      }
    });
    return server;
  }

  return {
    urlFor(taskId, route) {
      let task = tasks.get(taskId);
      if (!task) {
        task = { taskId, token: Buffer.from(randomBytes(32).toString("hex"), "utf8") };
        tasks.set(taskId, task);
      }
      if (route) task.route = route;
      return `http://127.0.0.1:${port}/mcp/${task.token.toString("utf8")}`;
    },
    stopped: () => stopped,
    close() {
      closing ??= (async () => {
        stopped = true;
        const done = new Promise<void>((resolve) => http.close(() => resolve()));
        http.closeAllConnections();
        for (const { transport } of [...transports.values()]) await transport.close().catch(() => {});
        await done;
      })();
      return closing;
    },
  };
}
