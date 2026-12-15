# 0065. Community and Docs open last and move like an app's tab

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** the product owner, 2026-12-15, in chat: Community and Docs should behave like other apps' tabs, so they can be rearranged. Keeping their places in the board page, and what main is told, are the writer's call.
- **Amends:** [0056](0056-community-a-tab-of-its-own.md) and [0061](0061-docs-a-tab-of-the-boards-own.md) (where the two tabs sit)

## Context

0056 put Community right after Home and 0061 put Docs right after Community. Neither could be dragged. Every other tab opens at the end and can be dragged.

## Decision

- **Each opens at the end of the strip,** as an app's tab does. Each can be dragged among the apps' tabs, and the apps' tabs past it, with the same drag. Neither can be dragged down to split the window.
- **The board page keeps where they are.** Main still keeps only the apps' order. The board keeps the whole strip's order in its session storage, so Lobby's reload of the board keeps it. Each of the two goes back after the app tab it last followed, so closing or opening another app leaves it where it was. A dragged app's tab is moved in main only when its place among the apps' tabs changed.
- **Main hears a place, not just "open":** `board:community-tab` and `board:docs-tab` carry how many tabs are before it, or null when it is closed. Main keeps a whole number from 0 to 1000 and takes anything else as closed. Settings' bar draws the two at those places.

## Alternatives considered

- **Main keeps the two in its tab order.** One order in one place, but main's tabs are pages it shows, and these two are drawn by the board (0056). Not chosen.
- **Keep them pinned after Home.** They are always in reach there. Not chosen: the product owner wants them to behave like the others.

## Consequences

- The board page holds a second order beside main's, and the two are reconciled on every change to the tabs.
- A place the board page sends only changes where settings' bar draws the two tabs. It grants nothing (0019).

## Revisit when

Main needs to know where these tabs are for something other than settings' bar, such as moving them from the keyboard.
