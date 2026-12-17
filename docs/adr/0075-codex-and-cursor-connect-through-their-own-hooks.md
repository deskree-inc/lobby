# 0075. Codex and Cursor connect through their own hooks

- **Status:** Accepted, amended by [0076](0076-opencode-connects-through-a-plugin-of-lobbys-own.md) (OpenCode joins, through a plugin) and [0077](0077-a-harness-is-installed-when-its-program-is.md) (when it counts as installed)
- **Date:** 2026-12-17
- **Decided by:** the product owner, 2026-12-17, in chat, asked that Lobby's Codex and Cursor connections work. How they work is the writer's call.
- **Amends:** 0042 (Codex's sessions reach Lobby now, through hooks; how Lobby starts a Codex task is still open), 0051 (Cursor's and Codex's sessions are listed beside Claude Code's, for the microapps the person lets read them)
- **Plan:** delivers the hook half of Tasks 15 and 18, as re-planned after 0051: their sessions are listed, and no "Needs you" is drawn.

## Context

Settings listed three agents. Only Claude Code's row was real. Codex's and Cursor's rows were sample data from the mockup: Codex showed a green "Connected" with a Disconnect button that did nothing, and Cursor's Connect button did nothing. The product owner took that for a broken connection.

Two things had changed outside Lobby since Experiment 6:

- **Codex has hooks, on by default.** They are read from `~/.codex/hooks.json` (or `$CODEX_HOME/hooks.json`) in Claude Code's shape: an event holds matcher groups, a group holds handlers. Every event carries `session_id`, `cwd` and `hook_event_name`, and the names are Claude Code's (`SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUse`, `Stop`, `SessionEnd`). A handler may be `async`. Codex runs a hook only after the person trusts it with `/hooks`, and asks again when the hook changes.
- **Cursor is now Grok Build** (renamed on 2026-11-30). Its Agents Window still reads `~/.cursor/hooks.json`: `"version": 1` and a flat list of handlers per camelCase event, with the payload Experiment 6 captured. Grok Build's terminal app keeps hooks of its own under `~/.grok/hooks/`, and its documentation says it also reads `.cursor/hooks.json` and `.claude/settings.json`.

## Decision

- **Codex and Cursor connect as Claude Code does:** Connect shows the plan, the person agrees, and the installer adds one entry per event to the harness's own user file, after a backup, beside the person's own hooks. Disconnect takes out only Lobby's entries. The entries run the same forwarder with the harness's id.
- **Codex** gets six events: `SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUse`, `Stop` and `SessionEnd`, each `async` with a 2 second timeout. Its events are mapped by Claude Code's table. Connect and the row say to trust the hook with `/hooks`, since Codex skips it until then. Connect is refused, with nothing written, when Codex's `config.toml` already declares `[hooks]`, because Codex wants one format per folder.
- **Cursor** gets five events: `sessionStart`, `postToolUse`, `postToolUseFailure`, `stop` and `sessionEnd`, each with a 2 second timeout. None of them decides anything. `beforeSubmitPrompt` is left out because its answer says whether the prompt goes ahead, and the forwarder answers nothing. A finished tool counts as work, so the session shows as running. A turn's end shows it as waiting for the person, because Cursor sends no later idle notice. The normalizer reads the terminal app's camelCase fields too (`hookEventName`, `sessionId`, `workspaceRoot`). The row is named "Grok Build (Cursor)".
- **A harness counts as installed when the folder its hook file goes in exists.** That is all connecting needs.
- **The normalizers keep only the session, the folder, the kind of event and a waiting tool's name.** Cursor's `user_email`, every prompt, tool input or output and transcript path are dropped.
- **Tests never reach the real files.** `LOBBY_CODEX_HOOKS` and `LOBBY_CURSOR_HOOKS` name temp files. When only `LOBBY_CLAUDE_SETTINGS` is set, as in every end-to-end test, both point to folders beside it that do not exist.

## Alternatives considered

- **Show Codex and Cursor as "not supported yet".** Honest, and less work, but the product owner asked for them to work.
- **Reach Cursor through the Agent Client Protocol, as Task 14 did.** Experiment 6 found that protocol sessions send no hook events, and since 0051 Lobby starts no task of the person's own, so the person's own Cursor sessions can only be seen through hooks.
- **Listen to `beforeSubmitPrompt` too.** It would show a Cursor session as running as soon as a prompt is sent. Not chosen until someone sees what an empty answer does to it.
- **A third harness for Grok Build's terminal app (`~/.grok/hooks/`).** Not built: its own docs say it reads `.cursor/hooks.json`, so the Cursor entries may reach it already. This is not yet tested.

## Consequences

- Microapps that read sessions see Codex's and Cursor's sessions beside Claude Code's.
- Not checked against the real programs: Codex has not run on the build machine (0042), so its payloads in the tests follow its documentation. Cursor's `stop` follows Grok Build's documentation; Experiment 6 saw it registered but not sent from the command line. Grok Build's terminal-app payload follows its documentation.
- The Privacy page lists each of the three backups that exists.

## Revisit when

A real Codex or Grok Build run sends a payload these normalizers drop, Codex or Cursor changes its hook file, or Grok Build's terminal app turns out not to read `.cursor/hooks.json`.
