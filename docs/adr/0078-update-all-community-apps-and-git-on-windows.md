# 0078. Update all Community apps at once, and find git on Windows

- **Status:** Accepted, amended by 0080, and by [0098](0098-community-opens-on-what-a-person-wants-to-do.md) (an update that needs a newer Lobby is left out)
- **Date:** 2026-12-18
- **Decided by:** the product owner asked, 2026-12-18, in chat, for a way to update all microapps, after the Community tab and Add from git failed on Windows 11. How both are done is the writer's call.
- **Amends:** 0074 (the Microapps page offers Update all), 0070 (where Lobby looks for git on Windows)

## Context

ADR 0074 tells the person when a Community app has a newer version, but each one is updated on its own page: Check for update, then Update. With several apps that is a lot of clicks.

On Windows 11 the Community tab said "Lobby couldn't reach the community apps. Check your connection and try again", and Add from git said the public microapps repository might be private. The same clone, run with every one of Lobby's git settings on a Windows runner with Git for Windows, works. Windows ships no git, and Lobby started `git` by name only: when it is not on the PATH, starting it fails, and that failure was reported in the words of a failed clone.

## Decision

- **The Microapps page in settings shows an Updates row when Community lists a newer version of any installed app, with Update all.** It does, for each such app in turn, what Check for update then Update on its page would: the app is staged from where it came from and, when the update adds no permission, approved with the switches as they are now. An update that adds a permission, or otherwise needs a review (ADR 0023), is discarded and named, and is approved only through its own page's review. One that fails stops none of the others. The row says which app it is on, then what it did. `src/renderer/settings/update-all.ts` holds the rule.
- **On Windows, git is `git.exe` on the PATH, else in the folders Git for Windows installs to** (`Program Files\Git\cmd`, for everyone, or `%LOCALAPPDATA%\Programs\Git\cmd`, for one person), looked for at each fetch, so a git installed while Lobby runs is found at the next Try again. On macOS and Linux it is `git` on the PATH, as before. `src/main/microapps/find-git.ts` holds the rule.
- **On Linux, the `.deb` depends on `git`,** so installing it installs git too; a fresh Ubuntu desktop has none. The `.tar.gz` installs nothing, and Lobby says Git is needed, below.
- **With no git, Lobby says so,** on every system. The Community tab says "Lobby needs Git to show the community apps. Install Git from git-scm.com, then try again.", and Add from git and Check for update say the same for a repository. These are fixed words, like every other git failure.

## Alternatives considered

- **Bundling git with Lobby on Windows.** It would always work, but it adds a large program Lobby would have to keep patched. Left for later, if asking people to install Git is too much.
- **Fetching Community over HTTPS without git.** GitHub serves an archive of a repository, but adding an app is the ordinary Add from git with its rules (ADR 0023, git.ts), and the list and the app should come the same way.
- **Update all approving updates that ask for more.** The review is the person's (ADR 0023): Update all does only what one click of Update on a page could.

## Consequences

- Update all clones the public microapps repository once for each app it updates.
- A Windows user without Git is told to install it, which is one more step before Community works.

## Revisit when

People with many Community apps find the review of each one that asks for more too slow, or Windows users without Git are common.
