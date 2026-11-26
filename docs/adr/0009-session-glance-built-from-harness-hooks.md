# 0009. The session glance is built from harness hooks and is view-only for outside sessions

- **Status:** Proposed (experiment 3)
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
- Privileged built-in code is an interface with one user. Whether it should stay in the shell instead of being modelled as a microapp is an open question (recommended: keep it in the shell).

## Revisit when

Experiment 3 passes or fails; Cursor ships an approval event; or answering approvals from the glance is wanted.
