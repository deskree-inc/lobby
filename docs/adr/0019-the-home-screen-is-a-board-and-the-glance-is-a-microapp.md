# 0019. The home screen is a board of widgets, and the session glance is a microapp

- **Status:** Accepted
- **Date:** 2026-12-01
- **Decided by:** the product owner (the board, widgets as live pages, widgets being optional, the microapps view with search, the glance as a microapp, opening inside Lobby by default with the choice of opening outside, and "seamless"). The details the writer proposed are listed apart below.
- **Supersedes:** 0015
- **Amended by:** 0023 (the first-sight grant), 0037 (a microapp asks for a permission in Lobby's dialog), 0051 (no session glance ships), 0089 (a microapp with no widget has a tile)
- **Amends:** 0009 (the glance is again a microapp, this time with no privilege of its own)
- **Design section:** 6.1 to 6.4 and 6.6 of the Lobby design; the whole of [the widget board design](../superpowers/specs/2026-12-01-widget-board-design.md)

## Context

Record 0015 kept the session glance in Lobby's shell, so that the microapp platform would have no privileged path. Plan Task 11 was about to build the home screen that way: a fixed "Needs you" strip over a list of microapps.

On 2026-12-01 the product owner turned that around. Lobby should be only a host. The home screen should belong to the person: a place for widgets that people add, remove and rearrange, including widgets of their own. The session glance should be one microapp among others.

The worry behind 0015 still stands. It is answered differently here: the glance gets nothing that another microapp could not ask for.

## Decision

- **The home screen is a board of widgets.** A person can add a widget, remove one and rearrange them, and the arrangement is kept between starts.
- **A widget is a live page from a microapp,** running sandboxed on the board. A widget is optional: a microapp can have a widget, a full page, or both.
- **Next to the board there is a microapps view** that lists every installed microapp, with a search box. Clicking a microapp opens its full page.
- **A microapp opens inside Lobby, and that is always the default.** It can also be opened in a window of its own and brought back. Everything should feel like one thing, not like separate apps.
- **The session glance is an ordinary microapp,** added by default, with a "Needs you" widget and a full page. It reads session status through a new ordinary permission, **sessions**, that has a switch like every other (0016). No check anywhere reads "unless it is the built-in one".
- **Settings, where harnesses are connected, is Lobby's own view** and is not a microapp. No microapp, the glance included, can connect a harness or change a setting.

Details the writer proposed. The product owner approved them with the design on 2026-12-01 without discussing each one, so they are open to correction:

- What the sessions permission carries: the session record's fields and never a tool's input, a request to copy a session's resume command that Lobby builds itself, and whether each harness is connected.
- Each microapp is served from its own site, so its widget runs in a process of its own. A shared process for all widgets was measured and is cheaper, and stays available as a later saving.
- A finished session stays under "Needs you" until its harness reports something new. There is no dismiss.
- A microapp that ships with Lobby is granted what its manifest declares when it is first added.

## Alternatives considered

- **A card that Lobby draws from data the microapp sends.** No stranger's code on the board and almost no memory. Turned down: a widget could then show only what the card format allows, which does not fit "add your own widget".
- **Build the fixed home screen now and rebuild the glance as a microapp in stage 3.** Usable soonest. Turned down: the glance would be built twice.
- **A separate native view for each widget.** Strongest isolation. Turned down: native views sit on top of the page, so a drag preview or a menu could not overlap them.
- **Keep 0015.** One fewer permission to build. Turned down by the product owner: the home screen would not be the person's.

## Consequences

- A widget's page runs whenever Lobby's window is open. In stage 2 the only widget is Lobby's own. From stage 3 an imported one runs there too, sandboxed.
- The microapp host is pulled forward from stage 3 into stage 2, as a thin slice: the board, the sandboxed page and one permission. Importing, a microapp's own tools and agent tasks stay in stage 3.
- The glance can now be replaced or restyled by adding another microapp that holds the sessions permission.
- Each microapp with a widget costs about 91 MB while Lobby is open. Record 0020 says who that cost belongs to.
- What 0015 called "the glance edits harness settings directly from the shell" is now the settings view's job alone.

## Revisit when

People are put off by what a full board costs, a second widget wants something the permission model cannot give without a special case, or imported widgets on the home screen turn out to be a risk the sandbox does not hold.

## Amended by 0023 (2026-12-02)

The detail "a microapp that ships with Lobby is granted what its manifest declares when it is first added" now holds only for the folder that ships inside the app, and never grants direct commands, acting agent tasks or tools for outside sessions. An imported microapp gets nothing until the person approves it in the import review. See [0023](0023-how-a-microapp-is-imported-and-where-it-lives.md).

## Amended by 0037 (2026-12-08)

"Only the settings view can connect a harness or change a setting" now has one exception: a microapp may ask, on the person's click, for permissions its manifest declares, in Lobby's own dialog, and Allow turns those switches on. Nothing else changes outside settings, and only settings turns a switch off. See [0037](0037-a-microapp-asks-for-a-permission-in-lobbys-dialog.md).

## Amended by 0051 (2026-12-09)

The session glance is no longer shipped or added by default: the product owner took it out. The `sessions` permission stays, with no check that reads "unless it is the built-in one", so any microapp allowed it can show sessions. The first home is the calendar, Footprint and Local servers. See [0051](0051-no-session-glance-and-no-task-of-the-persons-own.md).

## Amended by 0089 (2026-12-23)

A widget is still optional, but a microapp without one is no longer kept off the board: Lobby draws a tile for it, with its icon and name, that opens its page. See [0089](0089-a-microapp-with-no-widget-has-a-tile.md).
