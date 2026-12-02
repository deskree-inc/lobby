// The draft tool of the Lobby connector: the person's own agent asks Lobby for a new draft folder (decision 17). It
// makes the folder and returns its path and the guide, and nothing else: it installs nothing and changes no grant,
// and the folder is reviewed like a dropped folder once the person adds it in settings. Task scopes never get it.
import type { McpTool, McpToolResult } from "../mcp/server";
import type { Drafts } from "../microapps/drafts";

export const DRAFT_TOOL = "start_microapp_draft";

const DRAFT_DESCRIPTION = "Makes a new draft folder for a microapp and returns its path and the guide to writing one. It installs nothing.";
// Fixed words: no path, Node message or error code from a failed newFolder reaches the agent.
const NOT_MADE: McpToolResult = { content: [{ type: "text", text: "Lobby could not make a draft folder." }], isError: true };

export function draftTool(): McpTool {
  return { name: DRAFT_TOOL, description: DRAFT_DESCRIPTION, inputSchema: { type: "object", properties: {}, additionalProperties: false } };
}

// The guide is Lobby's own text, so it goes to the agent verbatim and unmarked. The call takes no arguments.
export async function callDraftTool(drafts: Pick<Drafts, "newFolder"> | undefined): Promise<McpToolResult> {
  if (drafts === undefined) return NOT_MADE;
  let made: { path: string; guide: string };
  try {
    made = await drafts.newFolder();
  } catch {
    return NOT_MADE;
  }
  const text = `Lobby made a new draft folder for a microapp at ${made.path}\n`
    + "When the folder is ready, the person adds it in Lobby's settings, where it is reviewed like a dropped folder.\n"
    + "Lobby's guide to making a microapp follows. It is also in the folder as guide.md.\n\n"
    + made.guide;
  return { content: [{ type: "text", text }] };
}
