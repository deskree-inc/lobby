# 0084. Codex, Grok Build, OpenCode and Antigravity can use Lobby's tools

- **Status:** Accepted, amended by [0085](0085-antigravity-connects-through-its-own-hooks.md) (Antigravity gets a row under "Connected agents") and [0106](0106-agents-on-windows-reach-lobbys-tools-through-a-program.md) (all five can on Windows too)
- **Date:** 2026-12-18
- **Decided by:** the product owner, 2026-12-18, in chat: asked for the installer Claude Code has under "Agents that can use Lobby's tools" for Codex, Grok Build and OpenCode, and for Antigravity too. How each agent takes Lobby's server is the writer's call, from runs of each agent's own program on that day.
- **Amends:** [0081](0081-the-lobby-connector-is-switched-on-from-settings.md) (only Claude Code got a row)
- **Builds on:** 0021 (seeing sessions and being operated are separate consents), 0076 (OpenCode's plugin file), 0077 and 0082 (when an agent is installed)

## Context

0081 gave only Claude Code a switch, because only Claude Code had a command that adds an MCP server for Lobby. Each of the other four takes the same stdio server, the bash bridge `lobby-bridge.sh` in Lobby's folder, in a way of its own:

- **Codex** (0.179) has `codex mcp add lobby -- <path>`, `codex mcp get lobby --json` and `codex mcp remove lobby`, which write `[mcp_servers.lobby]` in `config.toml` under `CODEX_HOME`. `add` overwrites a server of the same name without a word, so Lobby must look first. Removing a server that is not there exits 0.
- **Grok Build** has no command. The desktop app and the terminal agent both read `~/.cursor/mcp.json`, `{"mcpServers": {...}}`, with `type` and `command` for a stdio server. It reads the file when it starts. The file may hold `//` comments.
- **OpenCode** (1.19) keeps its servers in a JSONC file that may hold comments. A plugin file whose `config` hook adds a `local` server under `mcp` makes `opencode mcp list` show `lobby connected`.
- **Antigravity**: the agent app, the IDE and the `agy` program all read `~/.gemini/config/mcp_config.json`, `{"mcpServers": {...}}` with `command`. A fresh install leaves that file with no bytes at all, and `agy` is usually not installed. Its tools run in Ask mode by default. It has hooks, but no hook payload has been seen.

## Decision

- **All five agents get a row** under "Agents that can use Lobby's tools", in the order Claude Code, Codex, Grok Build, OpenCode, Antigravity. Each has its own switch, its own plan behind "Exact changes", and its own facts in the dialog. The switch is off and disabled while the agent is not installed (0077, 0082), and `connect` refuses such an agent with nothing written. A switch left on for an agent that was since removed can still be turned off.
- **Codex: its own `codex mcp` command**, like Claude Code's. Lobby runs `get --json` first, adds only when no `lobby` server is there, and does nothing when the one there runs only the bridge. A `lobby` server of anyone else's is refused, and `remove` takes out only Lobby's. When `LOBBY_CLAUDE_SETTINGS` names a temp file, `CODEX_HOME` is the temp Codex folder beside it.
- **Grok Build and Antigravity: Lobby edits their JSON file of MCP servers**, with the same care as a hook settings file (0075): a backup before its first change, a temp file and a rename, a symlink changed where it points, the mode kept, the folder made only on install. The file may hold `//` and `/* */` comments and trailing commas (JSONC), so Lobby puts in and takes out only the text of its own `lobby` member, first under `mcpServers` on a line of its own, and every other byte stays as it was: remove gives back a file that was there before install byte for byte, an empty one included. A file Lobby made because there was none is left as `{}`, as the hook installer leaves one. A small reader in `connector/jsonc.ts` finds where the members sit; it adds no package (0020). Before writing, Lobby reads its new text back and writes it only if it holds the file's value with just Lobby's entry added or taken out. A file that is not UTF-8, that starts with a byte order mark, that is not valid JSONC, or that names `mcpServers` or `lobby` twice, is never written, and the error says why. A file of only white space, or of no bytes, counts as `{}`; when remove would leave nothing but `{}` and the backup is such a file, the backup's bytes are written back. Lobby's entry is the `lobby` server whose command is the bridge; any other `lobby` is refused. Remove deletes only Lobby's key, and an `mcpServers` that removal empties, unless the backup shows it was there before. The shared helpers move from the hook installer to `harness-file.ts`, so both use one copy.
- **OpenCode: a second plugin file of Lobby's own, `plugins/lobby-tools.js`**, beside the hooks plugin `lobby.js`. Two files keep the two consents apart (0021). Its `config` hook adds `lobby` to `mcp` only when the person has no `lobby` server of their own. It is recognised as Lobby's by its first line, written 0600, and never overwrites a file of someone else's.
- **Antigravity appears only in the tools section.** It has no row under "Connected agents", no session status, no hook event and no place in the task-agent picker. The agent ids come from one list, `HARNESS_IDS` in `shared/harness-ids.ts`, and the sessions service drops a hook event for an id with no normalizer.
- **What the dialog says about approval is what each agent's documents promise.** Claude Code, Grok Build and Antigravity ask before an MCP tool call by default, so the dialog says the agent still asks. For Codex and OpenCode it says the agent asks as its own approval settings say.
- **Windows is unchanged:** the bridge is bash, so no agent gets an installer there.

## Alternatives considered

- **Editing OpenCode's JSONC file.** The reader written for Grok Build's file could add a member there too, but a plugin file of Lobby's own changes no file of the person's.
- **`agy mcp add` for Antigravity.** `agy` is usually not installed, while every Antigravity install reads the file.
- **Antigravity's hooks and session status now.** No payload has been captured, so no test could replay one. Its row under "Connected agents" waits for one.
- **One plugin file for OpenCode's hooks and tools.** One switch would then turn on both, which 0021 keeps apart.

## Consequences

- The person's Codex, Grok Build, OpenCode and Antigravity sessions can call the board's commands and every shared app's tools, through the same bridge and the same server as Claude Code's.
- Lobby now writes two more files of the person's, `~/.cursor/mcp.json` and `~/.gemini/config/mcp_config.json`, with a `.lobby-backup` beside each, and one more file of its own in OpenCode's plugins folder. The Privacy page lists the two backups.
- Grok Build gets the tools only after it restarts; the others in their next session.
- A Grok Build or Antigravity file that is not UTF-8, starts with a byte order mark or is not valid JSONC cannot get Lobby's entry until the person fixes it. The switch's error names the file and says why.
- An `mcpServers` that Lobby added stays, empty, after remove when the person has since put a comment in it, so the comment is kept.
- `config.json`'s `agentOn` drops an agent id this Lobby does not know instead of refusing the file, so a Lobby run after a later one switched on a newer agent still starts. It forgets that switch the next time it saves the file, and the newer agent's entry stays until the switch is turned off again in a Lobby that knows it.

## Revisit when

- Grok Build, OpenCode or Antigravity gets a command that adds an MCP server.
- An Antigravity hook payload is captured, so it can get a row under "Connected agents".
- Lobby ships on Windows for people who want these switches.
