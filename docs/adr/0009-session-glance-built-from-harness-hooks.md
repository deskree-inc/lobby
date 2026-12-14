# 0009. The session glance is built from harness hooks and is view-only for outside sessions

- **Status:** Proposed; experiment 3 failed for the desktop app's idle event (see the result below), amended by 0013, 0019 and 0051 (0015, which amended it first, is superseded)
- **Date:** 2026-11-25
- **Decided by:** the product owner (a default session glance as the one built-in microapp); writer's call on privileges, view-only, and leaving Cursor out in v1
- **Design section:** 6.1, 6.2, 7 (experiment 3)

## Context

The reason to open Lobby is to see which agent sessions need the person, including sessions started in the harness's own app or terminal. A launcher that is opened once and then forgotten is an anti-goal.

## Decision

- The session glance is the **one microapp Lobby ships with**, and a **built-in microapp with privileges** an imported microapp can never have. The meeting and proof microapps are ordinary microapps with no privileges, living in the repository as examples.
- Lobby asks permission **once per harness** to add its own hook to that harness's settings. The status view is built from the events those hooks send. Lobby can remove its hooks cleanly.
- A harness with no approval event shows only "running" or "stopped".
- Every agent task a microapp starts also appears here.
- For sessions started outside Lobby the glance is **view-only** in v1: it shows that a session needs the person and lets them jump to it. Answering an approval from inside Lobby is not built in v1.
- v1 covers Claude Code and Codex. Cursor's hooks are not wired up.

| Harness | Live state |
|---|---|
| Claude Code | Documented hooks for session start, permission request, idle and permission notifications, stop and session end |
| Codex | Documented hooks, which the person must review and trust first |
| Cursor | Hooks for start and stop only; no documented approval-waiting event |

## Alternatives considered

- **Listing sessions stored on disk.** Documented for Claude Code and Codex and usable for past sessions, but the design takes live state ("waiting for you") from hooks.
- **Run every session through Lobby.** Ruled out by the non-goal: Lobby sits beside the harness and does not replace its coding window.

## Consequences

- Editing a person's real harness settings is a sensitive step: Lobby needs a once-per-harness approval, a clean removal, and tests against the real settings structure.
- **Not verified:** whether Claude Code's desktop app fires the same permission and idle hooks as the terminal (experiment 3). **If it fails,** the glance covers terminal sessions only and the product owner is told, because the stop rule tests the glance.
- **Settled by 0015:** privileged built-in code would be an interface with one user, so the glance stays in the shell and is not a microapp.

## Revisit when

Experiment 3 passes or fails; Cursor ships an approval event; or answering approvals from the glance is wanted.

## Amended by 0013 and 0015

Two parts of the decision above are no longer current. Since 2026-11-26:

- The glance is part of the shell, not a built-in microapp with privileges (0015).
- The glance covers Claude Code first, then Cursor in a limited form (running or finished only), then Codex (0013). Cursor's hooks are wired up in v1.

The rest stands: the glance is built from harness hooks, Lobby asks once per harness and can remove its hooks cleanly, and it is view-only for sessions started outside Lobby.

## Experiment 3 result (2026-11-30)

`Result: FAIL`, in part. The full result is in [docs/experiments/03-hooks.md](../experiments/03-hooks.md).

- **Terminal:** every event the glance needs arrives, including the permission and idle notifications.
- **Desktop app:** the prompt, tool and stop events arrive, but the idle notification never did, in two sessions left idle for 9.5 and 26 minutes. The permission request was not tested, because both desktop sessions ran in auto mode.

So, as the "if it fails" line above says, the glance covers terminal sessions fully, and for desktop sessions it shows running and finished only. The product owner is told and decides at plan Task 6 whether a desktop session that has sent `Stop` should count as waiting for the person. Rerunning the desktop half in a mode that asks for permission would settle the permission request.

## Amended by 0051 (2026-12-09)

Lobby no longer ships a session glance: the product owner took it out. The harness hooks, the sessions service and the `sessions` permission stay, so any microapp allowed it can show sessions, and the menu bar count and the Dock badge still show how many sessions wait on the person. See [0051](0051-no-session-glance-and-no-task-of-the-persons-own.md).
