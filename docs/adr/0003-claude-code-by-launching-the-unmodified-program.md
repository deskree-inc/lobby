# 0003. Reach Claude Code by launching the unmodified program

- **Status:** Proposed (experiment 4)
- **Date:** 2026-11-25
- **Decided by:** writer's call
- **Design section:** 5.3, 6.7, 7 (experiment 4), 11

## Context

Lobby needs to run tasks through the person's own Claude Code login. No vendor clearly permits in writing what a third-party app does with a subscription login. The vendor's documentation says third parties may not route requests through plan credentials unless approved. Launching the unmodified `claude` program is the route closest to what the vendor's legal page describes (inferred, not stated).

## Decision

The Claude Code connector starts the installed, unmodified `claude` program on the person's machine without its interactive screen. It passes the task, the working folder and any granted folders, reads the streamed output, and routes permission requests to the person. Lobby does not use the Agent SDK or the ACP adapter for Claude Code.

Launching in a restricted mode with allow and deny lists, in which the program never asks, is a pattern already seen working in another tool, so launching is proven. **Routing a permission request to Lobby and waiting for the person's answer is not proven.** That is experiment 4.

## Alternatives considered

- **The Agent SDK or the ACP adapter built on it.** Cleaner programmatic access, but it is the route the vendor's documentation restricts for plan credentials.

## Consequences

- Lobby stays on the side of the vendor's terms that is easiest to defend, without claiming it is permitted.
- Behaviour depends on the program's command-line flags, which change. The exact options are taken from the current documentation and the program's own output at build time, and isolation from the person's own settings is tested.
- **If experiment 4 fails:** on this harness tasks run with a fixed allow-list and everything else denied, and microapps cannot start acting tasks.
- Written confirmation from each vendor is still required before any public launch (design section 11).

## Revisit when

Experiment 4 passes (move to Accepted) or fails (apply the fallback above); or a vendor states in writing which route is permitted.
