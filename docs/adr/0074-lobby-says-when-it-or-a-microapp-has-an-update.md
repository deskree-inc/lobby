# 0074. Lobby says when it or a microapp has an update

- **Status:** Accepted, amended by 0078, and by [0098](0098-community-opens-on-what-a-person-wants-to-do.md) (an update that needs a newer Lobby isn't offered)
- **Date:** 2026-12-17
- **Decided by:** the product owner asked, 2026-12-17, in chat, for Lobby to say when an installed microapp has an update and to make a new Lobby version more visible. How it does so is the writer's call.
- **Number:** 0072 is taken by the side-panel record (#348) and 0073 by an open pull request (#355).
- **Amends:** 0071 (a packaged build that can't update itself now reads the list of releases), 0056 (the Community tab marks an installed app that has a newer version)

## Context

A microapp added from Community is copied into Lobby's folder at the commit it was fetched from. Its page in settings has Check for update, but nothing tells the person to press it, so an app stays old until they happen to look. Lobby's own updater (ADR 0071) only shows on the Updates page in settings, and only a signed build in Applications ever checks: the unsigned previews people run today never learn that a newer release is out.

## Decision

- **A button in Home's bar, beside the gear, says when something can be updated.** "Restart to update" when a downloaded Lobby is ready, "Lobby update" when a newer release is out that this copy can't install, else "App update" or "N app updates". Its tooltip names the versions. A click opens settings on Updates for Lobby, on the microapp's own page for one app, or on Microapps for several. It is hidden while Home is being edited. The board gets the words to show and can ask for one of those pages; it updates nothing itself.
- **A microapp has an update when it came from Community and Community lists a newer version.** "Came from Community" means it was added from git at Lobby's public microapps repository (case, a trailing slash and `.git` aside), not from an invitation, from the folder a catalog entry names, and the entry has its id. "Newer" compares dotted numbers (`src/shared/version.ts`); a version that isn't dotted numbers never counts as newer. `src/main/microapps/app-updates.ts` holds the rule.
- **The list is read when the Community tab reads it, and on its own three minutes after start and every six hours,** only while at least one installed microapp came from Community and the "Check for updates automatically" switch is on. With it off, only the Community tab reads the list. A read that fails keeps what the last good one found.
- **Nothing installs by itself.** The app's page says which version is on Community, and the person presses Check for update, which stages it and shows the ordinary review (ADR 0023) when it asks for more. The Community tab marks the app "Update <version>" in the list, and its page offers Update, which opens that settings page.
- **A packaged build that can't update itself reads GitHub's list of the repository's releases** (`api.github.com/repos/deskree-inc/lobby/releases`, no login, given up after 30 seconds) a minute after start and every four hours, under the same automatic-checks switch, whose words say so. Drafts are left out and pre-releases kept, since the previews are pre-releases. Only the version numbers are compared, so `v0.1.1-unsigned` is not newer than 0.1.1. A newer one shows "Lobby <version> is out" on the Updates page with Download, which opens the releases page. It downloads nothing. A build run from source still contacts nothing.

## Alternatives considered

- **A system notification.** Louder, but it repeats on every start unless Lobby keeps what it told, and a person in a meeting does not need it. Left for later, if the bar is missed.
- **Comparing commits instead of versions.** It would catch a change whose author forgot to bump the version, but every commit to the repository, a README fix included, would read as an update to every app. Versions are what the person reads on the app's page.
- **Updating Community apps by themselves.** An update can ask for new permissions, and the review is the person's (ADR 0023).

## Consequences

- What leaves the machine grows: a person with a Community app clones the public microapps repository every few hours, and an unsigned packaged build asks GitHub for the list of releases. Promise 7 of the threat model says so.
- An app author has to bump `version` in `lobby.json` for Lobby to call a change an update.

## Revisit when

People miss the bar button, the microapps repository gets too big to clone every few hours, or GitHub's unauthenticated rate limit is hit.
