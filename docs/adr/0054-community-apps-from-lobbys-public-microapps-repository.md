# 0054. Community apps: a list read from Lobby's public microapps repository

- **Status:** Accepted, amended by [0056](0056-community-a-tab-of-its-own.md) (a tab of its own, with a page per app), and by [0080](0080-community-without-git-and-older-git.md) (fetched as GitHub's archive, not cloned)
- **Date:** 2026-12-13
- **Decided by:** the product owner, 2026-12-13, in chat: a public repository of the microapps we build, owned by `deskree-inc` and named `lobby-microapps`, under Apache-2.0; and in Lobby, under Home's add menu and in Settings, a way in that shows those microapps as a list, a simple one for now. Reading the list by cloning the repository, the `catalog.json` file, and the name "Community apps" (already on Home's menu) are the writer's calls, open to correction.
- **Amends:** [0023](0023-how-a-microapp-is-imported-and-where-it-lives.md) (the ways to add a microapp)

## Context

Lobby adds a microapp from a folder, from a git address, or with the person's agent (0023). The microapps the team builds, Rocket first, now live in one public repository, `https://github.com/deskree-inc/lobby-microapps`, one folder each, each with its built `dist/` committed. Any of them can already be added with Add from git, the repository's address and the folder `rocket/dist`, but only by someone who knows both. Home's add menu has shown "Community apps, coming soon" since 2026-12-04.

The product owner wants a list in Lobby, and later a store-like page: a banner, a logo, a description, the version, the permissions it asks for, screenshots and the repository.

## Decision

- **"Community apps" lists the microapps in `deskree-inc/lobby-microapps`.** It opens from Home's add menu and from a fourth card beside From a folder, From git and With your agent in Settings → Microapps. It is a step of Settings' add dialog, as the others are, so the board page still installs nothing (0019).
- **The address is fixed in Lobby's code** (`COMMUNITY_REPO` in `main/microapps/catalog.ts`), never read from a page, a setting or a microapp.
- **The list is read by cloning the repository**, each time the step opens, with the same git rules as any import (0023, `git.ts`): https only, the host pinned, no redirects, no hooks, no personal git settings, a temporary home. **No login**, whatever the switch of 0050 says: the repository is public. The clone is removed once read.
- **`catalog.json` at the top names the folders, in order**: `{ "microapps": [{ "path": "rocket/dist" }] }`. Name, description, version and the number of permissions come from each folder's `lobby.json`, read with Lobby's own manifest check, so they are never stated twice. A folder that is not a plain path, is a link, has no `lobby.json` or fails the check is left off the list. At most 200 entries; each file at most 64 KiB. Fields added later for the store page go in `catalog.json` and are ignored until Lobby reads them.
- **Add is Add from git** of the repository and that folder: the same fetch, the same review, nothing granted before the person presses Add, and the installed microapp's source is that git address, so Update works as for any git import. A microapp already installed under the same id shows Update instead of Add.
- **The list's text is the repository's**, shown as text, like the review's.

## Alternatives considered

- **No list: the repository's README gives the address and folder for Add from git.** Works with no code. Not chosen: the product owner wants the microapps found inside Lobby.
- **Fetch `catalog.json` over HTTPS (raw.githubusercontent.com) instead of cloning.** One small request, no git. Not chosen for now: a second way out to the network, with its own redirect, size and host rules beside git's. Worth it once the repository is large enough that a shallow clone is slow.
- **Read every top-level folder instead of a catalog file.** Not chosen: the repository could not hold a folder that isn't listed, nor say the order, and the store page's fields would have nowhere to go.
- **Let the person add other catalogs.** Not chosen for now: one repository the team controls is all the product owner asked for.

## Consequences

- Opening Community apps makes one shallow clone of a public github.com repository, with no login. Adding one makes a second.
- Threat-model row 77.
- What is listed is whatever is on the repository's default branch: anyone who can push there decides what Lobby shows. The review still stands between the list and any grant.
- A microapp in the repository needs a Lobby new enough for its manifest; an older Lobby leaves it off the list.

## Revisit when

The store page is designed (banner, screenshots), the repository is large enough that cloning it to read a list is slow, or people want to add their own catalogs.
