import { timingSafeEqual } from "node:crypto";
import { COMMAND_NAMES, type Commands } from "../commands";
import { startMcpServer } from "../mcp/server";
import type { MicroappRegistry } from "../microapps/registry";
import type { ToolRegistry } from "../microapps/tools";
import { callMicroappConnectorTool, microappConnectorTools } from "./microapp-tools";
import { callConnectorTool, connectorTools } from "./tools";

export interface ConnectorServer { url(): string; port: number; stopped(): boolean; close(): Promise<void> }

const TOKEN = /^[0-9a-f]{64}$/;

// The Lobby connector: Lobby's own MCP server offering the board's commands, then the tools of each microapp whose
// outside-tools switch is on, on a fixed loopback port and at one secret path. The Origin and Host checks and the
// listen errors are that server's.
export function startConnectorServer(opts: { commands: Commands; port: number; token: string; onStopped?(): void;
  microapps?: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean } }): Promise<ConnectorServer> {
  if (!TOKEN.test(opts.token)) return Promise.reject(new Error("The connector's token must be 64 hex characters."));
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
    return Promise.reject(new Error("The connector's port must be a whole number from 1 to 65535."));
  }
  return listen(opts);
}

async function listen(opts: { commands: Commands; port: number; token: string; onStopped?(): void;
  microapps?: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean } }): Promise<ConnectorServer> {
  const { microapps } = opts;
  const token = Buffer.from(opts.token, "utf8");

  // Only /mcp/<token> has a scope, compared in constant time.
  function authorize(path: string): string | undefined {
    const m = /^\/mcp\/([0-9a-f]{64})$/.exec(path);
    if (!m) return undefined;
    return timingSafeEqual(Buffer.from(m[1], "utf8"), token) ? "connector" : undefined;
  }

  const server = await startMcpServer({
    name: "lobby", version: "0.0.0", port: opts.port, authorize,
    tools: () => [...connectorTools(), ...(microapps ? microappConnectorTools(microapps) : [])],
    // A command's name never holds the __ of a microapp's tool, so the two never meet.
    call: (_scope, name, args) => ((COMMAND_NAMES as readonly string[]).includes(name) || microapps === undefined
      ? callConnectorTool(opts.commands, name, args)
      : callMicroappConnectorTool(microapps, name, args)),
    // The bridge holds no session, so its tools/call is answered on the one-shot path.
    oneShot: () => true,
    onStopped: () => opts.onStopped?.(),
  });

  return {
    url: () => `http://127.0.0.1:${server.port}/mcp/${opts.token}`,
    port: server.port,
    stopped: () => server.stopped(),
    close: () => server.close(),
  };
}
