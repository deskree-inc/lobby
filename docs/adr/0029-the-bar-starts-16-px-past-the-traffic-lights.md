# 0029. The bar starts 16 px past the traffic lights

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** the product owner, 2026-12-03, in chat: Home sat too close to the traffic lights at 10 px, then too far with more, and 16 px was settled on while looking at the running app.
- **Amends:** 0028 (content 10 px past the lights)
- **Design section:** 6.10 of [the widget board design](../superpowers/specs/2026-12-01-widget-board-design.md)

## Context

Record 0028 took the IDE's title bar, whose content starts 10 px past where macOS put the traffic lights. In Lobby the first thing past the lights is the Home tab, a square with its own background, and at 10 px it read as crowded against the lights.

## Decision

- **The board's bar and the settings page's bar start 16 px past the traffic lights' right edge.** With the add-on, that is the lights' measured right edge plus 16 (95 px on macOS 26). Without it, the fallback inset is 86 px, not 80.
- Both pages put Home at the same place, so nothing moves between them.
- Full screen is unchanged: the content eases to 12 px from the edge.

## Consequences

- `barFrom()` in `apps/lobby/src/main/window-chrome.ts` holds the number, and its unit test checks it.

## Revisit when

The bar's first item stops being a tab with a background of its own.
