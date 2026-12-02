// Microapps' tools as tools of the Lobby connector, and the marking of their authors' text (decision 29). A microapp's
// tools are listed only while its outside-tools switch is on, and the switch is read again at every call, so a list an
// older session holds never reaches a microapp switched off since. Every word an author wrote reaches an agent marked:
// a description, and every description in its input schema, behind Lobby's words naming the microapp, a result or a
// refusal inside an untrusted-content block.
import type { McpTool, McpToolResult } from "../mcp/server";
import { exposedToolName } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import type { JsonSchemaValue } from "../microapps/schema";
import type { ToolRegistry } from "../microapps/tools";

// The same limit as a tool's description (decision 27), applied to a refusal's reason before it is marked.
const MAX_REASON = 500;
const CLOSING = /<\/untrusted-content/gi;

const refuse = (text: string): McpToolResult => ({ content: [{ type: "text", text }], isError: true });
const NO_TOOL = "There is no tool of that name.";
const SWITCHED_OFF = "That microapp's tools are not open to agents outside Lobby.";

// The text between the markers, with every closing marker in it, in any case, broken by a backslash. Nothing is
// deleted, so no new marker can form from what is left.
export function markUntrusted(id: string, text: string): string {
  const escaped = text.replace(CLOSING, (found) => `<\\${found.slice(1)}`);
  return `<untrusted-content source="microapp:${id}">${escaped}</untrusted-content>`;
}

const authored = (id: string, text: string) => `From the microapp "${id}", written by its author, not by Lobby: ${text}`;

// A new copy of the schema, the manifest's own left as it is, with the description of every node in it written behind
// Lobby's words as the tool's own is. Property names and enum values pass unchanged.
function markedSchema(id: string, node: JsonSchemaValue): JsonSchemaValue {
  const copy: Record<string, unknown> = { ...node };
  if (typeof node.description === "string") copy.description = authored(id, node.description);
  if (node.type === "object") {
    copy.properties = Object.fromEntries(Object.entries(node.properties).map(([key, value]) => [key, markedSchema(id, value)]));
    if (node.required !== undefined) copy.required = [...node.required];
  }
  if (node.type === "array") copy.items = markedSchema(id, node.items);
  if (node.type === "string" && node.enum !== undefined) copy.enum = [...node.enum];
  return copy as JsonSchemaValue;
}

export function microappConnectorTools(deps: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean }): McpTool[] {
  return deps.registry.list().filter((m) => deps.outside(m.id)).flatMap((m) => deps.tools.listed(m.id).map((tool) => ({
    name: exposedToolName(m.id, tool.name),
    description: authored(m.id, tool.description),
    inputSchema: markedSchema(m.id, tool.inputSchema),
  })));
}

// Ids hold no underscore, so the first __ ends the id. A name that is no switched-on microapp's listed tool is
// refused with Lobby's own sentence, which repeats nothing from it, before the registry is asked to call anything.
export async function callMicroappConnectorTool(deps: { tools: ToolRegistry; outside(id: string): boolean }, name: string,
  args: Record<string, unknown>): Promise<McpToolResult> {
  const at = name.indexOf("__");
  if (at < 0) return refuse(NO_TOOL);
  const id = name.slice(0, at);
  const tool = name.slice(at + 2);
  if (!deps.outside(id)) return refuse(SWITCHED_OFF);
  if (!deps.tools.listed(id).some((t) => t.name === tool)) return refuse(NO_TOOL);
  const result = await deps.tools.call({ kind: "agent" }, id, tool, args);
  // A refusal's reason may be built from the author's property names, so every reason is cut and marked.
  if (!result.ok) return refuse(markUntrusted(id, result.reason.slice(0, MAX_REASON)));
  return { content: [{ type: "text", text: markUntrusted(id, result.text) }] };
}
