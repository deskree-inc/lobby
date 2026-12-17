# 0076. OpenCode connects through a plugin of Lobby's own

- **Status:** Accepted, amended by [0077](0077-a-harness-is-installed-when-its-program-is.md) (when it counts as installed)
- **Date:** 2026-12-17
- **Decided by:** the product owner, 2026-12-17, in chat, asked to add OpenCode beside Codex and Cursor. How it connects is the writer's call.
- **Amends:** 0075 (the same Connect and Disconnect, through a plugin file in place of a hook file)

## Context

OpenCode has no hook file that runs a command. It loads every `.js` file in `~/.config/opencode/plugins/` (or `$XDG_CONFIG_HOME/opencode/plugins/`) as a plugin, inside its own process. Two plugin APIs are in use. OpenCode 1 (`opencode-ai`, 1.19.6 at the time of writing) calls a plugin's `server(input)` and hands its `event` hook every bus event, as `{ type, properties }`. OpenCode 2 (`@opencode/cli`, 2.6.3, which runs as a background service) calls `setup(ctx)`, and the plugin reads `ctx.event.subscribe({ types })`, whose events are `{ type, location, data }`. OpenCode 1 loads both `plugin/` and `plugins/`, so a plugin in both runs twice.

Both programs were run on the build machine in temp folders, each against a stand-in model on loopback that asked for one shell command, with permission for it set to ask. A probe plugin captured every event. Plain JavaScript with no import of OpenCode's packages worked in both.

| | OpenCode 2.6.3 | OpenCode 1.19.6 |
|---|---|---|
| A prompt | `session.inbox.enqueued`, `session.execution.started` | `session.created`, `session.status` (busy, repeated) |
| A permission | `permission.asked` (`data.action`, such as `shell`), `permission.replied` | `permission.asked` (`properties.permission`, such as `bash`), `permission.replied` |
| The turn's end | `session.execution.succeeded` | `session.status` (idle), `session.idle` |
| The folder | `location.directory`, missing on `session.execution.*` | `info.directory` on `session.created` only |

The raw events are in `apps/lobby/test/fixtures/opencode/`, with the folder rewritten.

## Decision

- **Connect writes one file of Lobby's own, `plugins/lobby.js`,** after the person agrees to the plan. Its first line marks it as Lobby's. Disconnect deletes it. A `lobby.js` without that line is the person's: Connect refuses and Disconnect leaves it. No file of the person's is changed, so there is no backup.
- **One plugin for both APIs.** It exports `setup()` for OpenCode 2 and `server()` for OpenCode 1, as OpenCode's V1 migration guide describes. It lives in `plugins/` only.
- **The plugin cuts each event down inside OpenCode** to the event's name, its session, its folder and a permission's action, and sends only that. No prompt, reply, tool input or output leaves OpenCode. It remembers each session's folder from earlier events. It sends a repeated busy status once. It reads Lobby's address from `ingest-opencode.conf` on each event, accepts only a `127.0.0.1` address, and posts with `node:http`, which uses no proxy, with a 1 second limit. Every failure is swallowed.
- **Lobby's normalizer maps both versions' names** to the same kinds as the other harnesses. A session waits on a permission and is finished at its turn's end. It keeps only its own fields, even if a plugin sends more.
- **OpenCode counts as installed when its settings folder exists.** The row is named "OpenCode". The Connect dialog says that no file of the person's changes and that OpenCode picks the plugin up at its next start.
- **Tests never reach the real folder.** `LOBBY_OPENCODE_CONFIG` names a temp one. When only `LOBBY_CLAUDE_SETTINGS` is set, it points to a folder beside it that does not exist.

## Alternatives considered

- **Reach OpenCode's local server, or `opencode acp`.** Each OpenCode 1 process runs a server of its own on a port it picks, so Lobby would have to find every one. A plugin sees each process's sessions from inside it.
- **Write the plugin in the V2 form only.** OpenCode 1 is still the release most people install.
- **Send the raw events and cut them down in Lobby.** Prompt text would then cross a process boundary for nothing.

## Consequences

- Microapps that read sessions see OpenCode's sessions, as `harness: "opencode"`. `HarnessId` and `lobby.d.ts` gain the value.
- An OpenCode already running picks the plugin up only when it starts again. OpenCode 2's background service has to restart too.
- Checked against the real 1.19.6 and 2.6.3 programs, with a stand-in model and on Linux only. OpenCode's desktop app and a real model were not run. The plugin's event names will need a look when OpenCode changes its plugin API again.

## Revisit when

OpenCode changes its plugin API or its event names, or offers hooks that run a command.
