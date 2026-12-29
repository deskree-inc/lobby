# 0109. git and gh in a microapp's command run on Windows

- **Status:** Accepted
- **Date:** 2026-12-29
- **Decided by:** the product owner, 2026-12-29, in chat: asked for the microapps that run git or gh to work on Windows, with one change in Lobby, reviewed before it merges. How it is done is the writer's call, open to correction.
- **Amends:** [0024](0024-how-a-direct-command-is-approved.md) (which program a command starts, on Windows), [0034](0034-always-run-comes-back-in-a-new-empty-folder.md) (when Always is offered, on Windows), [0070](0070-lobby-runs-and-ships-on-windows-and-linux.md) (a microapp's command there)

## Context

A microapp gives a command as macOS and Linux have it: `/usr/bin/git`, by its full path so that Always can be offered, and `/usr/bin/env gh`, since `gh` has no one place. Lobby starts exactly what it is given. Windows has neither path, so in Change replay, Code city, Lost in the city, Pit crew, PR radar and Review roulette every command ended in "The command could not start.", after the person had said yes to it.

Always had never worked on Windows either. The check split `PATH` on `:`, so `C:\Windows` read as a folder named `C`, which is not a full path, and Always was offered for nothing. Behind that, the check that a program lies in no folder the microapp can write looked at `\C:\…`, which doesn't exist, and so would have found nothing.

## Decision

- **On Windows Lobby puts the installed program's own full path in the command, before it asks.** `/usr/bin/git`, `git` and `/usr/bin/env git` become the `git.exe` on the PATH, or the one Git for Windows installs; `gh` and `/usr/bin/env gh` become `gh.exe` in the same way. What the person is asked about, what is remembered and what runs is then one and the same: a `git.exe` moved or replaced since is asked about again. The arguments are not touched.
- **Only git and gh, by a list.** Any other command runs as it is given. Windows has a `find` and a `sort` of its own that do something else.
- **When the program isn't there, the person isn't asked.** The microapp gets `{ ok: false, reason }` with "Git is not installed on this computer, or Lobby could not find it.", or the same for GitHub's gh. The words are Lobby's own.
- **Always is checked on Windows as it is elsewhere,** by the same rule:
  - `PATH` is split on `;`. Quotes around a folder are taken off, and an empty one is nothing. A folder's identity is looked up from its drive.
  - An argument names a folder with either slash, once or doubled, in either case, and also as `%USERPROFILE%`, `$env:USERPROFILE`, `%APPDATA%` and `%LOCALAPPDATA%`. An argument with a short name in a full path (`C:\Users\SOMEON~1`) is never remembered, since any folder can have one.
  - The home folder's settings are its hidden folders, `AppData`, `Documents` itself and PowerShell's folders in it, where its profile is.
  - A program with a second name is still refused, except in `System32` and under `Program Files`. Windows links most of its own programs twice and Git's installer links git's, and only an administrator can write there, under any name.
- **A command there keeps a console that isn't shown.** It was started detached, with no console, so each console program it started, such as the git that `gh` runs, would open a window. It is still ended with everything it started (`taskkill /T`), and now also when Lobby ends.
- **The project list has one entry for each repository on Windows.** git writes `C:/Users/…` where a session's folder is `C:\Users\…`, so a repository's main folder was taken for a worktree and an app could not tell that a session ran in it. Every place is now written as Windows writes it, and compared without regard to case. `AppData` is left out, as `Library` is on a Mac.

## Alternatives considered

- **Have each app name the Windows program.** Six apps would each need to find git, and a page can't look at the disk. A bare `git` would work from the PATH, but Always is never offered for one.
- **Take any `/usr/bin/<name>` to mean `<name>.exe` on the PATH.** Turned down: `find` and `sort`, and whatever a folder on the PATH holds under a common name.
- **Run commands through Git Bash.** It has all of `/usr/bin`, but it is a shell between the person's yes and the program, and threat-model row 23 rests on there being none.
- **Ask, then look for the program.** The dialog would show `/usr/bin/git` and something else would run.

## Consequences

- The dialog's "Show command" writes the program's path with doubled backslashes (`"C:\\Program Files\\Git\\cmd\\git.exe"`), as it escapes any argument.
- Updating Git asks about a remembered command again, as on a Mac.
- A command that something other than the microapp's own words picks out of the PATH is only as good as that PATH. A folder the microapp can write on it means no Always, as before, but Run once still runs what is found.
- `/usr/bin/find` and `/usr/bin/perl` still don't start on Windows. Architecture map uses the first for a folder outside git, and Spend meter the second for everything.
- The project list still holds only folders inside the home folder, on every system. A repository on `D:\` or in `C:\dev` isn't on it, so Code city, Lost in the city and PR radar don't list it. Change replay, Pit crew and Review roulette read the folder a session ran in, wherever that is.

## What was run

On GitHub's Windows Server 2025 machine: the unit tests, among them commands with its real Git and its real gh, Always, the time limit and the hidden console; and the six apps opened in the real Lobby and driven through reading a made-up repository (`verify/` in lobby-microapps, a stand-in gh), once with Run once and once with Always. The same on Linux, but for the Windows tests. On macOS, the unit and end-to-end tests. **Not run:** a person's own Windows 11, the dialog itself on Windows, a gh that is signed in, and a Git installed for one person only.

## Revisit when

A third program is wanted on Windows by more than one app, or people keep their projects outside the home folder.
