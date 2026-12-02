import type { ToolDef } from "./microapps/manifest";
import type { ToolRegistry } from "./microapps/tools";

// The end-to-end tests' view of the tool registry, from the main process only: no channel, no preload and no page
// reaches it. It reads and never changes, and hands out copies. A packaged app never has it, whatever its
// environment holds.
export function testTools(isPackaged: boolean, env: NodeJS.ProcessEnv, tools: ToolRegistry):
  { listed(id: string): ToolDef[]; registered(id: string): string[] } | undefined {
  if (isPackaged || env.LOBBY_E2E_TOOLS !== "1") return undefined;
  return {
    listed: (id) => structuredClone(tools.listed(id)),
    registered: (id) => [...tools.registered(id)],
  };
}
