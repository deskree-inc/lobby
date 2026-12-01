# 0015. The session glance stays in the shell

- **Status:** Superseded by 0019
- **Date:** 2026-11-26
- **Decided by:** the product owner
- **Amends:** 0009 (it replaces "a built-in microapp with privileges")
- **Design section:** 6.1, 6.2

## Context

The design called the session glance the one microapp Lobby ships with, a built-in microapp with privileges no imported microapp can have. The stage 2 plan builds it as a plain view in the shell, because no microapp host exists yet, and planned to move it onto the microapp platform in stage 3. That move would add a privileged path through the platform with exactly one user.

## Decision

The session glance is part of Lobby's shell. It is not a microapp, and it is not rebuilt as one in stage 3. No microapp is built into Lobby with privileges: the meeting microapp and the proof microapp are ordinary microapps, added the same way as any other.

## Alternatives considered

- **Move it onto the platform as a privileged built-in, as the design said.** Lobby would use its own platform for its main screen. Turned down: every microapp permission check would need a "unless it is the built-in one" branch to build, test and defend.

## Consequences

- The microapp platform has one permission level. An imported microapp and an example microapp are treated the same.
- The glance reads hook events and edits harness settings directly from the shell, which no microapp can do.
- The glance cannot be replaced or restyled by adding a microapp. If people want that, it is a later decision.
- Stage 3 has one task fewer.

## Revisit when

A second built-in view wants the same privileges, or people ask to replace the glance with their own.

## Superseded (2026-12-01)

The product owner decided on 2026-12-01 that the home screen is a board of widgets and the session glance is an ordinary microapp on it ([0019](0019-the-home-screen-is-a-board-and-the-glance-is-a-microapp.md)). What this record wanted still holds in a different form: the microapp platform has one permission level, and the glance gets nothing another microapp could not ask for. Connecting a harness stays out of every microapp's reach, in Lobby's own settings view.
