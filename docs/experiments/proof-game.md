Result: PASS
check --tools: ok, exit 0, no finding
Relay-only: both players saw each other move, 6 of 6 moves; direct (path "direct" on both): the same, 6 of 6
The guide was fixed in a commit of its own, for all 19 notes; 3 of them are also open points

# The proof game: a game made from the guide alone, played in two Lobbys

**Question (Task 104 of the stage 4 plan):** can an agent given only `docs/microapps/guide.md` write an original shared-session game that passes `check --tools`, and can two Lobbys on one machine play it and see each other move? What did the guide get wrong?

## How Step 1 was run

On 2026-12-09, by the product owner's own agent, not by the factory. The agent was given only `docs/microapps/guide.md` and one paragraph describing an original two-player grid game. It worked in a folder made by `lobby create`, walled off from the repository. Its notes say it was also given a two-line `bin/lobby` wrapper that runs the command-line tool from a Lobby checkout elsewhere, which it did not open. While it worked it kept notes on every place the guide misled it, was unclear or left something out; those notes are the 19 entries below. Neither the paragraph, the prompt nor any transcript is kept here, and the notes themselves are not committed.

The game is committed as the agent wrote it, byte for byte, in `examples/proof-game/` (12 files). Nothing in it was fixed.

## What the game is

Glimmer Run (`id` `proof-game`) is a two-player race on a 14 by 10 grid. Each player steers a token with the arrow keys, and whoever reaches a glimmer first takes it and scores a point; when the last of the five glimmers is taken, a new round scatters five more. `host.js` holds the whole game: the grid, the two seats, the glimmers and the scores. A page sends `{ t: "step", direction }` reliably, and `host.js` checks the step, moves the token and sends the full state reliably to `"all"`. A third person and anyone after watches; the longest-waiting watcher takes a seat that comes free. The manifest sets `sharedSessions`, has a page and a `small` widget showing the scores, and lists two tools, `get_scores` and `move_token`. The page and the widget share `client.js`, which checks each state message and keeps the latest.

## The check

The app built with `pnpm --filter lobby exec electron-vite build`, then, from the worktree root, with `LOBBY_USER_DATA` and `LOBBY_CLAUDE_SETTINGS` set to new temp paths:

```
pnpm --filter lobby cli check "$PWD/examples/proof-game" --tools
```

Its full output, with the checkout's own path written as `<checkout>`:

```

> lobby@0.1.0 cli <checkout>/apps/lobby
> pnpm run --silent build:cli && node out/cli/lobby.mjs check <checkout>/examples/proof-game --tools

(!) Your Vite config uses features that are unsupported by `configLoader: 'native'`, which is planned to become the default in a future major version of Vite:
  - ESM syntax in a file loaded as CommonJS (vite.cli.config.ts:1:1). Use a `.mjs` extension or set `"type": "module"` in the closest package.json
Set `VITE_CONFIG_NATIVE_IGNORE_WARNING=true` to suppress this warning.
ok
```

Exit code: 0. `ok` with no finding. The lines before `ok` are pnpm's and Vite's, from building the command-line tool.

The first run of the same command in the factory's fresh checkout hit what the agent's first note describes: it printed `lobby: the app or Electron is missing. Build it with: pnpm --filter lobby exec electron-vite build` and exited 1, with the app already built, because `pnpm install` had not run Electron's install script, so `apps/lobby/node_modules/electron` held no `dist` folder. After `node install.js` in that folder, the run above printed `ok`.

The three `check` failures the agent's notes list:

1. `check proof-game --tools` printed `lobby: the app or Electron is missing...` and exited 1, with neither `ok` nor `not ok`, twice: before the app was built, and again once it was built but Electron's program was still missing from that checkout. After both were done, it printed `ok`. Note 1 below.
2. Plain `check` never failed: zero findings on the template and at every step.
3. A deliberate negative control: a copy with `get_scores` renamed to `get_scorez` in its manifest only gave `tool-not-registered`, `tool-not-listed` and `not ok`, which showed the hidden load ran the module scripts and their `import` of `client.js`. The copy was deleted.

## What the guide got wrong

Each entry: (a) the sentence of the guide, quoted as it stood before this task, or what was missing; (b) what the agent did; (c) what the guide says now, or "Open point" with what Lobby does today. Every fix is in the commit `docs: fix the guide where the proof game's agent was misled`, which changes `docs/microapps/guide.md` and its mirror `docs/microapps/skill/SKILL.md` and nothing else.

1. **What `--tools` needs, and what it does when that is missing.**
   - (a) The guide said:

     > It needs the app built first: `pnpm --filter lobby exec electron-vite build`.

     > `check` exits 0 when the folder is ok, 1 when it is not, and 2 on a usage error.

     Missing: that Electron's own program must be in the checkout too, and what `check` does when it cannot run the page check.
   - (b) It reported the failure and built nothing outside its folder. Exit 1 read as "folder not ok", though no verdict was printed.
   - (c) Fixed, and an open point. The guide now says:

     > It also needs Electron's own program in the checkout, under `apps/lobby/node_modules/electron/dist`; when pnpm skipped Electron's install script, `node install.js` in `apps/lobby/node_modules/electron` fetches it.

     > With `--tools`, when the page check cannot run, `check` writes one line to stderr, prints neither `ok` nor `not ok` (and no JSON with `--json`), and exits 1. The folder was not checked, so this 1 does not mean the folder is not ok.

     Open point: the tool gives this third outcome the same exit code as "not ok" (`runCheckMode` in `apps/lobby/src/cli/lobby.ts` returns 1).

2. **`SharedNow` lacks `path`.**
   - (a) The guide said:

     > A `SharedNow` is `{ role, you, state, people }`

     The agent also found that `lobby.d.ts`'s `ServerStart` has a `"self"` reason the guide's `servers.start` list lacks, and that it declares `HarnessStatus`, `SharedSessionSettings`, `InvitationRead` and `SharedSessionEntry`, which the guide never names.
   - (b) It did not use `path`.
   - (c) Fixed:

     > A `SharedNow` is `{ role, you, state, people, path }`

     > and `path` is `"direct"` once this end's messages go straight to the other end (for the host, to every guest) and `"relay"` otherwise.

     > `self` (with `replace`, what holds the port is Lobby's own, which is never stopped)

     > It also declares a few types of Lobby's own views (`HarnessStatus`, `SharedSessionSettings`, `InvitationRead`, `SharedSessionEntry` and the types they use), which no call of `window.lobby` gives a microapp.

     `onChange` now also says it fires when `path` changes.

3. **Is a widget a participant, and where do `shared.onMessage` and `shared.onChange` reach?**
   - (a) The guide said:

     > Every page in the session, the host's own included, sends its messages to `host.js`, and `host.js` decides what everyone is told.

     Missing: whether one Lobby's widget and page are one participant or two, and which views hear `host.send`.
   - (b) It assumed one Lobby is one participant and both views hear its messages. Both views send `{ t: "ask" }` and draw what arrives.
   - (c) Fixed. A session is kept per microapp in each Lobby (`byMicroapp` in `apps/lobby/src/main/sessions/service.ts`), and its messages go to the board's widget frames and the open full pages (`toPages` in `apps/lobby/src/main/host/library.ts`). The guide now says:

     > **A participant is one Lobby.** The microapp's widget and its full page on one Mac are the same participant, with the same `you`: each sends with that number as `from`, and `host.send` to that number, or to `"all"`, reaches both of them, whichever are open.

     > `shared.onMessage` and `shared.onChange` reach the microapp's widget on the board and its open full page, never the page loaded unseen for a tool call

4. **Shared calls in the page loaded unseen for a tool call.**
   - (a) The guide said:

     > In the page loaded unseen for a tool call it rejects with `This call is not allowed from this page.`

     Said of `open` only. Missing: whether `current`, `send` and `onMessage` work there, and whether that page hears `host.js` in time.
   - (b) `get_scores` and `move_token` call `current()` and send `{ t: "ask" }`, then wait at most 3 s for a reply and answer "host did not answer" when none comes.
   - (c) Fixed. The unseen page is not among the frames `toPages` sends to (`widgets` in `apps/lobby/src/main/index.ts` lists the board's frames, the open full pages and the host pages), so it never hears the session. The guide now says:

     > there `current` and `send` work, `open` rejects, and the two listeners are never called. So a tool served from that unseen page hears nothing back from `host.js`.

     and "Where a tool runs" adds `window.lobby.shared.onMessage` and `window.lobby.shared.onChange` to what does not reach that page. For the game this means its two tools hear the session only while its widget is on the board or its page is open. Called with neither, `get_scores` waits its 3 s and answers that the game's host did not answer in time, and `move_token` waits 3 s, still sends its steps, which `host.js` takes, then waits 3 s more and answers the same way. That was read from the code, not played; the game is left as it is.

5. **Does `onJoin` fire for the host?**
   - (a) The guide said:

     > Calls `cb({ participant, name })` when someone joins.

     > // The people already here, the host among them.
   - (b) `host.js` seats participant 0 at its top level, seats anyone unknown on their first message, and also reads `people()`.
   - (c) Fixed. The host is put in the session's people when it opens, and `host.js` hears only `joined` events for guests (`hostReads` and `watchHost`). The guide now says:

     > It never fires for the host, participant 0, who is in `people()` from the moment `host.js` starts.

6. **The order in which `host.js` hears messages.**
   - (a) Missing: that `host.js` handles messages one at a time, in arrival order.
   - (b) It assumed so: the first accepted step onto a glimmer takes it.
   - (c) Fixed. Reliable messages are opened in counter order per sender (`opened` in `service.ts`). The guide now says:

     > It is one page with one thread, so its listeners run one at a time, each to its end (or to its first `await`) before the next. Reliable messages from one participant reach it in the order they were sent, and messages from different participants in the order the host's Lobby received them.

7. **"Too many" unacknowledged messages has no number.**
   - (a) The guide said:

     > While too many wait unacknowledged, a reliable send is refused with `The session is waiting for the other side.`

     Also unclear: whether a `host.send("all", …)` counts once or once per guest against the 200 a second.
   - (b) It capped each player at 10 steps a second in the page, kept a 40 ms gap in `host.js`, and sent one reliable full state per accepted step.
   - (c) Fixed, from `MAX_KEPT` (512), `MAX_KEPT_BYTES` (4 MiB) and `fromHost` and `fromPage` in `service.ts`. The guide now says:

     > Lobby keeps reliable messages until they are acknowledged: for each receiver, at most 512 of them, or 4 MiB.

     > The count is for the participant's Lobby, so a widget and a page of one Lobby share it, and `host.js` has its own 200; a `host.send` to `"all"` counts once.

8. **"Moving smoothly" does not fit a contested pickup.**
   - (a) The guide said:

     > In a game where each player sees the others move, send positions fast at a steady rate

     Missing: where authority sits when two players contest something.
   - (b) Steps are reliable and `host.js` sends the whole state reliably; the page still eases each token toward its last known cell.
   - (c) Fixed:

     > This is for movement nobody contests. When players can reach for the same thing (a pickup, a cell, a turn), each action must arrive and one place must decide: send each action reliably, let `host.js` apply it and tell everyone the result reliably, as the shared counter does.

9. **No way to cap the number of players.**
   - (a) The guide said:

     > `host.remove` takes a guest out, but they still hold the invitation and can come back.

     Missing: a way to refuse a join or limit a session's size.
   - (b) A third joiner and anyone after watches; the longest-waiting watcher takes a seat that comes free.
   - (c) Open point. The guide now says what happens today, from `MAX_PEOPLE` in `service.ts`:

     > A session holds at most 256 people, the host included. In this version nothing lets a microapp cap that lower or refuse a join: anyone with the invitation comes in.

10. **Where the host gets the invitation.**
    - (a) The guide said:

      > The host gives a guest an invitation, and the guest joins in Lobby with it, under a name they choose.
    - (b) The page says "Open one, then invite someone from Lobby.", a guess at the interface.
    - (c) Fixed, from the board's session row (`drawSessions`, `openSessionRow` and `copyInvitation` in `apps/lobby/src/renderer/board/board.ts`) and the settings view's `Join a session`:

      > Clicking it opens a row in place of the tabs with who is here, `Copy invitation` and `End session`; `Copy invitation` puts the invitation on the clipboard, and the host sends it to the guest themselves.

      > The guest pastes it in Lobby's settings, under `Shared sessions`, at `Join a session`.

11. **The design tokens are not listed.**
    - (a) The guide said:

      > `/_lobby/tokens.css`: the design tokens, as CSS variables named `--lobby-*` (for example `--lobby-color-bg`, `--lobby-color-text`, `--lobby-font-ui`, `--lobby-space-8`, `--lobby-text-13`), with light and dark values.

      Missing: the rest of the list, and how light or dark is chosen.
    - (b) It used only the five names given, each with a fallback, defined its own token colours as mid tones, and set `color-scheme: light dark`.
    - (c) Fixed, from `design/tokens.css`:

      > The file is the full list; open it to see every name.

      > The colours are the dark ones unless the page's `prefers-color-scheme` is `light`; `data-theme="light"` or `data-theme="dark"` on the page's `<html>` fixes one.

12. **`components.css`: link it or not, and the 404.**
    - (a) The guide said:

      > In this version it answers 404, because that file does not exist yet. Link it as the template does, but make the page look right with `/_lobby/tokens.css` alone.

      The template links it; the shared counter does not. This sentence was also stale: `apps/lobby/src/main/host/scheme.ts` serves `components.css` from `design/`, and `design/components.css` exists.
    - (b) It linked it, as the section says.
    - (c) Fixed:

      > `/_lobby/components.css`: Lobby's component styles, the classes Lobby's own pages use (such as `.c-btn`), each value taken from `tokens.css`. Link it when you use its classes, as the template does. A page that uses none of them, such as the shared counter below, needs only `/_lobby/tokens.css`.

13. **Widget sizes have no dimensions.**
    - (a) The guide said:

      > The person picks the size on the board, so a widget should look right at every size it lists.
    - (b) It listed only `small` and made the widget fluid, with names cut short with an ellipsis.
    - (c) Fixed, from `apps/lobby/src/shared/board-places.ts` and `apps/lobby/src/renderer/board/board.css`, and measured in the play below:

      > The board is a grid of square cells of 152 px with 12 px between them: `small` is one cell, 152 by 152 px, `medium` two side by side, 316 by 152 px, and `large` two by two, 316 by 316 px.

14. **Can a module import a sibling file?**
    - (a) The guide said:

      > A script may be a module (`<script type="module" src="page.js">`).

      Missing: whether a module may `import` another file of the folder, and how that fits "register every tool at the top of the script, before any `await`".
    - (b) It put the shared client in `client.js`, imported it from `page.js` and `widget.js`, registered the tools on the first lines after the import, and kept `client.js` free of top-level `await`. `check --tools` showed this works.
    - (c) Fixed:

      > A module may `import` other files of the folder by a relative path (`import { askGame } from "./client.js"`). The files it imports run before its own first line, so keep their top level free of `await`: a tool registered at the top of the script is registered only once they have run.

15. **Styles set from script, and the canvas.**
    - (a) The guide said:

      > There is no inline `<script>`, no `onclick=` or other inline handler, no `style` attribute in markup and no `<style>` block, and no script, style or font from a CDN.

      Missing: whether styles set from script are allowed, and whether `<canvas>` is.
    - (b) It set no style from script, using classes and a canvas, and assumed canvas drawing is allowed.
    - (c) Fixed. The page's policy (`policyFor` in `apps/lobby/src/main/host/scheme.ts`) gives `style-src` only the microapp's own site, with no `'unsafe-inline'`. In the play below, in the game's own page inside Lobby, `element.style.color = "rgb(1, 2, 3)"` gave that computed colour, `setAttribute("style", "color: rgb(4, 5, 6)")` left the inherited colour (`rgb(12, 12, 12)`), and the game's canvas held 1,290,240 painted pixels. The guide now says:

      > A style set from script through an element's `style` property (`element.style.color = ...`) applies; one set as an attribute (`setAttribute("style", ...)`) is refused like one in markup. Drawing on a `<canvas>` works.

16. **Keyboard input in a page.**
    - (a) Missing: whether arrow keys reach a microapp's page, whether Lobby takes some keys first, and how focus gets into the page's frame.
    - (b) It listened for `keydown` on the document, made the canvas focusable and focused it on click, and told the player to click the map first.
    - (c) Fixed, from Lobby's menus (`setApplicationMenu` in `apps/lobby/src/main/host/surfaces.ts`) and the play below, where arrow keys pressed after a click on the map reached the game:

      > **Keys go to the frame that has focus**, as in a browser: the widget or the page hears `keydown` once the person has clicked in it.

      > Lobby's menus keep their ⌘ shortcuts, such as ⌘R to reload; arrow keys, letters and the other keys reach the page.

17. **A tool that takes no input.**
    - (a) The guide said:

      > `properties` (required)

      Missing: whether it may be empty, and what `execute` gets then.
    - (b) `"properties": {}`, which `check` accepted. `get_scores` ignores its input.
    - (c) Fixed, from `parseSchema` and `validateInput` in `apps/lobby/src/main/microapps/schema.ts` and `apps/lobby/src/main/mcp/server.ts`, which turns missing arguments into `{}`:

      > `properties` (required, and may be `{}`)

      > That input is always a plain object: an agent's call that gives no arguments reaches `execute` as `{}`, and an input that is not an object is refused before `execute` runs.

18. **What `check --json` prints.**
    - (a) The guide said:

      > With `--json` it prints one line of JSON instead: `ok`, `findings`, `files`, `bytes` and the manifest as read.

      The manifest as read has `permissions`, `declared` and `dir`, which the guide does not describe, and `permissions` was empty though the game declares `shared-sessions`.
    - (b) It used only `ok` and `findings`.
    - (c) Fixed. This was wording, not a fault: in `apps/lobby/src/main/microapps/manifest.ts`, `permissions` only ever holds `"sessions"`, `declared` holds the rest with `shared-sessions` last, and `dir` is the folder. The guide now says:

      > In `microapp`, `permissions` holds only `"sessions"`, when the manifest asks for it; `declared` holds every other permission the manifest asks for, in its order, with `shared-sessions` last, and is left out when there is none; and `dir` is the folder's absolute path. Neither list says what is granted: `check` grants nothing.

      The game's own `--json` report has `"permissions":[]` and `"declared":["shared-sessions"]`.

19. **The `lobby` command outside a checkout.**
    - (a) The guide said:

      > From a checkout of the Lobby repository they run as `pnpm --filter lobby cli create ...` and `pnpm --filter lobby cli check ...`.

      Missing: how the `lobby` command is installed or run otherwise.
    - (b) It used the `bin/lobby` it was given.
    - (c) Open point. Lobby's settings can install a `lobby` command (`apps/lobby/src/main/launcher.ts`), but it runs `apps/lobby/out/cli/lobby.mjs` of the Lobby it was installed from, and a packaged Lobby does not hold that file (`apps/lobby/scripts/package.mjs` copies `out/main`, `out/preload` and `out/renderer` only). The guide now says:

      > As `lobby` itself, the person installs the command from Lobby's settings: `General`, then `Terminal`, then `Install` beside `Command-line tool`.

      > In this version that build is only in a checkout, at `apps/lobby/out/cli/lobby.mjs`, made by any `pnpm --filter lobby cli` command; a packaged Lobby does not hold it.

## Open points

These are about what the tool or Lobby does, not the guide's words. The guide now describes each as it is; none was changed here.

- **Note 1:** `check --tools` exits 1 both when the folder is not ok and when the page check could not run at all (app or Electron missing, no temp folder, no result, past 30 s), so a script cannot tell "not checked" from "not ok" by the exit code.
- **Note 9:** nothing lets a microapp cap a session's size below 256 or refuse a join; `host.remove` lets the guest straight back.
- **Note 19:** there is no `lobby` command outside a checkout: the one settings installs runs a checkout's command-line build, which a packaged Lobby does not ship. *Closed 2026-12-26: every package holds the tool, and the installed command works on macOS, Linux and Windows with no Node ([0100](../adr/0100-the-lobby-command-ships-with-lobby.md)).*
- **Note 4, for the game:** with neither its widget on the board nor its page open, Glimmer Run's tools cannot hear `host.js`: `get_scores` answers after 3 s that the game's host did not answer in time, and `move_token` sends its steps but cannot report where the token ended. A fault of the game's design given what Lobby does, recorded and not repaired.

## The play

Run on 2026-12-09 by the factory builder, unattended, from `apps/lobby/`, with the relay's release build and the app built by `pnpm --filter lobby exec electron-vite build`.

- **Machine:** MacBook Pro, Model Identifier Mac14,10, Chip Apple M2 Pro, 12 cores (8 performance and 4 efficiency), Memory 16 GB (from `system_profiler SPHardwareDataType`), macOS 26.5.2, build 25F84 (from `sw_vers`). Other factory jobs were working on the same machine; the one-minute load average from `uptime` was 8.38 just before the run and 15.73 just after it.
- **The harness:** a throwaway Playwright spec, `apps/lobby/test/e2e/proof-game-play.spec.ts`, deleted before the commit. It imports `BIN`, `LOADED`, `hook`, `inSettings`, `passThrough`, `settingsView` and `startRelay` from `apps/lobby/test/e2e/two-lobbys.ts` and copies `launch()`, `openPage()` and `inHost()` from it, with `proof-game` in place of `session-probe`. `two-lobbys.ts` and `sessions.spec.ts` were not changed. It ran under the factory's shared end-to-end lock, so no other job's Lobby windows were open.
- **The relay:** the real relay from `LOBBY_RELAY_BIN`, on a free port of 127.0.0.1, behind the helper's pass-through, also on 127.0.0.1. Nothing outside the machine was contacted.
- **The two Lobbys:** each launched through `launchLobby` in the test-only quiet mode, with its own temp `LOBBY_USER_DATA`, `LOBBY_MICROAPPS_DIR` (a copy of `apps/lobby/test/fixtures/microapps` without `session-probe`), `LOBBY_CLAUDE_SETTINGS` and `HOME`, and `sessions.json` written as `{ relay, discovery: "", name, relayOnly }`, named `Host` and `Guest`.
- **The host:** `proof-game` copied from `examples/proof-game/` into its microapps folder, with `shared-sessions` on in its `grants.json` and its widget on the board at `small`. Its page opened through the board's `open_microapp`; the test clicked the game's own `Open a game` button, which opened the session.
- **The guest:** without the game. It joined from its settings view with the host's invitation (read through the main process's test hook), was offered `proof-game` through the normal review (`source` `session`, one ask: `shared-sessions`, `strong`, starting off), approved it with `shared-sessions`, joined again (`{ ok: true }`) and opened the game's page.
- **Moving:** each move is a click on the game's map (`.map`, which then held focus) and one real arrow-key press through Playwright's keyboard in that page. The key is the first of up, down, left or right that keeps the token on the grid and off the other token. The test watched the other side's `window.lobby.shared.onMessage`, through a listener it added as `listenIn` does, for a `t: "state"` message placing the mover's token on the new cell. Before each move the test sent `{ t: "ask" }` through the watching page's own `window.lobby.shared.send`, as the game's page does when it joins, so the watching side's last state was the board before the move. A listener the test added in the host page that runs `host.js` recorded what `host.js` heard.
- **Two runs,** each with a fresh relay and fresh apps: **relay-only**, with relay-only on in both Lobbys; and **direct**, with relay-only off in both and the guest joining with `sawAddressNotice: true`. In the direct run the test waited until both `current().path` read `"direct"` before the first move.

### What was seen

Both runs: three moves by each player, alternating, all seen on the other side. The guest's participant number is 2. No one in the session held 1; the guest's Lobby had connected once before its join, to fetch the game from the host (`fetchFolder` in `apps/lobby/src/main/sessions/service.ts`), which is the likely holder.

**Relay-only.** `current()` after the join, and the same at the end:

- host: `{ role: "host", you: 0, state: "live", people: [{ participant: 0, name: "Host" }, { participant: 2, name: "Guest" }], path: "relay" }`
- guest: `{ role: "guest", you: 2, state: "live", people: [{ participant: 0, name: "Host" }, { participant: 2, name: "Guest" }], path: "relay" }`

| Move | Key | Before, as the other side saw it | After, as the other side saw it | From the press to the other side's state |
|---|---|---|---|---|
| Host, seen by the guest | ArrowUp | (1, 1) | (1, 0) | 8 ms |
| Guest, seen by the host | ArrowUp | (12, 8) | (12, 7) | 32 ms |
| Host, seen by the guest | ArrowDown | (1, 0) | (1, 1) | 20 ms |
| Guest, seen by the host | ArrowUp | (12, 7) | (12, 6) | 21 ms |
| Host, seen by the guest | ArrowUp | (1, 1) | (1, 0) | 11 ms |
| Guest, seen by the host | ArrowUp | (12, 6) | (12, 5) | 6 ms |

**Direct.** `current()` after the join, and the same at the end:

- host: `{ role: "host", you: 0, state: "live", people: [{ participant: 0, name: "Host" }, { participant: 2, name: "Guest" }], path: "direct" }`
- guest: `{ role: "guest", you: 2, state: "live", people: [{ participant: 0, name: "Host" }, { participant: 2, name: "Guest" }], path: "direct" }`

| Move | Key | Before, as the other side saw it | After, as the other side saw it | From the press to the other side's state |
|---|---|---|---|---|
| Host, seen by the guest | ArrowUp | (1, 1) | (1, 0) | 13 ms |
| Guest, seen by the host | ArrowUp | (12, 8) | (12, 7) | 8 ms |
| Host, seen by the guest | ArrowDown | (1, 0) | (1, 1) | 29 ms |
| Guest, seen by the host | ArrowUp | (12, 7) | (12, 6) | 16 ms |
| Host, seen by the guest | ArrowUp | (1, 1) | (1, 0) | 11 ms |
| Guest, seen by the host | ArrowUp | (12, 6) | (12, 5) | 9 ms |

Cells are (column, row) from the top left of the 14 by 10 grid. In every move `host.js` heard exactly one `{ t: "step", direction }` from the mover (participant 0 or 2), and the mover's page heard the key on its document with the map focused.

In both runs, at the end:

- **The score lists** read `Host (you)0`, `Guest0` on the host's page and `Host0`, `Guest (you)0` on the guest's: no glimmer was taken, since no move landed on one.
- **The host's widget** on the board read `Glimmer Run Host (you)0Guest0 5 glimmers left. Open the map`: it heard the same session as the host's page, while `people` still listed two, so the widget and the page were one participant (note 3). Its frame was 150 by 150 px (note 13).
- **In the host's page:** `element.style.color` set from script applied, `setAttribute("style", …)` did not and logged a policy error, the game's canvas held 1,290,240 painted pixels, and `/_lobby/components.css` and `/_lobby/tokens.css` both answered 200 (notes 15 and 12).

Nothing failed in the game or in Lobby.

### The harness's earlier passes

The run above is the fourth. The first three ran the same flow and found faults of the spec, not of the game:

1. **First pass** (two moves by the host, one by the guest): both runs showed the first host move and the guest's move on the other side, with `path` `"relay"` and `"direct"` as above. The host's second press seemed lost: its page heard the key, but no state came in 10 s. As the spec asks, the step was then sent through the page's own `window.lobby.shared.send({ t: "step", direction: "down" })`, and the token moved from (1, 0) to (1, 1) on the guest's side.
2. **Second pass**, with a listener in the host page that runs `host.js`: in the relay-only run the spec looked for that page before it was there and stopped (a fault of the spec: `current()` already answers while `host.js` is starting). In the direct run, one of six presses was again heard by the page and never reached `host.js`.
3. **Third pass:** the relay-only and direct runs each lost one of six presses, again heard by the page and never sent.

**The cause** was the spec's timing. Its moves followed each other within about 40 to 90 ms, and the game's page takes at most one step every 100 ms (`STEP_EVERY_MS` in `page.js`), so a player's second press came too soon after their first and the page dropped it, as designed. The fourth pass waits 250 ms before each press, and every press then reached `host.js` and the other side. The game was not changed.

## The verdict

PASS. `check --tools` printed `ok`, and in both the relay-only run and the direct run each player saw every move of the other: 12 of 12 moves made with real arrow keys, each seen within 32 ms.
