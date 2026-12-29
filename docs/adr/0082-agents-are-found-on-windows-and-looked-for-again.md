# 0082. Agents are found on Windows, looked for again, and a removed one never shows Connected

- **Status:** Accepted, amended by [0108](0108-every-agent-is-told-its-folders-and-numbers-its-messages.md) (a task finds the programs npm installs)
- **Date:** 2026-12-18
- **Decided by:** the product owner reported, on 2026-12-18, that on Windows no agent could be connected, and that on macOS Settings still showed agents as connected after they were removed. The rules below are the writer's call.
- **Amends:** [0077](0077-a-harness-is-installed-when-its-program-is.md) (how a harness is found, and how often)

## Context

0077 counted a harness as installed when its folder existed and its program or app was found. On Windows the program had to be an `.exe` or `.com` on the PATH, and no app was looked for. npm installs Codex, OpenCode and Claude Code as `.cmd` and `.ps1` shims, and an app started from Start may not have the user's npm folder on its PATH, so on Windows every row's Connect was off. A found program was also remembered for as long as Lobby ran, and a row showed a green Connected whenever Lobby's hooks were in the harness's file, whether or not the harness was still there.

## Decision

- **Finding is not starting.** Detection lives in `connectors/detect.ts`, apart from `resolve-program.ts`, which still returns only what can be launched.
- **On Windows a program counts with any of `.exe`, `.com`, `.cmd`, `.bat` or `.ps1`,** on the PATH or in a folder installers use: `%APPDATA%\npm`, `%USERPROFILE%\.local\bin`, `.bun\bin`, `.opencode\bin`, `scoop\shims`, and `%LOCALAPPDATA%\Microsoft\WinGet\Links`.
- **On Windows the desktop apps under `%LOCALAPPDATA%` count:** Claude, Cursor or Grok Build, OpenCode. On macOS `~/.local/bin`, `~/.bun/bin` and `~/.opencode/bin` are looked in too, besides the PATH and the login shell.
- **The harness's folder is no longer needed.** A program or app is enough, and Connect makes the folder when it is missing, as when the harness was installed and never run.
- **Found or not, a harness is looked for again a minute later at the soonest,** so one that was removed shows within a minute. A harness found before is first checked at the path it was found at, a stat, so a slow or failing login shell never turns a connected harness into Not installed. On macOS and Linux the installers' own folders are looked in before the login shell is started.
- **A row whose harness is not installed but whose file still holds Lobby's hooks or plugin shows "Not installed",** never a green Connected, and keeps Disconnect so the person can take them out.

## Consequences

- A `.cmd` shim counts as installed though Lobby never runs one. Lobby only writes the harness's own file, so nothing needs to launch it.
- With only Claude's desktop app and no `claude` program, Claude Code counts as installed, so "Let Claude Code use Lobby's tools" can be switched on and then says it cannot find the program.
- The rule still cannot see a harness installed somewhere none of these folders or the PATH reach.

## Revisit when

A harness ships under another program name, app name or install folder on Windows.
