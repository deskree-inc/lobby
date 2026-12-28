# 0081. The Lobby connector is switched on from Settings

- **Status:** Accepted, amended by [0084](0084-every-connected-agent-can-use-lobbys-tools.md) (Codex, Grok Build, OpenCode and Antigravity get a row too) and [0106](0106-agents-on-windows-reach-lobbys-tools-through-a-program.md) (Windows has a bridge of its own)
- **Date:** 2026-12-18
- **Decided by:** the product owner, 2026-12-18, in chat: reported that an agent session in Claude Code could not see Ask-me desk's tools, and asked for it to work. Where the switch sits, its words, and building Task 29 now are the writer's call.
- **Builds on:** 0021 (the board's actions are commands and the Lobby connector ships in stage 2)

## Context

Tasks 29b, 31, 49 and 74 built the Lobby connector: its server, the bash bridge Claude Code starts, the installer that adds the bridge with `claude mcp add-json`, and the tools of every microapp whose "Share tools with your agents" switch (`outside-tools`) is on. Task 29, which starts it in the running app and puts its switch in Settings, was never built. `index.ts` created no connector, and the Agents page showed a sample "Agents that can control Lobby" group whose Claude Code switch was drawn on but did nothing.

So no session outside Lobby ever got a microapp's tools. Ask-me desk, Crew radio and Handoff notes tell agents to call their tools, and those agents answered that they had no such tools.

## Decision

- **`index.ts` creates the connector** with Claude Code's installer, the board's commands, the draft tool, and the microapps' tools gated by each one's `outside-tools` switch. At start it listens only when a switch was left on, and runs no harness program. It closes at quit.
- **The bridge's list is rewritten whenever it can change:** an install, an update or a removal of a microapp, and any `outside-tools` switch. A session reads the list when it starts, so a running session gets a change when it starts again; a switch turned off is checked again at each call (Task 49).
- **The sample group is replaced by one real row, "Agents that can use Lobby's tools", for Claude Code.** Its switch shows the plan (the exact `claude mcp` command) before it connects, and says that a new session gets the tools. It is off until the person turns it on. Codex, Grok Build and OpenCode have no connector installer, so they get no row.
- **Settings' channels `agent:status`, `agent:plan`, `agent:connect` and `agent:disconnect`** are registered for the settings caller only, like the hooks' channels.
- **Tests never reach the person's MCP servers:** when `LOBBY_CLAUDE_SETTINGS` names a temp file, the installer runs `claude mcp` with `CLAUDE_CONFIG_DIR` set to a folder beside it. `connector.spec.ts` turns the switch on with the stand-in `claude`, lists and calls a shared fixture's tool through the real bridge, and turns it off.

## Alternatives considered

- **Turning the connector on with the hooks' Connect.** One click instead of two, but ADR 0021 keeps seeing sessions and being operated by an agent as separate things to agree to.
- **Keeping the sample row and adding a second, real one.** Two switches with the same name, one of which does nothing, is how this went unnoticed.

## Consequences

- An agent sees a microapp's tool as `mcp__lobby__<microapp>__<tool>` in Claude Code; the guides' short form `<microapp>__<tool>` still names it.
- Only Claude Code on the same computer gets the tools. A cloud session, or another harness, does not.
- The bridge is a bash script, so the switch works on macOS and Linux. On Windows Lobby gives the connector no installer, and turning the switch on says Lobby cannot connect this agent yet. Windows needs its own bridge.

## Revisit when

- Codex, Grok Build or OpenCode can take an MCP server Lobby adds with their own command.
- Lobby ships on Windows for people who want this switch.
