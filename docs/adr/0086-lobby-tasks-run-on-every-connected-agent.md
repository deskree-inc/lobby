# 0086. Lobby's tasks run on every connected agent, and Settings says what one is missing

- **Status:** Accepted
- **Date:** 2026-12-22
- **Decided by:** the product owner, 2026-12-22: everything shown under Connected agents should work properly, running Lobby's tasks included, and Lobby should tell the person when something is missing. How it is built is the writer's call.
- **Amends:** [0083](0083-lobby-tasks-run-on-the-agent-chosen-in-settings.md) (only Claude Code, Grok Build and OpenCode could run a task), [0042](0042-codex-moves-past-v1.md) (Codex waits for a client of its own), [0077](0077-a-harness-is-installed-when-its-program-is.md) (where Codex's app is looked for) and [0085](0085-antigravity-connects-through-its-own-hooks.md) (Antigravity runs no task)

## Context

Under Settings > Agents a connected Antigravity was listed off in the Agent menu with "Can't run tasks yet", and Codex was not listed on a Mac that had it. Two separate causes:

- **Codex moved.** Since July 2026 the Codex desktop app is part of `ChatGPT.app`, which holds the program at `Contents/Resources/codex-cli/bin/codex`. Lobby looked only for `Codex.app` or `codex` on the PATH.
- **Neither had a way to run a task.** Codex has no Agent Client Protocol mode. Antigravity has one, `agy acp`, but only in its command-line program, which its desktop app does not include.

## Decision

- **Codex is found inside `ChatGPT.app`** too, for its row, its tasks and the switch for Lobby's tools. A `ChatGPT.app` without the program inside does not count.
- **Codex runs through its own `codex app-server`.** `connectors/codex-wire.ts` answers the protocol connector's calls with Codex's, so asks, stops, folders and Lobby's tools go through the same code as every other agent's. No package is added.
  - A task that may change files starts with `approvalPolicy: "untrusted"` and a sandbox that writes only the task's folder and the granted ones. Codex then asks before every command and edit.
  - A read-only task starts with a read-only sandbox and `approvalPolicy: "never"`. Codex runs commands in it without asking, but its sandbox stops them writing.
  - Codex retries for ever without a network. Lobby ends a turn that has only been retrying for a minute.
- **Antigravity runs through `agy acp`,** in its `default` mode for a task that may change files and `plan` for a read-only one. Both ask before a command, an edit, or a read outside the session's folders, and a read-only task's asks are all denied. Granted folders are named in `session/new`.
- **Lobby refuses Antigravity tasks while `toolPermission` is `always-proceed`** in its command-line settings, because then even `plan` runs commands with nobody asked. Lobby reads that one setting and changes nothing.
- **Settings says what is missing.** Opening Settings > Agents asks each connected agent what it offers, the way 0083 already asked the chosen one. An agent whose program, sign-in or setting is missing shows "Can't run Lobby's tasks yet", what to do, and "Check again" on its row, and is off in the Agent menu with a short reason. A web address in those words is a link that opens in the browser; the page sends the agent's id and the main process holds the address. A task that fails says the same, naming its own agent rather than Claude Code.

## Alternatives considered

- **The `codex-acp` adapter package.** A runtime package, which 0020 rules out, for a small part of the protocol.
- **Driving Antigravity's desktop app.** Its bundle holds no program that speaks a protocol.
- **Not listing an agent that can't run a task.** The person sees it as connected and is left to guess, which is the complaint this answers.

## Consequences

- A read-only Codex task can read any folder on the computer, granted or not. The Agent row says so.
- Antigravity reads and writes under `/tmp` without asking, and follows the person's own allow rules and MCP servers. A Codex task uses the person's own Codex settings and MCP servers.
- Opening Settings > Agents starts each connected agent's program once, in an empty folder, with nothing prompted.
- **Run for real,** on Linux against stand-in models, with codex-cli 0.179.0 and agy 1.6.2 (`codex-antigravity.live.test.ts`, opt-in): commands and edits are asked, a denied one changes nothing, a read-only task changes nothing, a granted folder is read, and being signed out is recognised.
- **Not verified:** either agent with a real account, on macOS or on Windows; the program inside `ChatGPT.app` running a task (only its place and version were checked); Antigravity's ask before it calls one of Lobby's tools; whether hooks the person trusted run when Settings asks Codex.

## Revisit when

Codex gains an Agent Client Protocol mode, Antigravity's desktop app includes `agy`, or either changes how it asks.
