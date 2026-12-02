# My microapp

A notes microapp to start from. It is plain files: there is no build step, and Lobby loads the files as they are.

- `lobby.json`: the manifest. Its id, name, the page, the widget, the one permission it asks for (`agent-read`) and its one tool, `add_note`.
- `page.html`: the full page's markup: the notes, a field to add one, and a button that asks the agent for a summary.
- `page.js`: the full page's script. It lists the notes kept in state, adds one, serves `add_note` and runs one read-only agent task.
- `widget.html`: the widget's markup: one line for the count.
- `widget.js`: the widget's script. It shows how many notes there are and serves `add_note` while the page is closed.
- `lobby.d.ts`: the types of `window.lobby` and `document.modelContext`, for your editor. Lobby writes it; leave it as it is.
- `README.md`: this file.

Run `lobby check <folder> --tools` to check the folder: the manifest, the files, and that the page and widget register the tools the manifest lists.
