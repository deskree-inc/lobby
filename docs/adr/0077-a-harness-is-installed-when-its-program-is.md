# 0077. A harness is installed when its program or app is there

- **Status:** Accepted, amended by [0082](0082-agents-are-found-on-windows-and-looked-for-again.md) (Windows shims and apps, no folder needed, looked for again) and [0086](0086-lobby-tasks-run-on-every-connected-agent.md) (Codex is also inside `ChatGPT.app`)
- **Date:** 2026-12-17
- **Decided by:** the product owner reported, on 2026-12-17, that Settings offered Connect for Codex on a Mac without Codex. The product owner then asked that it not happen with the other agents either. The rule below is the writer's call.
- **Amends:** 0075 (when Codex and Cursor count as installed), 0076 (when OpenCode counts as installed)

## Context

0075 and 0076 counted a harness as installed when the folder Lobby writes into existed: `~/.codex` for Codex, `~/.config/opencode` for OpenCode. Other tools leave those folders behind. On the product owner's Mac, `~/.codex` held only a `skills` folder from another tool, so Settings offered Connect for Codex. Connect then wrote `~/.codex/hooks.json`, and the row showed Connected, although no Codex program or app was there.

## Decision

- **Codex counts as installed when its folder exists and either the `codex` program is found** (on the PATH or through the login shell, as for Claude Code) **or `Codex.app` is in `/Applications` or `~/Applications`.**
- **OpenCode counts the same way,** with the `opencode` program or `OpenCode.app`.
- **Cursor counts the same way,** with its command-line `agent`, the editor's `cursor` command, `Cursor.app` or `Grok Build.app`.
- **Claude Code already worked this way:** it counts as installed only when the `claude` program is found.
- **As for Claude Code,** a program that was found is remembered, and one that wasn't is looked for again a minute later at the soonest.
- **The main process refuses Connect for a harness that isn't installed,** with nothing written, as well as the page.
- **The apps are looked for on macOS only,** and never when a test names a temp Claude Code file.

## Consequences

- A hook file Connect wrote earlier on a machine without the program still shows as Connected, so the person can press Disconnect to take it out.

## Revisit when

Codex or OpenCode ships under another program or app name.
