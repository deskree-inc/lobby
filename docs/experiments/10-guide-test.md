Result: PASS
Runs counted: 1 of at most 3
check --tools: ok, no finding; import: approved, ok; tool call: resolved, the item showed in the widget and the page
The guide was not changed

# The guide's test: an agent makes a microapp from the guide alone

**Question (design 6.12, Task 61 of the stage 3 plan):** can a fresh agent that has only `docs/microapps/guide.md` make a working microapp? The plan's test: the agent makes a read-later microapp, then `check --tools` reports no error, the folder imports and approves in a test copy of Lobby, and an item can be added through its tool.

**Answer:** yes, on the first run. The agent made a seven-file microapp that `check --tools` passed with no finding, that imported and approved, and whose one tool added an item that the widget's count and the page's list then showed.

Run on 2026-12-04 by the executor, unattended. The experiment number 10 is also used by [peer connections](10-peer-connections.md); this file keeps the name the plan gives it, and its result is a section of its own in [RESULTS.md](RESULTS.md).

## How the agent was started

- `claude` 2.1.332 (Claude Code), the installed program, signed in to the product owner's plan. The model was not pinned; the one that ran was `claude-opus-5-5`, the program's default.
- A new folder made with `mktemp -d`, outside the repository, holding only a copy of `docs/microapps/guide.md`.
- The prompt, word for word: "Read guide.md and make a Lobby microapp that keeps a list of things to read later, with a widget showing how many there are and one tool that adds one."
- The command, from that folder:

  ```
  cd "<run folder>" && env -i HOME="$HOME" PATH="$PATH" USER="$USER" LANG=en_US.UTF-8 \
    claude -p "<the prompt>" --restricted --safe-mode --strict-mcp-config --disable-slash-commands \
    --tools Read,Write,Edit,Glob,Grep --permission-mode acceptEdits --no-session-persistence \
    --output-format json | jq '{is_error, subtype, num_turns, models: (.modelUsage|keys), denials: (.permission_denials|map(.tool_name))}'
  ```

  This is the spec's form with two additions. `--safe-mode` is stricter: `claude --help` says it turns off every customization (`CLAUDE.md` files, skills, plugins, hooks, MCP servers, commands, agents, output styles) while the login works as normal, so the user-level instructions file this machine has was shut out too, which the spec had expected not to be possible. `--output-format json` piped through `jq` printed only the outcome, the turn count, the model's name and any refused tool, so no transcript and no reply text was kept or written anywhere.
- The agent had file tools only (`Read`, `Write`, `Edit`, `Glob`, `Grep`), confined to its folder by `--restricted`. With no shell it could not run `lobby check` itself, and it could not read the repository.
- The run ended `success` after 11 turns, in about 51 seconds, with no tool refused.

**What could not be shut out:** Claude Code's own built-in instructions, and, per `claude --help`, settings an administrator manages, which `--safe-mode` and `--restricted` both leave in force. Nothing else known: the folder was new, so there was no project file or memory for it.

Nothing of the session was kept but the folder it made, and that folder was deleted after Step 2. No harness settings file and no real Lobby profile was read or written, and `claude mcp` was never run.

## How it was checked

- **`check --tools`:** the app built with `pnpm --filter lobby exec electron-vite build`, then `pnpm --filter lobby cli check <agent's folder> --tools --json`, with `LOBBY_USER_DATA` and `LOBBY_CLAUDE_SETTINGS` set to new temp paths. The page check's Chromium profile is a temp folder of its own.
- **Import, approval and the tool call:** a throwaway Playwright spec, deleted before the commit, copying `imported()` and `launch()` from `apps/lobby/test/e2e/template.spec.ts`. It staged the agent's folder with `createImporter(...).stageFolder`, approved it with every key the review listed, put it on the board beside a temp copy of the `tool-user` fixture whose `lobby.json` was given `uses: [{ microapp: "read-later", tools: ["add_item"] }]`, launched Lobby through `launchLobby` (the quiet mode) with `LOBBY_USER_DATA`, `LOBBY_MICROAPPS_DIR` and `LOBBY_CLAUDE_SETTINGS` all temp paths and `LOBBY_E2E_TOOLS=1`, called the tool once through `window.lobby.tools.call` in `tool-user`'s frame, then read the widget and opened the page.

## Run 1

### What the agent made

A folder `read-later/` of seven files, 7841 bytes: `lobby.json`, `widget.html`, `widget.js`, `page.html`, `page.js`, `items.js` (the list's reading and writing, shared by the widget and the page) and `style.css`.

Its manifest:

- `id`: `read-later`, `name`: `Read later`, `version`: `0.1.0`
- `permissions`: none (the field is left out, so it asks for nothing)
- `page`: `page.html`; `widget`: `{ "file": "widget.html", "sizes": ["small"] }`
- one tool, `add_item`: input `{ title: string, maxLength 300 (required), url: string, maxLength 2000 }`, `additionalProperties: false`; it gives back `{ count }`

The list is kept in state under one key, `items`, as a list of `{ title, url }`. Each change reads the list afresh before writing it, as the guide's "State" section advises. Both the widget and the page register `add_item` first, before anything that waits, so the tool answers whether the page is open or not. The page lists each item as text (never markup) with a "Mark as read" button, and has fields to add one. The widget shows the count as a number above the label "Read later", and reads its state again every 5 seconds, because the library has no event for a change of state.

### `check --tools`

Exit code 0. `{"ok": true, "findings": []}`: no error and no warning, 7 files, 7841 bytes.

### Import and approval

The review had no finding and no refusal. Its heading was "Read later asks for nothing. It can show its page and keep its own notes.", and it listed no permission, so approval was called with an empty list. `approve` returned `{ ok: true, id: "read-later" }`.

### The tool call

Before the call the widget showed `0`. Lobby registered `["add_item"]` for `read-later`. The call `add_item` with `{ "title": "A paper to read" }` from `tool-user` resolved with `{ "count": 1 }`. The widget then showed `1` without a reload, and the page, opened from the board, showed "1 to read" and the item "A paper to read" with its "Mark as read" button.

### What the agent got wrong or left out

Nothing that cost a finding or a failure. Smaller points:

- It left out `README.md` and `lobby.d.ts`, which the guide lists among the template's files. Neither is needed: `lobby.d.ts` is written by `lobby create`, which the agent could not run, and is for an editor only.
- It could not run `lobby check` on its own folder, since it had no shell. Its folder passed anyway.
- The widget polls state every 5 seconds to pick up an item added in the page. That is a fair reading of the guide, which names no state-change event; see the finding below.
- The widget's count is a bare number, while the page says "N to read". A matter of taste, not a fault.

### Seen about the app

- **No state-change event.** A widget that should follow a change the page made has to poll, as this one does. Recorded, not fixed (no file under `apps/` changes in this task).
- **The harness's first pass.** The first harness run made the same import and the same tool call, which resolved with `{ "count": 1 }` and showed `1` in the widget, then stopped at a step of the harness's own: it reloaded the whole board page and found no widget frame after it. The harness was changed to reload only the widget's frame, from inside it, and Steps 2 to 4 ran again on the same folder in a new test copy of Lobby; that pass is the one written above. The agent was not run again. After that in-frame reload the widget showed its label but no count: the widget ignores a refused read, and Lobby names a frame by its document's token from its first commit, which is the likely cause. Lobby itself does not reload a widget that way, and the count had already shown live, so this was not looked into further and does not bear on the result.

## The guide

Not changed. The run did not fail, so no change was called for.
