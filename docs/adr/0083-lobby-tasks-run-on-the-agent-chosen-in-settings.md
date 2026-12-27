# 0083. Lobby's tasks run on the agent chosen in Settings, with that agent's own models and efforts

- **Status:** Accepted, amended by [0086](0086-lobby-tasks-run-on-every-connected-agent.md) (Codex and Antigravity run tasks too) and [0104](0104-an-app-made-in-community-from-the-persons-words.md) (making an app in Community runs on it too, and OpenCode's read-only tasks go on after a refusal)
- **Date:** 2026-12-18
- **Decided by:** the product owner, 2026-12-18: the Agent menu under "Tasks started in Lobby" must offer the agents they connected, Grok Build (Cursor) and OpenCode included, and the model and effort must be the chosen agent's. How it is built is the writer's call.
- **Amends:** [0025](0025-agent-tasks-a-microapp-starts.md) (decision 11: a microapp's task runs on Claude Code only) and [0051](0051-no-session-glance-and-no-task-of-the-persons-own.md) (Lobby starts no Cursor task)

## Context

Settings > Agents had a "Tasks started in Lobby" group whose Agent menu was sample data from the mockup: it always listed Claude Code and Codex, and choosing Codex changed nothing. Effort was a sample too. Every task Lobby starts, which today means a microapp's agent task, opened on Claude Code. The protocol connector for Cursor (`connectors/acp.ts`) stayed in the code after 0051 but was given to no task service. OpenCode, connected since 0076, also has a protocol mode (`opencode acp`). Codex has none without an adapter package (0042).

## Decision

- **One saved agent for Lobby's tasks,** `taskAgent` in `config.json`, Claude Code when absent. Only Claude Code, Grok Build (Cursor) and OpenCode can be saved. A microapp's task reads it each time it starts. The draft task stays on Claude Code: nothing starts one (0057).
- **The Agent menu** lists Claude Code, then each of the other two once it is connected (installed, with Lobby's hooks or plugin in place), or when it is the saved one. Every other connected agent, Codex today, is listed off with "Can't run tasks yet".
- **Model and effort are the chosen agent's,** saved per agent in `taskChoices`. Claude Code's model stays `taskModel`; its effort is one of `low`, `medium`, `high`, `xhigh`, `max`, passed as `--effort`, or nothing for its own default. Another agent's menus come from the agent itself: Lobby starts it in its protocol mode in an empty folder of its own (`agent-probe` in Lobby's data folder), reads the `model` and `thought_level` options of `session/new` (or the older `models` list), and ends it. Nothing is prompted. The answer is kept five minutes. The model menu starts with "Default (the agent's own)"; the effort menu shows only when the agent offers efforts for that model, as OpenCode does for a model with variants.
- **A task selects them on its new protocol session** with `session/set_config_option` (model, then effort), or `session/set_model` for the older list. A model or effort the agent no longer offers fails the task with "The agent no longer offers the model or effort chosen in Settings", so no task runs on a model the person did not pick.
- **OpenCode runs with Lobby's rules.** OpenCode runs commands and edits without asking by default, and denies nothing a task could reach. Each OpenCode task gets `OPENCODE_CONFIG_CONTENT` that sets `edit`, `bash`, `webfetch`, `websearch` and `external_directory` to `ask`, at the top level and for its `build` and `plan` agents, whose own rules would win otherwise. A folder the person granted the microapp is `allow` for `external_directory`. Read-only tasks run in `plan` mode and acting ones in `build`, and the connector denies every ask of a read-only task, as for Cursor.
- **The Agent row says what a task on the chosen agent inherits.** Grok Build: the person's own Cursor rules, MCP servers and command allowlist, and reads of any folder. OpenCode: the person's own providers, plugins and MCP servers, and that Lobby makes it ask before every command, edit and folder outside the task's.

## Consequences

- With Grok Build chosen, a microapp's task is no longer confined to its folders (experiment 9) and a call to Lobby's tools may run with nobody asked (threat model rows 11 and 59). The product owner chose to allow it; the Agent row says so in plain words, and Claude Code stays the default.
- OpenCode was run for real (1.19.6, `opencode acp`, against a stand-in model on the loopback address): an acting task's command was asked through Lobby, denied commands did not run, a read-only task's command was refused without asking, a granted folder was read with no ask while another folder's read was refused, and Settings listed its models and default. The opt-in test is `opencode.live.test.ts` (`LOBBY_LIVE_OPENCODE=1`).
- Grok Build was not run: no signed-in Cursor agent was at hand. Its side is tested against the fake agent replaying Cursor's recorded `session/new`, which carries `configOptions` with a `model` select.
- On Windows, a protocol agent found as a `.cmd` shim cannot be started without a shell, which the connector does not use (0082 notes the shims). Not changed here.
- "New tasks start as" is still sample data: a microapp's request sets its task's mode.
