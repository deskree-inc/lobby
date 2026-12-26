# 0032. Lobby updates itself

- **Status:** Proposed, amended by 0041 (an unsigned preview ships first, packaged with `@electron/packager` `20.3.1`), by [0069](0069-the-first-signed-release-is-built-by-hand.md) (the first signed release is built by hand), by [0101](0101-a-workflow-makes-the-signed-release.md) (the release workflow, which a person starts) and by [0071](0071-lobby-updates-itself-from-its-own-releases.md) (the updater is built ahead of the experiment, and only a Developer ID build in Applications checks). It becomes Accepted when the experiment in the planning item for releases shows a signed build of Lobby updating itself, and the product owner has answered the open questions below.
- **Date:** 2026-12-07
- **Decided by:** the product owner, 2026-12-07, in chat: Lobby updates itself in v1, and releases and the update feed live on the Lobby repository's GitHub Releases. The mechanism below is the writer's call.
- **Amends:** 0010 (what leaves the machine), 0020 (packaging tools are added, as development dependencies only)
- **Design section:** none. Threat-model open item 6 and architecture section 9 listed signing, notarising and updating as "not in any plan".

## Context

The settings page has an Updates section (0031). Nothing in the repository packages, signs or publishes Lobby. There is no packaging tool and no release workflow, and the window's native add-on (0028) is a second binary that has to be signed with the app.

What the Electron documentation says, read on 2026-12-07:

- On macOS, Electron's own `autoUpdater` works only for a signed app. That is a rule of Squirrel.Mac, which it is built on ([auto-updater](https://www.electronjs.org/docs/latest/api/auto-updater)).
- The feed answers with JSON whose `url` points at a ZIP of the app, or with 204 when there is nothing new ([updates](https://www.electronjs.org/docs/latest/tutorial/updates)).
- update.electronjs.org is a free service for apps on a public GitHub repository whose releases are on GitHub Releases and are signed. A macOS asset is a ZIP whose name holds `-darwin` (or `-mac`) and `-arm64`, `-x64` or `-universal`. The feed address is `https://update.electronjs.org/OWNER/REPO/darwin-ARCH/VERSION` ([its README](https://github.com/electron/update.electronjs.org)).
- An app can call `autoUpdater.setFeedURL` with that address itself. The `update-electron-app` helper is a runtime package, so 0020 rules it out.
- Signing needs the Apple Developer Program, which has a yearly fee. Electron's packaging tools sign and notarise with `@electron/osx-sign` and `@electron/notarize` ([code signing](https://www.electronjs.org/docs/latest/tutorial/code-signing)).

## Decision

- **Lobby uses Electron's own `autoUpdater`** and sets the feed address itself. No runtime package is added.
- **Releases go on the Lobby repository's GitHub Releases, and the feed is update.electronjs.org.** Each release holds a signed and notarised ZIP for `darwin-arm64`, named as that service expects.
- **A packaging tool is added as a development dependency only.** Which tool (Electron Forge, or Electron Packager with `@electron/osx-sign` and `@electron/notarize`) is settled by the experiment, with the native add-on and the bundled `microapps/` and `design/` folders signed and loaded from the package.
- **What leaves the machine grows by one thing.** An update check sends Lobby's version, the platform and the machine's address to update.electronjs.org, and a download comes from GitHub. Nothing else is sent. The threat model's promise 7 is changed to say so when the first update task is built.
- **No test contacts an outside host.** The updater sits behind a seam. Tests use a fake updater and a feed served on loopback.

## Open questions for the product owner

- Are automatic checks on by default? The page shows the switch. On by default sends the check above without the person asking. *Answered 2026-12-09 by the product owner (issue #229): on by default.* A signed release checks for updates without being asked, the Updates section says so in plain words next to the switch, and one click turns it off; after that Lobby checks only when the person clicks Check now. The writer had recommended off by default.
- Where does signing run, and who holds the Developer ID certificate: the product owner's Mac, or a release workflow with the certificate as a repository secret? *Answered 2026-12-09 by the product owner (issue #230): a release workflow.* A GitHub Actions workflow builds, signs and notarises a release, and publishes it when a release tag is pushed. The Developer ID certificate, its password and the notarisation credentials are repository secrets. The writer had recommended the product owner's Mac first. The unsigned preview stays a by-hand script (0041).
- Which milestone holds the release tasks? The writer put them in a new milestone, "Releases and updates".

## Prerequisites

- An Apple Developer Program account (the product owner is getting one).
- The repository is public before the first update ships, because the feed service serves public repositories only.

## Alternatives considered

- **Show only the version in v1.** The writer's recommendation. Turned down by the product owner.
- **A feed of Lobby's own,** a static file on a bucket or on the relay's server. It works while the repository is private, but it is one more thing to run. Offered, and not chosen.
- **The `update-electron-app` helper.** Less code, but a runtime package (0020).

## Consequences

- Threat-model open item 6 gets a plan, but it stays open until the release tasks are built.
- Nothing is published until the repository is public, so updates are the last thing in v1 to work end to end.
- An unsigned development build never updates. The Updates section says so in that build.

## Revisit when

The experiment shows Squirrel.Mac cannot update a build that holds the native add-on, or the repository has to stay private past v1.
