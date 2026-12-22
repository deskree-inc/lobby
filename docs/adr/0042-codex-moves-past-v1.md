# 0042. Codex moves past v1

- **Status:** Accepted, amended by [0075](0075-codex-and-cursor-connect-through-their-own-hooks.md) (Codex's sessions reach Lobby through its hooks) and [0086](0086-lobby-tasks-run-on-every-connected-agent.md) (Codex runs Lobby's tasks)
- **Date:** 2026-12-09
- **Decided by:** the product owner, 2026-12-09, in chat. Of three choices, they picked deferring Codex past v1, which was the writer's recommendation. The other two were speaking Codex's own app-server protocol with no package, and shipping the adapter package under a new record.
- **Amends:** 0013 (v1 covers Claude Code, then Cursor; Codex comes after v1)
- **Design section:** 6.2, 6.7, 8

## Context

0013 put Codex last in the test order. Plan Task 17 reaches Codex through the adapter `@agentclientprotocol/codex-acp`, which Lobby would ship as a runtime package. The core ships none without a record first (0020). Since 2026-12-01 Task 17 has waited on that record or on another route. Task 18, Codex in the session glance, waits on Task 17. Codex is not installed on the build machine.

## Decision

- **v1 covers Claude Code and Cursor.** Codex is not part of v1.
- **Plan Tasks 17 and 18 move to a milestone of their own, "After v1".** They no longer hold up stage 2 or v1.
- **How Lobby reaches Codex is decided when that work starts:** a record that allows the adapter package, or Codex's own app-server protocol with no package.
- **Nothing built for Codex is removed.** The protocol connector keeps the room for a Codex entry that the design describes.

## Consequences

- Stage 2 closes without Codex.
- The README's "What v1 is" no longer lists Codex.

## Revisit when

Someone asks for Codex in Lobby, or the adapter's route changes.
