# 0040. The project list reads every agent's past sessions, connected or not

- **Status:** Accepted, amended by [0058](0058-a-read-only-task-may-read-a-project-the-person-clicks.md) (each folder keeps which agents ran there, and a microapp with `agent-projects` reads the list too)
- **Date:** 2026-12-08
- **Decided by:** the product owner, 2026-12-08, in chat, looking at Local servers on a profile with no harness connected: "its not reading all the project and servers from claude codes and other agents projects and their session. that was the whole idea." Reading Codex's session files too, reading at most once a minute, and only when a microapp with `sessions` or `servers` asks for the list, are the writer's calls.
- **Amends:** 0036 (which projects: the folders past sessions ran in were read only while a harness was connected, and only Claude Code's)

## Context

ADR 0036 built Lobby's one project list from the folders sessions ran in, and read the past sessions' folders only once Claude Code's hooks were connected. A person who has not connected a harness, or who works in Codex, saw Local servers group everything by folder alone: no project's `launch.json` was read, so every server read "not in launch.json" under a raw command name, and Footprint's worktree counts came back empty. The product owner's sample, built on the IDE's servers script, listed every project the person had a session in from the start.

## Decision

- The list holds, beside the folders the hooks report, the working folder each past session of Claude Code and Codex ran in, whether or not either is connected. Claude Code's are read from `~/.claude/projects` and, when `CLAUDE_CONFIG_DIR` names another folder, from that one too; Codex's from `~/.codex/sessions`, or `CODEX_HOME`.
- From each file Lobby reads only its first 64 KB and keeps only its first `"cwd"` value, as 0036 decided. Nothing else from those files is read or kept.
- They are read when a microapp the person allowed `sessions` or `servers` asks for the list, and again at most once a minute; each file once per run. Lobby reads none of them at launch.
- A place's `launch.json` names what runs there even when the place is not on the list (its stopped entries stay off the board, since Lobby starts only what a listed project holds). An entry matches a running tree by any of the tree's commands or the ones that started it, by its program whatever its version, and on a second pass with another port in its arguments; another copy of an entry, still running, carries the entry's name.

## Consequences

- Local servers and Footprint show the person's projects on first use, before any harness is connected.
- Lobby reads the start of files in two agents' folders it did not before. The read is gated on a permission the person turned on, and keeps one field.
