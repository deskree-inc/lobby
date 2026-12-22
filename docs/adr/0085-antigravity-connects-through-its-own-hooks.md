# 0085. Antigravity connects through its own hooks

- **Status:** Accepted, amended by [0086](0086-lobby-tasks-run-on-every-connected-agent.md) (Antigravity runs Lobby's tasks)
- **Date:** 2026-12-22
- **Decided by:** the product owner, 2026-12-22, in chat, asked that Antigravity be under "Connected agents" and match the others. How it works is the writer's call.
- **Amends:** [0084](0084-every-connected-agent-can-use-lobbys-tools.md) (Antigravity appeared only in the tools section, until a hook payload was captured)
- **Builds on:** 0075 (Codex and Cursor connect through their hooks), 0077 and 0082 (when an agent is installed)

## Context

Antigravity's agent app, its editor and its `agy` program share one user hook file, `~/.gemini/config/hooks.json`. It maps a hook's name to its events. Its documentation lists six: `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation` (before each call of the model), `PostInvocation` and `Stop`. There is no event for a permission prompt and none for a session's end. Hooks run while the agent waits; there is no `async`.

On 2026-12-22 `agy` 1.6.2 was run on Linux in a home folder of its own, on a stand-in model served on the loopback address (`modelProvider: "gemini"` with `GOOGLE_GEMINI_BASE_URL`), so with no account. It sent `SessionStart`, `PreInvocation` before each model call, and `Stop`, also when the model call failed. A hook that printed nothing was taken without an error. The three payloads, scrubbed, are the fixtures in `test/fixtures/antigravity/hooks/`.

In August 2026 people reported on Google's forum that hooks ran in `agy` but not in the app (2.5.0) or the editor (2.1.1). The documentation today says all three run them, and names app versions (2.38, 2.39) that changed what hooks receive.

## Decision

- **Antigravity gets a row under "Connected agents"**, with Connect, the plan, Disconnect and the time of the last update, like the others.
- **Lobby adds one hook of its own, named `lobby`**, on `SessionStart`, `PreInvocation` and `Stop`, each running the same forwarder with a 2 second timeout. The file may hold comments, so Lobby puts in and takes out only that member's text, with the JSONC reader of 0084; the shared parts move to `harness-file.ts`. A `lobby` hook that does not run Lobby's forwarder is refused. One that was switched off or cut down in Antigravity counts as not connected, and Connect writes it again. Handlers the person put inside the `lobby` hook stay when Lobby's are taken out, and Connect refuses to write over them.
- **No tool event.** `PreToolUse`'s answer says whether a tool runs, and `PostToolUse` would carry each tool's output for nothing Lobby shows.
- **`PreInvocation` shows the session as running, and `Stop` as waiting for the person**, also when a command it started, such as a dev server, still runs. A subagent's conversation, whose `rootConversationId` is another's, is dropped.
- **The normalizer keeps only the conversation's id, its first workspace folder (or `cwd`) and the kind of event.** A conversation with no folder is not listed, as for the other agents.
- **`LOBBY_ANTIGRAVITY_HOOKS`** names a temp file in tests. Otherwise the hook file is beside the MCP file, which is a temp one whenever `LOBBY_CLAUDE_SETTINGS` is set.

## Alternatives considered

- **`PreToolUse` on `ask_question`, to show a session that asks the person something.** It is a deciding event, and it would still miss permission prompts.
- **Running Lobby's tasks on Antigravity now.** `agy acp` speaks the Agent Client Protocol, which 0083 uses for Grok Build and OpenCode, so it looks feasible. It needs `agy` installed and signed in, and its permission modes checked. Not asked for yet.

## Consequences

- A session that waits on a permission prompt shows as running until the turn ends.
- Antigravity sends nothing when a conversation is closed, so its row stays, waiting, until the person clears the list.
- Not run against the desktop app or the editor, nor on macOS or Windows. On a version whose app runs no hooks, the row says Connected and no update ever arrives.
- A last input so long that the payload passes the endpoint's 256 KB is refused, and that conversation's update is lost.
- `antigravity.live.test.ts` repeats the `agy` run when it is asked to.

## Revisit when

Antigravity gets an event for permission prompts or a session's end, or its app or editor turns out to send another payload.
