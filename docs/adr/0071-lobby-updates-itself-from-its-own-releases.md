# 0071. Lobby updates itself from its own releases

- **Status:** Accepted, amended by [0074](0074-lobby-says-when-it-or-a-microapp-has-an-update.md) (a packaged build that can't update itself reads the list of releases) and [0079](0079-lobby-updates-itself-on-windows-through-its-installer.md) (a Windows Lobby put in place by its installer updates itself too)
- **Date:** 2026-12-17
- **Decided by:** the product owner, 2026-12-17, in chat: start building the updater now, and keep the feed on the Lobby repository's own GitHub Releases, which means making the repository public (chosen over a separate public repository holding only installers, and over a feed of Lobby's own). The rest is the writer's call.
- **Amends:** 0032 (the mechanism is built ahead of its experiment and plan file; which builds check), 0041 (the unsigned preview now holds the updater's code, though it never checks)
- **Number:** 0069 and 0070 are taken by open pull requests (Developer ID signing; Windows and Linux).

## Context

ADR 0032 chose Electron's own `autoUpdater`, the repository's GitHub Releases and update.electronjs.org. Until now the Updates page in settings drew sample data, Check now did nothing, and a test forbade any file to name an updater. The product owner asked to start the updater before the first signed release ships. The feed service serves public repositories only, and Squirrel.Mac only installs an update whose signature matches the running app's Developer ID.

## Decision

- **One module, `src/main/updates.ts`, holds the rules,** and imports nothing from Electron. `index.ts` alone hands it `autoUpdater`, the timers and the build's facts. A test (`test/updater-scope.test.ts`) keeps every other file, every page and preload, from naming the updater or the feed.
- **The feed is `https://update.electronjs.org/deskree-inc/lobby/<platform>-<arch>/<version>`.** Each part is checked before it is used, so the address is always one of the service's own.
- **Only a build that can update ever checks.** That is a packaged Mac app that `codesign -dv` shows as signed by a Developer ID Application, running from the Applications folder. A build run from source, the ad hoc preview, a copy on the disk image, and Windows and Linux builds never set the feed and never check. The Updates page says why in one sentence and offers the releases page. If `setFeedURL` throws, the build counts as unsigned.
- **Automatic checks are on by default** (issue #229). The first check is a minute after start, then one every four hours. The switch is next to a sentence that says what is sent. One click turns it off, and after that only Check now checks. The switch and the time the feed last answered are kept in `updates.json` in Lobby's folder, mode 0600.
- **A newer release downloads by itself** and the page offers Restart to update. Squirrel.Mac also installs it at the next quit. Its notes are shown as plain text, with markup and Markdown marks taken out. Any failure shows one fixed sentence, never the feed's text.
- **The page's calls are the settings view's alone,** like every other setting: `settings:updates`, `-check`, `-install`, `-set-automatic` (the only one that takes a value) and `-releases`, which opens a fixed address in the browser. A change is pushed as `settings:updates-changed` with nothing in it.

## Alternatives considered

- **A separate public repository holding only installers.** It keeps the code private and costs nothing, and was the writer's recommendation. Not chosen.
- **A feed of Lobby's own** (a bucket or the relay's server). More to run. Not chosen, as in 0032.
- **Wait for the experiment and plan file of issue #231.** The product owner asked to start now. The experiment, a signed build updating itself from one release to the next, still has to run before an update ships, and it closes #231's first box.

## Consequences

- Nothing updates until the repository is public and a release signed with the Developer ID (PR #347) is out. A copy of `v0.1.1-unsigned` never updates and has to be replaced by hand.
- What leaves the machine grows by the update check (promise 7 of the threat model).
- Windows needs Squirrel.Windows installers in each release before its builds can check; Linux has no updater in Electron. Both are later work.
- No end-to-end test contacts the feed. Unit tests use a fake updater and fake timers. A test run from source checks only that the page says it doesn't update.

## Revisit when

The signed experiment fails, the repository has to stay private, or Windows releases ship as Squirrel installers.
