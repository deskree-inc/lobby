# 0044. Lobby confirms a server entry it has not seen before starting it

- **Status:** Accepted, amended by [0046](0046-more-loader-variables-dropped-and-their-names-shown.md) (more variables dropped, and their names shown), and by [0047](0047-a-server-approval-holds-for-one-version.md) (an approval holds for one version; the switch is read again before the spawn)
- **Date:** 2026-12-09
- **Decided by:** the product owner, 2026-12-09, in chat, on issue #294: "B, confirm each start". The dialog's wording, which variables are dropped, and how the approval is keyed are the writer's calls, recorded in the issue.
- **Amends:** [0036](0036-lobby-starts-and-stops-dev-servers.md) (a server is started from its `launch.json` entry alone, with no dialog)

## Context

Under 0036 a microapp holding `servers` names a project folder and a `launch.json` entry, and Lobby starts that entry's program, arguments and environment after a real click in the microapp's frame. There is no Run dialog, because the entry is treated as the person's own.

An automated security review found that nothing checks who wrote the entry. A microapp that also holds a write grant on a project folder, or that starts an agent task able to write there, can write its own entry into `.claude/launch.json`. Lobby then starts it on the person's next click anywhere on the microapp's page. That runs any command, outside the `commands` permission and its Run dialog (0024, 0034, 0038, 0043). The entry's environment can also carry variables that change how an otherwise harmless program loads.

## Decision

- **Ask before a start Lobby hasn't seen.** An approval is keyed by the calling microapp, the project folder, the entry's name, and a SHA-256 digest of the program, arguments, environment and working folder as Lobby will start them. With no approval, Lobby shows its own dialog first: the Run dialog's sheet, with "Don't start" focused by default and the answers held back for 500 ms. It reads "<microapp> wants to start <entry> in <project>.", then "It runs with your account's access.", then a "Show command" disclosure (closed at first, as in 0043) holding the program and each argument.
- **Remember it until the entry changes.** "Start" stores the approval in a 0600 file in Lobby's own folder. Any change to the program, an argument, the environment or the folder changes the digest, so Lobby asks again. Turning the microapp's `servers` switch off, or removing the microapp, forgets its approvals.
- **Drop loader and runtime variables.** `DYLD_*`, `LD_*`, `NODE_OPTIONS`, `BASH_ENV`, `ENV`, `PYTHONSTARTUP`, `PYTHONPATH`, `PERL5OPT`, `PERL5LIB`, `RUBYOPT`, `RUBYLIB` and `GIT_SSH_COMMAND` are removed from the entry's environment before the digest is taken and before the start.
- **Unchanged:** a start still needs a real click, the project-list check stays, and stop and stop-all need no dialog.

## Alternatives considered

- **A. Refuse folders the microapp can write:** smaller and adds no dialog. But a microapp that edits a project could then never run that project's server, and it relies on Lobby knowing every way a microapp can write, agent tasks included. Not chosen.
- **C. A and B together:** not chosen. B alone closes the path, because the person sees the command before it first runs.

## Consequences

- The play button asks once per entry, and again whenever the entry changes. A `launch.json` the person edits by hand is asked about again too.
- Threat model row 74 describes the dialog and the dropped variables. The microapp guide's servers section mentions the dialog.
- Built by factory job 096, issue #294.

## Revisit when

- People find the question on a changed entry too frequent, for example on projects whose `launch.json` a tool rewrites often.
