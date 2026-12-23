# 0089. A microapp with no widget of its own has a tile on Home

- **Status:** Accepted
- **Date:** 2026-12-23
- **Decided by:** the product owner (a simple default with the name on Home for any microapp that does not come with one). The rest is the writer's call.
- **Amends:** [0019](0019-the-home-screen-is-a-board-and-the-glance-is-a-microapp.md) (a microapp with no widget can be on the board)

## Context

Home could hold only microapps that ship a widget. One with only a full page, which every converted Claude artifact is (0087), could be opened from the list of apps but never put on Home.

## Decision

- Any installed microapp can be put on Home. One with no `widget` in its manifest gets a tile: its icon, or its name's first letter, over its name. A click opens its page, and Cmd-click opens the page's tab behind Home, as in the list of apps.
- The tile is one cell (`small`) and has no other size. It is added, moved and removed as a widget is, by the person or by an agent with the same commands.
- A microapp that ships a widget keeps it and is never drawn as a tile.
- The tile is not put on Home by itself when a microapp is added. The person adds it from Edit Home, as they do a widget.
- `list_microapps` still says `hasWidget: false` for such a microapp, and gives `small` as its size.

## Why it is safe

The board page draws the tile from the name and icon it already shows in the list of apps. The name is set as text. No frame is made, so none of the microapp's code runs, and the board's policy still allows frames only for microapps with a widget.

## Alternatives considered

- **Generating a widget file when an artifact is converted.** It would cover artifacts only, and each tile would cost a page and a process of its own.
- **Putting the tile on Home when a microapp is added.** Home is the person's to arrange, and a widget is not put there by itself either.

## Consequences

- A tile costs no process and next to no memory.
- A microapp whose update drops its widget keeps its place on Home, as a tile, where before it left the board. One whose update adds a widget shows it in the tile's place, at the widget's first size when it has no small one.
