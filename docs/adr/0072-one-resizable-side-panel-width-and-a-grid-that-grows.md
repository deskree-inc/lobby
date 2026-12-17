# 0072. One resizable side-panel width, and a Home grid that grows on wide windows

- **Status:** Accepted
- **Date:** 2026-12-16
- **Decided by:** the product owner, 2026-12-16, in chat: Home's side panel and settings' sidebar are one width and can be resized; the panel's hide button gives way to a shortcut to Microapps; Edit widget layout gets an icon on Home's side of the panel's line, with Done in its place while editing; the grid looks lost on a big screen, so it should grow. Where the width is kept, the limits, and scaling the grid rather than adding columns are the writer's call.

## Context

Home's list of apps was 332 px wide and settings' sidebar 232 px. Neither could be resized. The list could be hidden, which slid it closed to a 65 px strip. Edit mode started from Home's right-click menu or an empty Home's button, and Done took the gear's place in the bar. Home's grid is five fixed columns of 152 px squares, so on a 1920 px window it filled less than half the width.

The board and settings are two pages on two origins (`lobby-app://board` and `lobby-app://settings`), so neither can read the other's web storage.

## Decision

- **One width for both panels,** 280 px to start, from 232 to 400. Dragging the line between a panel and its page changes it; the arrow keys move it 8 px; a double-click puts it back. Home draws its list narrower than the width kept when the window has no room for both it and the grid at 1×.
- **Main keeps the width,** in `panel.json` in Lobby's folder. The board and settings each read it with their bar's size (`board:chrome`, `settings:chrome`) and save it when a drag ends (`board:panel-width`, `settings:panel-width`); a click that moves nothing saves nothing. A save from settings is pushed to the board (`board:panel-width-changed`), which is under it; a save from the board is pushed to a settings view made ahead and not yet shown (`settings:panel-width-changed`).
- **The width is a layout choice, not a setting.** The board may save it, as it already keeps where its own tabs are. Main takes only a number and clamps it to 232–400. It changes nothing else.
- **No hide button.** Its place holds a shortcut to Settings → Microapps.
- **Edit widget layout is a pencil** just left of the panel's line, level with the panel's icons. Done takes its place while editing. The gear stays in the bar.
- **The grid grows instead of adding columns,** and only on a window well past the smallest (the product owner, 2026-12-16: not within 100 or 200 px, and seamless). The scale is 1 until the room beside the panel is 1240 px, a window of about 1520, then rises in a straight line with no steps to 1.5 at 2000 px, never past what four rows fit in the height. It follows a window being resized frame by frame. The cells, gaps and corners grow by it, and each widget's frame is laid out at its size at 1 and drawn bigger with a CSS `transform: scale()`, so a widget's page never lays itself out again and the compositor draws the change in the same frame as the card. The scale is set on Home's part of the page only. Every length the drag code reads stays a real pixel.

## Alternatives considered

- **More columns on a wide window.** Saved places would mean different things at different widths, and a widget built for 152 px still looks small. Not chosen.
- **Zoom the whole Home block.** The drag code mixes `getBoundingClientRect` with computed styles and offsets, which disagree under an ancestor's zoom. Not chosen.
- **CSS `zoom` on each widget's frame.** Every change of scale made each widget's page lay itself out again, a frame behind the card, so the widgets wobbled while the window was resized. Not chosen.
- **Keep the width in each page's own storage.** The two origins cannot share it. Not chosen.

## Consequences

- The board has one more call that writes something: a number main clamps and keeps. It reaches no harness, setting or permission (0019; threat model row 86).
- At the window's smallest width, 1220 px, the grid at 1× leaves 332 px for the list; a wider kept width is drawn at 332 there and comes back when the window widens.

## Revisit when

A widget needs to know its scale, or people want the list hidden again.
