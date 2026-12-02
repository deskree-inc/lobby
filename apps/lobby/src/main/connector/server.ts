import { randomBytes, timingSafeEqual } from "node:crypto";
import { COMMAND_NAMES, type Commands } from "../commands";
import { startMcpServer, type McpTool, type McpToolResult } from "../mcp/server";
import type { Drafts } from "../microapps/drafts";
import type { MicroappRegistry } from "../microapps/registry";
import type { ToolRegistry } from "../microapps/tools";
import { callDraftTool, DRAFT_TOOL } from "./draft-tool";
import {
  callListedTool, callMicroappConnectorTool, markedTool, microappConnectorTools, noSuchTool, splitToolName,
} from "./microapp-tools";
import { callConnectorTool, connectorTools } from "./tools";

// What one task Lobby starts may call: the board's commands or not, and each microapp's tools by name.
export interface ToolScopeSpec { board: boolean; microapps: { id: string; tools: string[] }[] }
export interface TaskToolScope { url: string; close(): void }
export interface ConnectorServer {
  url(): string; port: number; stopped(): boolean; close(): Promise<void>;
  scopeFor(spec: ToolScopeSpec): TaskToolScope;
}

const TOKEN = /^[0-9a-f]{64}$/;
const CONNECTOR = "connector";

type Microapps = { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean };

// The person's task: the board's commands and every tool of every installed microapp, whatever its outside-tools
// switch says, since that switch is for sessions Lobby does not start (decision 8).
export function personToolSpec(deps: { registry: MicroappRegistry; tools: ToolRegistry }): ToolScopeSpec {
  return { board: true, microapps: deps.registry.list().map((m) => ({ id: m.id, tools: deps.tools.listed(m.id).map((t) => t.name) })) };
}

// The Lobby connector: Lobby's own MCP server offering the board's commands and the draft tool, then the tools of
// each microapp whose outside-tools switch is on, on a fixed loopback port and at one secret path. Each task Lobby
// starts may get a scope of its own, at another secret path, until the scope is closed, and no scope has the draft tool. The Origin and Host checks and the listen errors
// are that server's.
export function startConnectorServer(opts: { commands: Commands; port: number; token: string; onStopped?(): void;
  microapps?: Microapps; drafts?: Pick<Drafts, "newFolder"> }): Promise<ConnectorServer> {
  if (!TOKEN.test(opts.token)) return Promise.reject(new Error("The connector's token must be 64 hex characters."));
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
    return Promise.reject(new Error("The connector's port must be a whole number from 1 to 65535."));
  }
  return listen(opts);
}

async function listen(opts: { commands: Commands; port: number; token: string; onStopped?(): void;
  microapps?: Microapps; drafts?: Pick<Drafts, "newFolder"> }): Promise<ConnectorServer> {
  const { microapps } = opts;
  const token = Buffer.from(opts.token, "utf8");
  const scopes = new Map<string, { token: Buffer; spec: ToolScopeSpec }>(); // open scopes, by scope name
  let made = 0;

  // /mcp/<token> is the connector's own scope, and each open scope's token is its scope. The given token is compared
  // in constant time against every one, so the answer's timing says nothing about any of them.
  function authorize(path: string): string | undefined {
    const m = /^\/mcp\/([0-9a-f]{64})$/.exec(path);
    if (!m) return undefined;
    const given = Buffer.from(m[1], "utf8");
    let found = timingSafeEqual(given, token) ? CONNECTOR : undefined;
    for (const [name, scope] of scopes) {
      if (timingSafeEqual(given, scope.token)) found = name;
    }
    return found;
  }

  // A scope's list, read at the moment of the list: the commands when it has the board, never the draft tool, then
  // each named tool the registry still lists, marked as the connector marks them.
  function scopeTools(spec: ToolScopeSpec): McpTool[] {
    const listed = microapps
      ? spec.microapps.flatMap(({ id, tools }) => microapps.tools.listed(id).filter((t) => tools.includes(t.name)).map((t) => markedTool(id, t)))
      : [];
    const commands = connectorTools().filter((t) => (COMMAND_NAMES as readonly string[]).includes(t.name));
    return [...(spec.board ? commands : []), ...listed];
  }

  // A call is checked against its scope at the moment of the call: anything outside it is refused with Lobby's own
  // sentence before the commands or the tool registry are asked anything.
  function scopeCall(spec: ToolScopeSpec, name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    if ((COMMAND_NAMES as readonly string[]).includes(name)) {
      return spec.board ? callConnectorTool(opts.commands, name, args) : Promise.resolve(noSuchTool());
    }
    const named = splitToolName(name);
    if (microapps === undefined || named === undefined
      || !spec.microapps.some((m) => m.id === named.id && m.tools.includes(named.tool))) {
      return Promise.resolve(noSuchTool());
    }
    return callListedTool(microapps.tools, named.id, named.tool, args);
  }

  const server = await startMcpServer({
    name: "lobby", version: "0.0.0", port: opts.port, authorize,
    tools: (scope) => {
      if (scope === CONNECTOR) return [...connectorTools(), ...(microapps ? microappConnectorTools(microapps) : [])];
      const open = scopes.get(scope);
      return open ? scopeTools(open.spec) : [];
    },
    // Neither a command's name nor the draft tool's holds the __ of a microapp's tool, so they never meet.
    call: (scope, name, args) => {
      if (scope === CONNECTOR) {
        if (name === DRAFT_TOOL) return callDraftTool(opts.drafts);
        return (COMMAND_NAMES as readonly string[]).includes(name) || microapps === undefined
          ? callConnectorTool(opts.commands, name, args)
          : callMicroappConnectorTool(microapps, name, args);
      }
      // A scope closed since its request was authorized answers nothing.
      const open = scopes.get(scope);
      return open ? scopeCall(open.spec, name, args) : Promise.resolve(noSuchTool());
    },
    // The bridge holds no session, so its tools/call is answered on the one-shot path. A task's scope has none.
    oneShot: (scope) => scope === CONNECTOR,
    onStopped: () => {
      scopes.clear();
      opts.onStopped?.();
    },
  });

  return {
    url: () => `http://127.0.0.1:${server.port}/mcp/${opts.token}`,
    port: server.port,
    stopped: () => server.stopped(),
    close: () => server.close(),
    scopeFor(spec) {
      const name = `task-${++made}`;
      const hex = randomBytes(32).toString("hex");
      // A copy, so a later change to the caller's spec changes nothing here.
      scopes.set(name, { token: Buffer.from(hex, "utf8"), spec: { board: spec.board, microapps: spec.microapps.map((m) => ({ id: m.id, tools: [...m.tools] })) } });
      return {
        url: `http://127.0.0.1:${server.port}/mcp/${hex}`,
        close: () => {
          scopes.delete(name);
        },
      };
    },
  };
}
