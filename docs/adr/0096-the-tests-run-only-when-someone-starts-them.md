# 0096. The tests run only when someone starts them, on a Mac too

- **Status:** Accepted, amended by [0101](0101-a-workflow-makes-the-signed-release.md) (the release workflow holds a certificate; these two still hold none)
- **Date:** 2026-12-26
- **Decided by:** the product owner, 2026-12-26, in chat: asked for automated Mac tests, then, before they were merged, for all the tests on GitHub to be started by hand and to block no merge: the Mac ones, and the Windows and Linux ones of 0070. What runs, on which runner and in how many parts is the writer's call.
- **Amends:** 0070 (macOS has a workflow too, the Playwright suite no longer needs a Mac of one's own, and no pull request or push to `main` starts the Windows and Linux workflow), 0079 (nor its test of the installer)

## Context

Most people run Lobby on a Mac, and its Mac build is the one made by hand. Since ADR 0070 a workflow has type-checked, tested and packaged Windows and Linux on every pull request, and nothing did so for macOS: the unit tests, the 35 files of end-to-end tests and the tests of the packaged app ran only when someone started them on a Mac. Speech, screen sharing, folder files and the shared mouse and keyboard (ADRs 0090 to 0095) each added code that only a Mac runs.

## Decision

- **`.github/workflows/macos.yml` runs only when someone starts it,** on any branch that has the file: on GitHub under Actions, macOS, Run workflow, or with `gh workflow run macos.yml --ref <branch>`. No pull request, push or release starts it. It takes about 12 minutes.
- **The Windows and Linux workflow is started the same way,** `windows-linux.yml` in place of `macos.yml`. It still starts by itself when a person publishes a release, since it is what adds the Windows and Linux files to it (0070, 0079).
- **No test blocks a merge.** No rule on `main` requires a check.
- **It uses GitHub's `macos-15` runner,** which is Apple silicon as Lobby's Mac build is.
- **Unit tests,** with the type check, the real relay (`LOBBY_RELAY_BIN`) and the real `lobby-desk` (`LOBBY_DESK_INPUT=1`), since nobody sits at the runner.
- **End-to-end tests of the built app,** the whole Playwright suite in three parts at once, with the real relay, so the tests of shared sessions run too.
- **The packaged app.** It makes the unsigned preview, checks what it holds and starts it, as `e2e:packaged` and `e2e:packaged-launch` do.
- **The runner gets a screen Lobby fits.** Its own is so low that macOS opens the window shorter than the 748 points Lobby asks for. `.github/scripts/macos-screen.swift` picks a larger one before the end-to-end tests.
- **The tests answer `.local` names themselves there.** Chromium offers a direct connection's addresses as made-up `.local` names, and macOS 15 looks those up only for an app a person let reach the local network. With `LOBBY_E2E_LOCAL_NAMES=1` the tests start Lobby with a rule that every such name is this machine, which is true, since both ends run on it.
- **It signs and publishes nothing.** It holds no certificate and no secret, and it uploads only a failed run's test results. A Mac release stays by hand (ADR 0069).
- **A unit test may take 30 seconds on Windows and on any build machine, not Vitest's 5.** On 2026-12-22 two tests that write many files ran past 5 seconds on the Windows runner and passed on the next try. On the Mac runner the slowest test without a limit of its own took 3.8 seconds.

## Not run there

- The two tests of the real speech model and voice, which need files the repository doesn't hold. The speech program is still built.
- The test of a signed release, since nothing is signed there.
- The live tests of agents, which need a signed-in agent and run only when a person asks for them.
- A person sharing a screen: on a Mac macOS's own picker opens, and no test can answer it.
- The test of the shared mouse and keyboard across two X screens, which is Linux's. The real `lobby-desk` is tested on the Mac by `program.test.ts`.
- macOS looking up the other end's `.local` name, as above.

## What the first run found

317 of the 336 end-to-end tests that ran passed at the first try. None of the 19 others was a fault in Lobby:

- Four tests of settings counted on the developer's own `claude` program. They have a stand-in now.
- Three measured, or dragged to, more than the runner's screen could show.
- Six waited for a direct connection that the `.local` names above kept from being made.
- Three used the settings page before it was on screen, and one opened a removed microapp's page while the old one was still closing. One looked for a refused host page before Electron had taken it away.
- One listed the calls `host.js` has without `project()`, which ADR 0068 added.

Later runs found two more, each of which passes nearly every time. A click on a widget that had loaded but was not yet drawn went to the board underneath it, about once in 25 tries on Linux too. And a click on a converted artifact's button came before the page's own script had run. Both tests wait now.

The pull request's own run then found a fault in Lobby. When the settings page took more than a second to load, as on the first start after an install, Lobby showed its view and told the page so before the page was listening. The page fades in on that word, so it stayed clear, with Home in sight behind it and out of reach. Lobby now tells it again once it is laid out (`src/main/settings/view.ts`).

## Alternatives considered

- **One workflow for the three systems.** Refused: the Windows and Linux one also adds files to a release, and the Mac release is made by hand.
- **Running them on every pull request and push to `main`,** as the Windows and Linux workflow did until now. Turned down by the product owner, 2026-12-26: they are optional, and started by hand.
- **Trying a failed test again by itself.** Refused: it would hide the tests that fail now and then, which is how these runs found seven of the above.

## Consequences

- A pull request shows no test result unless someone started a run on its branch, and nothing says that one is missing. A fault can reach `main` unseen, so a run of both workflows before a release is worth its 12 minutes: a release's own Windows and Linux run comes after it is published.
- GitHub runs at most five macOS jobs at once for an organization on its Free or Team plan, which is one run of this workflow. A second branch's run waits for it. Starting one again on the same branch ends the one before.

## Revisit when

- The Mac release moves to a workflow (ADR 0032).
- The end-to-end tests pass on Linux, where runners are faster and more of them run at once.
