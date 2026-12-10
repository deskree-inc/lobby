# 0036. Lobby starts and stops dev servers, behind a `servers` permission

- **Status:** Accepted, amended by [0040](0040-the-project-list-reads-every-agents-past-sessions.md) (past sessions are read connected or not, Codex's too), and by [0044](0044-lobby-confirms-a-server-entry-it-has-not-seen.md) (a start Lobby has not seen is confirmed first), and by [0049](0049-a-servers-microapp-sees-its-own-runs-in-full.md) (only a microapp's own runs are shown in full; the log stays in Lobby)
- **Date:** 2026-12-08
- **Decided by:** the product owner, 2026-12-08, in chat, answering the six questions of the shipped-microapps plan (`docs/superpowers/plans/2026-12-08-shipped-microapps.md`). The permission's words and the matching rules are the writer's calls.
- **Amends:** nothing. It adds a permission beside the direct commands of 0024 and leaves their protection as it is.

## Context

Local servers, a microapp that ships with Lobby, lists the dev servers running from the person's projects and starts and stops them. A direct command (0024, 0034) cannot start one: Lobby ends a command's whole process group when the command exits, and no command runs longer than 10 minutes, so a server started that way dies within seconds. That is the protection working as decided.

## Decision

- **A new permission, `servers`,** labelled "Start and stop local servers", with the words "It starts and stops the dev servers in your projects." Weight "strong". It lets a microapp do three things and nothing else:
  - list every process listening on a TCP port whose working folder is inside the home folder, not in `~/Library` and not an app;
  - start a server named in a project's `.claude/launch.json`, with that entry's own program, arguments and environment;
  - stop a listed process and every process under it.
  It never lets a microapp choose a program, pass an argument, or change a `launch.json`.
- **The processes are Lobby's to start.** Lobby starts the server detached, in a process group of its own, with its output in a log in Lobby's own folder, and records it in a file there. A server outlives Lobby: quitting Lobby leaves it running, and Lobby recognises it again on its next launch. The person stops it from Lobby or a terminal. Turning the switch off ends nothing that is running.
- **Which projects:** every project the person's connected agents worked in. Lobby keeps one list: each folder a session of a connected harness ran in, as the hooks report it, and, when a harness is connected, the folders its past sessions ran in (for Claude Code, the working folder each session file records, and nothing else from those files). Each folder counts as its git repository, with every worktree of it. The person picks nothing.
- **Start and stop happen on the click,** with no dialog. Lobby honours them only right after a real click or key press in that microapp's frame, as it does `openPage` and `showFolder`, so a microapp cannot start or stop anything on its own. Stop never reaches Lobby's own process or any process above it.
- **Off at first sight,** even for a shipped microapp, as `commands` is.
- **A taken port is asked in a dialog** naming what holds it and the next free port: run on that port this time, or stop what holds it (only when Lobby lists it) and start this one. `launch.json` is never changed.

## Alternatives considered

- **Commands that outlive their group.** A flag on a direct command, or a command that leaves its group itself. Turned down: it undoes 0024's protection for every microapp, and a microapp would choose what runs.
- **List and stop only, through direct commands.** No change to Lobby, but no way to start a server, and the Run dialog on every stop.
- **A projects folder the person picks.** Turned down by the product owner: the list should be every project the agents worked in, with nothing to set up.

## Consequences

- A `launch.json` in a cloned repository runs when the person presses play, as it would from a terminal. Lobby shows the entry's name, not its command.
- Lobby's folder gains `servers/started.json` (pid, folder, entry name, time, port), `servers/logs/` and `projects.json` (folders only).
- The threat model gains row 74.
- Footprint, which measures disk space, reads the same project list through the `sessions` permission.

## Revisit when

- A harness other than Claude Code keeps its servers somewhere other than `.claude/launch.json`.
- A person wants servers stopped when Lobby quits.
