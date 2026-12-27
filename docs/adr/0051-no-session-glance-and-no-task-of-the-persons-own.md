# 0051. Lobby ships no session glance, and starts no task of the person's own

- **Status:** Accepted, amended by [0057](0057-no-way-to-make-a-microapp-with-an-agent-for-now.md) (nothing in Lobby starts a draft's task now) and [0075](0075-codex-and-cursor-connect-through-their-own-hooks.md) (Codex's and Cursor's sessions are listed too) and [0083](0083-lobby-tasks-run-on-the-agent-chosen-in-settings.md) (a microapp's task may run on Grok Build or OpenCode, chosen in Settings) and [0104](0104-an-app-made-in-community-from-the-persons-words.md) (Lobby starts one kind of task for the person: making an app in Community)
- **Date:** 2026-12-09
- **Decided by:** the product owner, 2026-12-09, in chat: take the session glance out of the stock microapps, take "start a new session" out of the interface, and put Footprint's and Local servers' widgets on the first home. Keeping the task view for answering asks, and opening it by itself when one arrives, was the writer's recommendation, which the product owner chose. Keeping the menu bar count is the writer's call.
- **Amends:** 0009 (a default session glance as the one built-in microapp), 0013 (its 2026-12-01 section: Lobby offers Cursor and says what a Cursor task inherits), 0019 (the session glance is no longer shipped or added by default), 0025 (no task view task for the person to start; Cursor is no longer offered there)

## Context

Lobby shipped two things the product owner did not want on the home:

- **The session glance** (`microapps/glance`), a stock microapp with a Needs you widget, on the first home beside the calendar since 2026-12-07.
- **Run a task,** a button in the board's bar that opened the task view (plan Task 13). There the person chose a folder, a mode and Claude Code or Cursor, and typed a prompt that started a session.

The task view also has a second job. It is the only place where the person answers the permission asks of a task a microapp starts (0025) or of a draft's task ("Make one with my agent"). Removing the view outright would leave those asks unanswered: by rule 4 that is never allowed, so the task waits until it is cancelled.

## Decision

- **The session glance is not shipped.** `microapps/glance` is deleted. The sessions service, its store, the hook endpoint and the `sessions` permission stay, so another microapp can still read session records. The menu bar count and the Dock badge still show the number of sessions waiting on the person.
- **The first home is the calendar, Footprint and Local servers.** It applies to a new profile only. A saved board is left as it is.
- **The board has no Run a task button,** and the task view no longer starts anything. Its folder, mode and harness choices, its prompt box and its output are gone, and so are the channels behind them (`session:open`, `session:close`, `task:start`, `task:cancel`, `task:event`, `tasks:choose-folder`, `board:open-tasks`). The second task service, the one with the Cursor connector, is gone too.
- **The task view stays, for asks only.** It lists every pending ask, each saying which microapp started its task, with Deny and Allow, and says "Nothing is waiting for your answer." when none is left. It opens by itself when a new ask arrives. A draft's task still opens it when it starts.

## Alternatives considered

- **Remove only the button,** leaving the start form in the view. Smaller, but it leaves UI that nothing reaches. Offered, and not chosen.
- **Remove the task view too, and show each ask in Lobby's own dialog** (0034, 0037). One fewer surface, but the dialog shows one question and no stream of asks, and it would need its own design. Not offered.

## Consequences

- **A microapp's read-only task can run unseen.** Every task used to show in the glance under its microapp's name (threat model row 30). A task that asks something now brings the task view up, but a read-only task asks nothing. What still holds: the per-microapp switch, the cap, and every start being counted. Row 30 says so.
- **Lobby no longer starts a Cursor task,** so row 11's limits apply only to Cursor sessions the person starts outside Lobby, which Lobby does not reach. The Cursor connector (`connectors/acp.ts`) stays in the code for Codex (plan Task 17).
- The glance's own tests (`glance.spec.ts`, `glance-rows.test.js`) are deleted. The first home is pinned by `launch.spec.ts`, and the task view by `task.spec.ts` and `tasks/view.test.ts`.

## Revisit when

The person wants to see their sessions in Lobby again. A microapp that reads `sessions` can show them without any change to the core.
