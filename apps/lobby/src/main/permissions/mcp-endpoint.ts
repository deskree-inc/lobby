import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { summarizeToolInput, type PermissionAsk } from "../connectors/types";
import { startMcpServer, type McpTool } from "../mcp/server";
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

const APPROVE: McpTool = {
  name: "approve",
  description: "Asks the person whether a tool may run.",
  inputSchema: {
    type: "object",
    properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
    required: ["tool_name", "input", "tool_use_id"],
  },
};

type Task = { taskId: string; token: Buffer; route?: PermissionRoute };

// The loopback MCP server that `claude --permission-prompt-tool` asks. Each task has its own unguessable path,
// and the tool input it receives is never stored, logged or put in an error.
export async function startPermissionEndpoint(broker: PermissionBroker): Promise<PermissionEndpoint> {
  const tasks = new Map<string, Task>(); // by task id
  let closing: Promise<void> | undefined;

  // Compares against every issued token in constant time, so the answer's timing says nothing about a token.
  // The scope is the task id, so a session opened on one task's address is refused on another's.
  function authorize(path: string): string | undefined {
    const m = /^\/mcp\/([0-9a-f]{64})$/.exec(path);
    if (!m) return undefined;
    const given = Buffer.from(m[1], "utf8");
    let found: Task | undefined;
    for (const task of tasks.values()) {
      if (timingSafeEqual(given, task.token)) found = task;
    }
    return found?.taskId;
  }

  // Any error on the way to an answer is a deny, so this never rejects.
  async function call(scope: string, name: string, args: Record<string, unknown>) {
    try {
      const task = tasks.get(scope);
      if (name !== "approve" || !task) return DENY;
      const toolName = typeof args.tool_name === "string" ? args.tool_name : "";
      const toolUseId = typeof args.tool_use_id === "string" ? args.tool_use_id : "";
      const ask: PermissionAsk = {
        id: randomUUID(), taskId: task.taskId, toolName, summary: summarizeToolInput(toolName, args.input, task.route?.cwd),
      };
      const { allow } = await (task.route ? task.route.onAsk(ask, toolUseId) : broker.ask(ask));
      return allow ? ALLOW : DENY;
    } catch {
      return DENY;
    }
  }

  const server = await startMcpServer({ name: "lobby_perm", version: "0.0.0", authorize, tools: () => [APPROVE], call });

  return {
    urlFor(taskId, route) {
      let task = tasks.get(taskId);
      if (!task) {
        task = { taskId, token: Buffer.from(randomBytes(32).toString("hex"), "utf8") };
        tasks.set(taskId, task);
      }
      if (route) task.route = route;
      return `http://127.0.0.1:${server.port}/mcp/${task.token.toString("utf8")}`;
    },
    stopped: () => server.stopped(),
    close() {
      closing ??= server.close();
      return closing;
    },
  };
}
