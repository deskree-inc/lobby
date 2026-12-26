# 0096. Lobby's tests run on macOS by themselves

- **Status:** Accepted, with the pull request that adds it
- **Date:** 2026-12-26
- **Decided by:** the product owner, 2026-12-26, in chat: asked for automated Mac tests. What runs, on which runner and in how many parts is the writer's call.
- **Amends:** 0070 (macOS has a workflow too, and the Playwright suite no longer runs by hand only)

## Context

Most people run Lobby on a Mac, and its Mac build is the one made by hand. Since ADR 0070 a workflow has type-checked, tested and packaged Windows and Linux on every pull request, and nothing did so for macOS: the unit tests, the 35 files of end-to-end tests and the tests of the packaged app ran only when someone started them on a Mac. Speech, screen sharing, folder files and the shared mouse and keyboard (ADRs 0090 to 0095) each added code that only a Mac runs.

## Decision

- **`.github/workflows/macos.yml` runs on every pull request and push to `main`,** on GitHub's `macos-15` runner, which is Apple silicon as Lobby's Mac build is.
- **Unit tests,** with the type check, the real relay (`LOBBY_RELAY_BIN`) and the real `lobby-desk` (`LOBBY_DESK_INPUT=1`), since nobody sits at the runner.
- **End-to-end tests of the built app,** the whole Playwright suite in three parts at once, with the real relay, so the tests of shared sessions run too.
- **The packaged app.** It makes the unsigned preview, checks what it holds and starts it, as `e2e:packaged` and `e2e:packaged-launch` do.
- **It signs and publishes nothing.** It holds no certificate and no secret, and it uploads only a failed run's test results. A Mac release stays by hand (ADR 0069).
- **A unit test may take 30 seconds on Windows and on any build machine, not Vitest's 5.** On 2026-12-22 two tests that write many files ran past 5 seconds on the Windows runner and passed on the next try. On the Mac runner the slowest test without a limit of its own took 3.8 seconds.
