# 0105. Community fits the window

- **Status:** Accepted
- **Date:** 2026-12-28
- **Decided by:** the product owner, 2026-12-28, in chat, on Windows with a 2517 px wide window: Community isn't responsive, its pictures are small for the screen, and it should be as responsive as possible. The widths, heights and steps below are the writer's calls, open to correction.
- **Amends:** [0098](0098-community-opens-on-what-a-person-wants-to-do.md) (a shelf shows a full row of its group, not always three; on a narrow page an app's pictures come before what it can reach)

## Context

Every page of Community was a column of at most 880 px. A window opens at 1220, so nobody saw it there, but at 2517 the column was a third of the window and an app's picture 536 px wide, a third of what the file has. The making pages (0104) share the column.

## Decision

The three kinds of page want different things from a wide window, so each has its own width. All of it is the stylesheet's: the page isn't drawn again when the window changes.

- **The list of apps takes the window's width,** up to 2880 px, less a margin that grows with it. A row has three apps, four from a 1800 px window and five from 2900; two under 860 and one under 560. A shelf shows that many, never fewer than three, and See all goes once the shelf shows them all. The hand-picked apps grow with the width and never past about half the window's height; in a window that is wide and low, or wider than 2600 px, they are one row of three.
- **An app's page is as wide as its picture needs.** The picture is two thirds of the window's height, whole, and never wider than the 1600 px that apps' pictures have. The column beside it grows from 316 to 420 px. Its paragraphs stand side by side where two fit, each no longer than 62 characters to a line.
- **Pages to write on stay a column:** 880 px, growing to 1120.
- **From 1800 px the words are one pixel larger,** and the title four.
- **On a narrow page an app's pictures come after its name and the button,** and before what it can reach, as they already did for an app being tried.

Sizes are in the page's own pixels, so Windows' display scaling and zooming in are the same as a smaller window.

## Alternatives considered

- **Scale the whole page up,** as Home's grid is (0072). Not chosen: it makes the same three apps bigger and shows no more of them. Home scales because its places are the person's own; this list has none to keep.
- **As many columns as fit, at one width each.** Not chosen: the pictures would stay small, which is what was wrong.
- **Count the columns in the page's script.** Not chosen: it would draw the shelves again while the window is resized. The page now holds up to five apps to a shelf and the stylesheet hides those past the row; a hidden one is out of reach of the keyboard and its picture isn't loaded.

## Consequences

- Most apps' pictures are 1600 by 1000. At 100% that is never enlarged. On a screen scaled to 150% or more, a tall window can enlarge an app's picture up to about one and a half times, a little soft: a picture of 2560 by 1600 stays sharp there.
- The picture Lobby takes of an app being made is 1000 px wide, so that page stops growing there.

## Revisit when

The list has so many apps that a full row of each group is a long page, or apps' pictures come in another shape.
