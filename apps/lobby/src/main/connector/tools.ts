// The board's eight commands as the tools of the Lobby connector, then the draft tool. A tool only describes its
// command's input: the command itself checks everything, and its Result goes back to the agent as JSON text.
import { COMMAND_NAMES, type CommandName, type Commands, type MicroappInfo } from "../commands";
import type { McpTool, McpToolResult } from "../mcp/server";
import { draftTool } from "./draft-tool";
import { markUntrusted } from "./microapp-tools";

const ID = { type: "string" };
const SIZE = { type: "string", enum: ["small", "medium", "large"] };
const INDEX = { type: "integer", minimum: 0 };
const WHERE = { type: "string", enum: ["inside", "outside"] };

const none = () => ({ type: "object", properties: {}, additionalProperties: false });
const withId = (properties: Record<string, unknown>) => ({ type: "object", properties, required: ["id"], additionalProperties: false });

const TOOLS: Record<CommandName, { description: string; inputSchema: Record<string, unknown> }> = {
  list_microapps: { description: "Lists the installed microapps, whether each is on the board, and whether each is open.", inputSchema: none() },
  read_board: { description: "Reads the widgets on the board, in their order, with their sizes.", inputSchema: none() },
  add_widget: { description: "Puts a microapp's widget at the end of the board, at the size given or its first listed size.", inputSchema: withId({ id: ID, size: SIZE }) },
  remove_widget: { description: "Takes a microapp's widget off the board.", inputSchema: withId({ id: ID }) },
  move_widget: { description: "Moves a widget on the board to a new index, gives it a new size, or both, and needs at least one of index and size.", inputSchema: withId({ id: ID, index: INDEX, size: SIZE }) },
  open_microapp: { description: "Opens a microapp's page inside Lobby or in a window of its own outside it.", inputSchema: withId({ id: ID, where: WHERE }) },
  close_microapp: { description: "Closes a microapp's open page.", inputSchema: withId({ id: ID }) },
  bring_forward: { description: "Brings the Lobby window in front of the other windows.", inputSchema: none() },
};

const NO_TOOL: McpToolResult = { content: [{ type: "text", text: "There is no tool of that name." }], isError: true };

export function connectorTools(): McpTool[] {
  return [...COMMAND_NAMES.map((name) => ({ name, ...TOOLS[name] })), draftTool()];
}

export function callConnectorTool(commands: Commands, name: string, args: Record<string, unknown>): Promise<McpToolResult> {
  if (!(COMMAND_NAMES as readonly string[]).includes(name)) return Promise.resolve(NO_TOOL);
  return commands.run(name, args).then((result) => {
    // Every microapp's name and description are its author's words, and reach the agent marked (decision 29).
    if (name === "list_microapps" && result.ok) {
      const infos = result.value as MicroappInfo[];
      result = { ok: true, value: infos.map((m) => ({ ...m, name: markUntrusted(m.id, m.name), description: markUntrusted(m.id, m.description) })) };
    }
    const reply: McpToolResult = { content: [{ type: "text", text: JSON.stringify(result) }] };
    if (!result.ok) reply.isError = true;
    return reply;
  });
}
