# Glimmer Run

A two-player race on a shared grid, played in a Lobby shared session. Plain files, no build step.

- `lobby.json`: the manifest. The page, the widget, shared sessions and two tools, `get_scores` and `move_token`.
- `host.js`: the session's one source of truth, run on the host's Mac. It holds the grid, the tokens, the glimmers and the scores, and decides who reaches a glimmer first.
- `client.js`: what the page and the widget share. It hears `host.js`, checks each message, and answers the tools.
- `page.html`, `page.css`, `page.js`: the map. Open a game, steer with the arrow keys, see the other token move and both scores.
- `widget.html`, `widget.css`, `widget.js`: the scores at a glance and a button that opens the map.
- `icon.svg`: the icon.
- `lobby.d.ts`: the types of `window.lobby` and `document.modelContext`, written by Lobby.

The host is the first player; the first guest to join is the second. Anyone after that watches, and takes a seat when one frees up. When every glimmer is taken, a new set is scattered. The host can start a new game.

Run `lobby check <folder> --tools` to check the folder.
