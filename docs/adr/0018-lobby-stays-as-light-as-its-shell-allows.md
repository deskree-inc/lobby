# 0018. Lobby stays as light as its shell allows

- **Status:** Accepted, amended by 0020
- **Date:** 2026-11-27
- **Decided by:** the product owner (Lobby should be as light an app as possible). Writer's call on the rules and the numbers below, which are proposals until the first measurement is in.
- **Design section:** 4

## Context

Lobby is meant to stay open all day beside the harness, and a stop rule tests whether it is still opened daily after two weeks. An app that slows the machine or drains the battery fails that test for reasons that have nothing to do with what it does. The shell is Electron (0010), which sets a floor on size and memory that Lobby cannot go below. The product owner compared Rust and a lighter shell on 2026-11-26 and kept Electron, so "as light as possible" means as light as Electron allows.

## Decision

Lobby adds as little as it can on top of an empty Electron window, and that is measured, not assumed.

Rules:

- **Nothing polls.** Harnesses push events to Lobby through hooks. Lobby never asks a harness, a file or a server "anything new?" on a timer.
- **One timer.** The sweep that marks silent sessions stale, once a minute.
- **One window.** No hidden windows while idle.
- **Nothing of Lobby's runs while idle beyond the app itself.** No background service, no helper process, no bundled model. A harness program runs only while a task Lobby started is running.
- **A microapp costs nothing while closed.** Its page exists only while it is open. A page opened in the background to answer a tool call is closed again afterwards.
- **No network while idle.** Lobby contacts a relay only during a session (0017).

Measured twice:

- **Plan Task 7** measures the empty shell: memory across all of the app's processes, processor use while idle, time to start, and size on disk. That is the baseline.
- **Plan Task 16** measures the finished stage, with hooks connected and no task running, against these proposed limits: idle processor use under 1 percent, memory within 50 MB of the baseline, and start within half a second of the baseline. A miss is reported with its cause, not waved through.

Each later stage's plan sets its own limits the same way, including the cost of one open microapp.

## Alternatives considered

- **A lighter shell, such as Tauri.** Roughly a tenth of the size and much less memory. Turned down on 2026-11-26: it uses the system's web engine, which differs by OS version, and Lobby hosts other people's pages that need a known engine and Electron's isolation (0010).
- **No numbers, only the intent.** Cheaper now. "Light" would then be judged by feel at the end, when it is expensive to fix.

## Consequences

- The floor is Electron's and is not known until Task 7 measures it on the build machine. If that floor is itself too heavy, the choice that reopens is the shell (0010), not anything Lobby adds.
- The three limits are the writer's proposals. The product owner confirms or changes them once the baseline exists.
- Every open microapp is its own page with its own memory. The home screen should make it plain which are open, and closing one must free it. That is for the stage 3 plan.
- A convenience that needs polling or a second process is turned down unless a new record says otherwise.

## Revisit when

Task 7's baseline is in (confirm the limits), a stage misses its limits, or the floor proves too heavy for an app that stays open all day.

## Limits confirmed (2026-11-30)

The product owner confirmed the three proposed limits against Task 7's baseline (`docs/experiments/baseline.md`: memory 382.1 MB, idle processor 0.08 percent, start 283 ms, size 252.6 MB). Plan Task 16 holds the finished stage 2 to idle processor use under 1 percent, memory at most 432 MB, and start at most 783 ms.


## Amended (2026-12-01)

[0020](0020-the-limits-bind-the-core-and-the-core-ships-no-package.md) changes what the limits measure and restates three rules. The limits themselves are unchanged, and they now bind the core only: an empty board, no microapp open and settings closed. Lobby puts no limit on what a microapp uses. "One window" and "a microapp costs nothing while closed" are restated there, "one timer" is made exact (a timer may also run while the view that needs it is showing), and the core ships no runtime package beyond Electron.
