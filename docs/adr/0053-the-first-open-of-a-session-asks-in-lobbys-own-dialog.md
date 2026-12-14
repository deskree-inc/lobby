# 0053. The first open of a session asks in Lobby's own dialog

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** the product owner, 2026-12-10, in chat: the first time a game hosted, a system dialog showed instead of the app's own.
- **Amends:** decision 17 of the [stage 4 plan](../superpowers/plans/2026-12-02-stage-4-shared-sessions.md) (a macOS dialog asks the first time a microapp opens a session)

## Context

Decision 17 asks the person the first time a microapp opens a session: "<name> wants to open sessions that other people can join.", with the address notice under it while relay-only is off. It was built as a macOS message box. Since then, Lobby's other questions moved into a window of its own: a direct command (ADR 0034), a permission a microapp asks for (ADR 0037), a server start. The session question was the one left looking different.

## Decision

- **Lobby's ask window asks it.** The same window as the others: a sheet on Lobby's window, served from `lobby-app://ask/` with a preload that answers only its own window, so no microapp can draw it, read it or click it.
- **The words and answers stay.** The same sentence and notice; `Not now` and `Allow`, or `Continue` when only the notice is asked. `Not now` has the focus, and Escape, closing it, or anything but a valid answer from its own page is `Not now`.
- **Allow waits half a second** after the dialog shows, as a permission ask's does, so the click that started the game cannot land on it.

## Consequences

- One dialog shows at a time: a session question waits behind any other ask, as those wait behind each other.
- The end-to-end tests' stand-in answer is unchanged; one test drives the real window.
