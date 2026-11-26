# 0002. One small connector per harness behind a common interface

- **Status:** Accepted, amended by 0013
- **Date:** 2026-11-25
- **Decided by:** the product owner (agnostic across harnesses); writer's call on the v1 test matrix and Cursor being untested
- **Design section:** 5.3, 6.7

## Context

Lobby must work with Claude Code, Codex, Cursor and others without being tied to one vendor. The Agent Client Protocol (ACP) lists all three harnesses, so one protocol for everything looked attractive.

## Decision

Each harness gets its own small connector behind one common interface. Every connector offers microapps the same core:

- start a task with a prompt and a working folder;
- stream the output;
- show the harness's permission requests to the person inside Lobby and return the answer;
- cancel a task;
- choose a mode (read-only or acting).

Vendor-only features (hooks, skills, subagents) are not exposed to microapps in v1.

| Harness | Route | v1 status |
|---|---|---|
| Claude Code | Launch the unmodified program (0003) | Tested |
| Codex | ACP | Tested |
| Cursor | ACP; its documentation says it is intended for custom clients | Should work, untested |

One connector speaks ACP. Codex uses it. Cursor is an entry in that connector's configuration with no Cursor-specific work in v1.

Lobby never sees or stores a login or token. It only starts the vendor's program and exchanges messages with it.

## Alternatives considered

- **ACP for every harness.** One protocol for all. Rejected for Claude Code only: the listed route is an adapter that appears to be built on the vendor's agent SDK (inferred), and the vendor's documentation says third parties may not route requests through plan credentials unless approved. See 0003.

## Consequences

- More connectors to write, but each harness is reached by the route that fits it.
- The common core is the lowest common denominator; vendor-only features come later as optional extras a microapp checks for.
- Connector behaviour is pinned by one shared contract test suite.

## Revisit when

A harness adds a route that makes a shared protocol safe for all three, or when Cursor needs more than a configuration entry.

## Amended by 0013

The table above is no longer current. Since 2026-11-26 the test order is Claude Code, then Cursor, then Codex: Cursor is the second tested harness and Codex is added last. The decision itself, one connector per harness behind a common interface, stands.
