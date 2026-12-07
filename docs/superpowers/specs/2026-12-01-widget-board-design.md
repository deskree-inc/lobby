# The widget board: design

Written 2026-12-01. Status: **approved by the product owner on 2026-12-01.** The plan is [the widget board plan](../plans/2026-12-01-widget-board.md). It changes sections 6.1 to 6.4 and 6.6 of [the Lobby design](2026-11-25-lobby-design.md), reverses ADR 0015, and changes what ADR 0018's limits measure and restates two of its rules. It re-plans Task 11 of [the stage 1-2 plan](../plans/2026-11-25-lobby-stage-1-2.md) into several tasks, moves the Lobby connector from stage 3 into stage 2, and replaces the MCP library. The product owner agreed on 2026-12-01 that the documents and milestones change with it.

Everything here is the product owner's decision from the conversation of 2026-12-01 unless it is marked **[writer's call]**.

## 1. Intent

Lobby's home screen belongs to the person, not to Lobby. The home screen is a **board of widgets**. People add widgets, remove them and move them around, and they can add widgets of their own. Lobby itself is only the host.

The session glance stops being a fixed part of Lobby's shell. It becomes an ordinary microapp that is added by default and puts a "Needs you" widget on the board.

**The principle behind the numbers (the product owner, 2026-12-01).** Lobby's core must be as light as possible, and without dependencies where that is possible. What a microapp consumes is not limited by Lobby: it is the choice of the person who adds it. What Lobby can offer is a view of what each microapp is using.

**Seamless, inside Lobby, and AI native (the product owner, 2026-12-01).** The default and the main idea is that everything happens inside Lobby and feels like one thing, not like separate apps. And Lobby is AI native: whatever the person can do by clicking, their agent can do for them.

"The core" in this document means what runs when the board is empty and nothing else is open: the main process and the board page. The settings view is Lobby's own code too, but it exists only while the person has it open, so it is not part of what the limit measures (section 3).

## 2. Goals, non-goals and anti-goals

**Goals**

- The home screen is a board. A person can add a widget, remove one and rearrange them, and the arrangement is kept between starts.
- A widget comes from a microapp and is **optional**: a microapp can have a widget, a full page, or both.
- A widget is a **live page**, so it can show anything a web page can.
- Next to the board there is a **microapps view** that lists every installed microapp, with a search box. Clicking a microapp opens its full page.
- The session glance is a microapp with no privilege that another microapp could not ask for.
- The glance is built once, in its final form, inside stage 2.
- The core ships with no runtime dependency beyond Electron (section 6.9).
- The person can see what each running microapp is using (section 6.8).
- A microapp opens inside Lobby by default and does not look like a foreign page (6.1).
- Every action on the board is a named command, and the person's agent can run those commands from this slice on (6.11, 6.12).

**Non-goals for this piece of work**

- Importing a microapp (the three ways to add one), a microapp's own tools, agent tasks that a microapp starts, shared sessions and the command-line tool. They stay in stage 3 and later.
- Searching inside a microapp's own content. Search finds microapps by name and description. **[writer's call]**
- A second widget format that Lobby draws from data. Turned down, see section 4.

**Anti-goals**

- A privileged path through the microapp platform. No check anywhere reads "unless it is the built-in one".
- A widget that can edit a harness's settings, or reach the controls that do.
- An agent that can do more than the person could do by clicking on the board: no command connects a harness, changes a setting or grants a permission.
- A core that grows heavier because of the board. The board's own page must fit the existing limit.
- A limit, a cap or a throttle that Lobby puts on a microapp's memory or processor use.

## 3. Constraints

- **The limits bind the core only.** ADR 0018's limits stay as confirmed (memory within 50 MB of the 382.1 MB baseline, idle processor use under 1 percent, start within 500 ms of the baseline) and are measured with an empty board, no microapp open and settings closed. A widget or an open microapp is outside them. Settings is a second page and costs about 88 MB while it is open; that is reported as a number, not held to the limit. **[writer's call]** The product owner first agreed on 2026-12-01 to raise the memory limit by 120 MB for the board, and then set the principle in section 1, which replaces that: nothing is raised, and microapps are not counted.
- **ADR 0018's rule "one window" is restated:** Lobby has one window of its own. A microapp the person opened outside has a window while it is open, and there is still no hidden window while idle.
- **ADR 0018's rule "a microapp costs nothing while closed" is restated:** a microapp costs nothing unless the person has put its widget on the board or opened its page.
- **What is already merged stays.** The hook endpoint, the state machine, the session store, the hook installer and the connector (plan Tasks 8, 9, 10 and 12) run in the main process and do not change.
- **Rules that already hold still hold:** no real harness settings file is touched without the product owner's go-ahead; a Lobby hook never returns a decision; nothing private in anything committed.
- **The sandbox is the one experiment 2 proved:** a page with `sandbox: true`, context isolation, no Node, a `lobby-app` scheme, a content security policy, and Lobby's library put into the page's world by a preload. Experiment 2 showed only that `connect-src 'none'` blocks `fetch`; the fuller policy this design needs was probed on 2026-12-01 (section 5).

## 4. Approaches

Three choices were laid out, each with the alternatives below.

### What a widget is made of

| | A. A live mini-page | B. A card Lobby draws |
|---|---|---|
| What it is | A small web page from the microapp, running on the board | The microapp sends content and Lobby draws it |
| Can show | Anything | Only what the card format allows |
| Cost | Memory while Lobby is open | Almost none |
| Risk | A stranger's code runs whenever Lobby is open, sandboxed | No stranger's code on the board |

**Picked: A.** It fits "add your own widget" and reuses the microapp format. Its memory cost was measured before it was accepted (section 5). The limit was first raised for it and then, under the principle in section 1, left as it was and made to bind the core only (section 3).

### When it is built

1. **Board first:** pull the whole microapp host forward. Nothing usable for much longer.
2. **Fixed screen now:** build the glance in the shell as first mocked up, then rebuild it as a microapp in stage 3. Usable soonest, built twice.
3. **Thin slice:** build only the board, the sandboxed widget page and one permission. No importing, tools or agent tasks.

**Picked: 3.** The glance is built once and stage 2 still ends with something the stop rule can be judged on.

### How a widget's page is hosted

1. **A separate native view per widget.** Strongest isolation, about 91 MB each, and native views sit on top of the page, so drag previews and menus cannot overlap them.
2. **A sandboxed frame per widget inside one board page.** Ordinary web layout.
3. **Mixed:** widgets are frames on the board, and a microapp's full page is its own view, as stage 3 already plans.

**Picked: 3.** Inside it, one more choice came out of the measurement (section 5): Chromium gives each sandboxed frame its own process when each is served from its own site, and puts them all in one process when they are served from one shared site.

| | One process per microapp | One shared process for all widgets |
|---|---|---|
| Memory | About 91 MB for each microapp with a widget | About 100 MB for the first widget, about 4 MB for each one after |
| What Lobby can show the person | Memory and processor use per microapp | One total for all widgets together |
| Isolation | Each microapp alone in its process | A flaw in the browser engine could let one widget reach another's data |

**Picked: one process per microapp. [writer's call]**, made after the principle in section 1 arrived. The shared process was first chosen to fit a memory limit that no longer applies to microapps, and it would make the per-microapp view of section 6.8 impossible, because the engine reports use per process. With the one widget this slice ships, the two cost the same. Sharing a process stays available as a later saving, since it is only a change to the address widget frames are served from.

## 5. The measurement

A throwaway kit (`experiments/07-widget-board/`, Electron 45.5.0, the method of `scripts/measure-footprint.mjs` with a 60 s idle window) ran a small widget that redraws three session rows every 5 seconds. Memory added on top of the empty window, which measured 369.8 MB and 369.7 MB in the two runs of this kit:

| Widgets | Own process each | All in one shared process |
|---|---|---|
| 1 | +97 MB | +98 MB |
| 3 | +278 MB | +108 MB |
| 6 | +546 MB | +118 MB |

- One process per widget costs about 91 MB. A shared process costs about 100 MB for the first widget and about 4 MB for each one after.
- Putting the board in its own view, beside a separate shell page, costs another 88 MB. So the window's own page is the board.
- The empty window is the core's case, and the board page replaces the shell page that the baseline already counts. The core's cost against the limit is measured in plan Task 16 with an empty board.
- Idle processor use with six widgets was 0.67 to 0.73 percent, against 0.17 percent with none.
- In every variant the widget's origin was opaque or its own, a `fetch` to an outside address was blocked, and the session feed arrived.
- One shared-process run came in low (+36 MB for one widget). All three shared-process runs were repeated and matched the table.
- **Not measured:** how dragging feels, and a widget heavier than three rows of text.

### The isolation probe

A second throwaway script in the same kit (`probe.cjs`) loaded one microapp as a sandboxed frame in a board page, and as a top-level page, under the policy of section 6.3. What it showed on Electron 45.5.0:

| Question | Result |
|---|---|
| Does the page's own stylesheet, image and classic script load in an opaque-origin frame? | Yes |
| Does its own module script, with an import, and a `fetch` of its own file work? | Only when the `lobby-app` scheme is registered with `supportFetchAPI` and `corsEnabled` as well as `standard` and `secure`. With those two, yes |
| Can it run another microapp's script, or `fetch` another microapp's file or an outside address? | No. The policy blocked each |
| Does it have storage? | No. `localStorage` is refused in the frame and in the top-level page |
| Can it navigate its own frame to another microapp? | No, in two ways. Where the board's own policy lists the allowed frame addresses, the engine blocks the navigation before any request, leaving an empty document. Where the board's policy allows it, the main process's `will-frame-navigate` handler fires and stops it |
| What address does a blocked frame report? | **The address it tried to reach**, although its document is empty and runs no script. So a frame's current address cannot be what identifies it |
| Can it create a nested frame? | Yes, a `srcdoc` frame is created in spite of `frame-src 'none'`, and the preload runs in it. No inline script runs there, but the microapp's own script files could |
| Does a top-level page get an opaque origin? | Yes, with `sandbox allow-scripts` in its policy header, and `will-frame-navigate` stops it leaving |
| What stays the same for a widget's frame, and what changes? | The frame's place in the tree (`frameTreeNodeId`) stayed the same through every navigation attempt. The frame's token changed when its document was replaced by the blocked, empty one, and did not change when the main process stopped the navigation. A nested frame got a place and a token of its own |

A third script (`popout.cjs`) moved an open page from one window into a window of its own and back. It stayed the same page in the same process both ways: a variable it had set and text typed into a field were still there. The windows were not shown during the test, so how the move looks was not seen.

Not shown: whether a request filter (`webRequest`) could guard these navigations. The one run that had it on was blocked earlier by the board's policy.

## 6. The design

### 6.1 The window

```
┌──────────────────────────────────────────────┐
│ Lobby                       [Microapps] [⚙︎] │   ← bar: part of the board page
├──────────────────────────────────────────────┤
│ ┌ Needs you ─────────┐ ┌ (another widget) ─┐ │
│ │ repo-a   waiting   │ │                   │ │
│ │ repo-b   your turn │ └───────────────────┘ │
│ └────────────────────┘        [ + Add ]      │
└──────────────────────────────────────────────┘
```

- **The window's own page is the board.** It is an unprivileged page: it is offered only what the board needs (the list of installed microapps, the saved layout, saving a layout, opening a microapp's full page, opening settings, and the usage numbers of 6.8). It has no call that connects, disconnects or reads a harness, and none that changes the task model.
- **One preload script serves the board and every widget frame,** because a window has one preload and it runs in each subframe. It offers the board's calls in the window's main frame and the library in a widget frame. That is a convenience, not the protection: **the main process checks the sending frame on every call.** A board call is accepted only from the window's main frame, and a library call only from a widget frame that Lobby created.
- **Settings is a separate view with its own preload,** opened over the board when the person asks and destroyed when closed. It holds the harness rows (Connect shows the plan text and installs only after the person confirms; Disconnect removes the entries), the "Model for tasks Lobby runs" field and "Opened on N of the last 14 days". Only this view has the `harness:*` and `config:*` calls from plan Task 11.
  *Changed on 2026-12-07 (the product owner, [ADR 0031](../../adr/0031-what-the-settings-view-holds.md)):* settings also holds General (open at login, the menu bar icon, sound, the Dock badge, theme), the privacy actions, the relay's check and the sessions open now, and Updates ([ADR 0032](../../adr/0032-lobby-updates-itself.md)). The Gemini row and a switch for invitation links are not part of it.
- **A microapp opens inside Lobby, and that is always the default** (the product owner, 2026-12-01): its full page is its own view over the board, with a way back. Opening outside is a secondary choice in a menu and never happens by itself.
- **Seamless. [writer's call]** on what that means in practice: a microapp gets Lobby's colours, type and spacing by default (6.10). Around an open microapp there is only a slim header with its name, a way back and the menu; no second title bar and no frame. A widget on the board has the same card as everything else, with nothing that marks it as a separate page. Opening and closing happen in place, in the same window.
- The full page is destroyed when closed. One is open inside Lobby at a time. **[writer's call]**
- **A microapp can also be opened outside,** in a window of its own, and brought back (the product owner, 2026-12-01). "Outside" means a separate window that Lobby still runs: a microapp cannot run in an ordinary browser, because it needs the library Lobby puts in its page. The open page is moved, not reloaded, so it keeps what it was doing (section 5). Any number can be outside at once; each is its own process and the person's choice. The window has Lobby's own title bar with the microapp's name and a way back in, and closing it closes the microapp. **[writer's call]** on those details.
- A full page, inside or outside, is held to the same rules as a widget (6.3): the same policy, with `sandbox allow-scripts` added to it so that its origin is opaque and it has no storage, the same navigation guard, and the same identity rule. **[writer's call]** on the opaque origin: it keeps a widget and a page of the same microapp alike, and the microapp state that stage 3 adds goes through the library, not through the page's own storage.
- **The microapps view** lists installed microapps (icon, name, description), filters as the person types, and opens a microapp's full page on a click. It is part of the board page. In this slice it lists one microapp.

### 6.2 The board

- A grid. Each widget occupies a whole number of cells. A widget's manifest names the sizes it supports from a fixed set (small, medium, large; exact cell counts are the builder's), and the person picks among them. **[writer's call]**
- The person drags a widget by a handle that the board draws, not the widget. The board also draws each widget's frame, title and a menu with Remove and Size. A widget's page cannot move, resize or remove itself or draw outside its frame.
- "Add" lists the widgets of installed microapps that are not on the board.
- The layout (which widgets, where, what size) is saved in Lobby's config folder and restored at start. A saved widget whose microapp is gone is dropped silently.
- **Any widget can be removed, the glance's included.** An empty board says so and points at "Add". **[writer's call]**
- A first start puts the glance's "Needs you" widget on the board.
- The window is resizable and the grid reflows to its width. The size it opens at is the product owner's to choose (section 8).

### 6.3 A widget's page

- Each widget is a frame in the board page with `sandbox="allow-scripts"`, so its origin is opaque and it has no storage.
- **Each microapp has its own site** under the `lobby-app` scheme, so its widget frame runs in a process of its own, apart from the board and from other microapps. Lobby makes the site's name itself from the microapp's identifier, as a single label with no dots, so that two microapps are never grouped as one site.
- The scheme is registered with `standard`, `secure`, `supportFetchAPI` and `corsEnabled`. The last two are what let a microapp with no build step use module scripts and read its own files (section 5).
- **The policy on every response of a microapp** starts from nothing allowed and then allows scripts, styles, images, fonts and `fetch` from that microapp's own site only. Frames, forms and a changed base address are refused. No inline script runs. A per-domain allow-list for outside addresses is stage 3's.
- **The design tokens and fonts (6.10) are served inside each microapp's own site,** at a fixed path Lobby owns, so a microapp can use them without the policy being opened to a shared address. **[writer's call]**
- **Identity.** When a widget's document first loads, the main process records the frame's place in the tree and that document's frame token against the microapp. A library call is answered only when the sending frame has a recorded place **and** its token is the recorded one. Nothing the page says is used, and neither is the address the frame reports. This follows what the probe saw (section 5): a replaced document has a new token, so it is refused, and a nested frame has a place of its own that was never recorded, so it is refused. The task's first test proves this rule against a frame that has tried to leave and against a nested frame.
- **Leaving.** A widget frame that tries to navigate away from its own microapp is stopped by the main process's `will-frame-navigate` handler, and the board's own policy allows frames from installed microapps' sites only. A frame that ends up blocked is treated as dead: its calls are refused and the board can reload it.
- Every permission check is made in the main process.
- A widget runs while the window is open. When the window is hidden, timers in widget frames are throttled by the engine; Lobby adds nothing of its own for this. **[writer's call]**

### 6.4 The manifest, for this slice

`lobby.json` is read for these fields only. Anything else in it is ignored for now and is not an error, so that the stage 3 manifest can be a superset. Exact field names are the builder's, as in the main design.

- Name, identifier, version, description and icon.
- The full page's file, if the microapp has one.
- The widget's file and the sizes it supports, if it has one.
- The permissions it asks for. This slice knows one: **sessions**.

A microapp with neither a page nor a widget is refused.

**Where an installed microapp lives.** The glance ships inside the app and is served from there, read-only, so it updates with Lobby. The list of installed microapps sits behind one small interface in the main process, so that stage 3 can add microapps that were imported into the config folder without changing the board. **[writer's call]**

### 6.5 The sessions permission

A new ordinary permission, with its own switch per microapp like every other (ADR 0016). A microapp that holds it can, through the library:

- **read session status and be told when it changes.** It receives the `SessionRecord` fields: harness, session id, folder, title, origin, status, the waiting tool's name and the time of the last event. Never a tool's input.
- **ask Lobby to copy a session's resume command** to the clipboard. Lobby builds the text (`claude --resume <sessionId>`) from its own record; the page supplies only which session. A widget cannot write anything else to the clipboard. **[writer's call]**

- **read whether each harness is connected:** the harness's name and one of not connected, connected with no event yet, or receiving events. Without this a widget cannot tell "nothing needs you" from "nothing is connected". **[writer's call]**

It cannot change a session, answer an approval, connect or disconnect a harness, or read a harness's settings.

**Grants.** Which permissions each microapp holds is kept in Lobby's config folder and read by every check. A microapp that ships with Lobby is granted what its manifest declares when it is first added, which is this slice's stand-in for approval at import. The settings view lists each installed microapp with a switch for each permission it declares (ADR 0016). Switching the glance's sessions permission off stops its feed at once and its widget says so. There is no other path: with the switch off, the glance gets nothing. **[writer's call]**

Because the feed carries folder paths, titles and tool names, importing someone else's microapp that asks for this permission shows a warning that names what it will see. Importing is stage 3, so that warning is built there. In this slice the only holder is the glance.

Any microapp, with or without the permission, can ask Lobby to **open settings**. That only shows the settings view. **[writer's call]**

### 6.6 The glance microapp

An ordinary microapp folder in this repository, under `microapps/glance/`, added by default. Its manifest asks for the sessions permission. It is held to the same checks as any other.

- **Widget, "Needs you":** the sessions for which `needsYou` is true, waiting ones first. A waiting session shows the tool's name. A desktop session that has sent `Stop` shows as idle. When nothing needs the person it says so. A Claude Code row has "Copy resume command".
- **Full page:** every session with its status, the harness, where it runs and its folder, with stale sessions marked.
- **When no harness is connected** the widget says so and offers a button that opens settings.
- **Labels follow the design system (6.10):** Running, Waiting, Idle, Finished and Stale. An idle session's second line reads "Waiting for your next message".
- **A finished session stays under "Needs you"** until its harness reports something new or it goes stale, as the design system's strip shows it. There is no dismiss. **[writer's call]** If one is wanted later it has to be a library call, because a widget has no storage of its own.

### 6.7 What moves and what stays

| Was in plan Task 11 | Now |
|---|---|
| `NeedsYou.tsx`, `SessionList.tsx` in the shell's renderer | The glance microapp's widget and full page |
| `Settings.tsx` | The settings view, with its own preload |
| `onGlance` on `window.lobby` | The library's sessions call, behind the permission |
| `harness*`, `taskModel`, `setTaskModel`, `openedDays` on `window.lobby` | The settings view's preload only |
| Wiring the main process (config, endpoint, address files, store, snapshot on quit, `recordOpen`) | Unchanged |
| Deleting `skeleton.ts` | Unchanged |
| `docs/mockups/home.html` | Redrawn as the board, approved before building |

Stage 3 keeps the rest of the microapp platform and builds on this slice's host: the manifest grows, importing arrives, and the library gains tools, agent tasks and state.

### 6.8 What each microapp is using

The microapps view shows, for each microapp that is running (a widget on the board, or an open page), its memory and its processor use. **[writer's call]** to build it in this slice: the product owner said Lobby could offer this "if we want to", and it is the person's only way to see what a widget costs now that Lobby sets no limit.

- The numbers come from what Electron already reports per process. Nothing is installed for it. A microapp's widget and its open page are separate processes, and the view shows their sum.
- They are read only while the microapps view is showing, and refreshed while it stays open. Nothing reads them while Lobby is idle, so ADR 0018's "nothing polls" holds.
- Lobby shows the numbers and does nothing else with them: no warning, no cap, no closing a microapp.

### 6.9 Dependencies of the core

Today `apps/lobby` ships three runtime packages: `react` and `react-dom`, used only by the skeleton's screen, and `@modelcontextprotocol/sdk`, used by the approval endpoint that plan Task 12 merged.

- **React goes.** The board page and the settings view are written in plain TypeScript against the page's own DOM. The skeleton screen that uses React is deleted in this work anyway.
- **The glance microapp uses no framework and has no build step.** Its folder holds plain files that are ready to open.
- **Lobby has one small MCP server of its own,** hand-written on Node's own `http`. It serves the approval tool today and the Lobby connector (6.12) in this slice.
- **`@modelcontextprotocol/sdk` goes too** (the product owner, 2026-12-01: replace it if that is possible and doable, confirmed the same day). It is used in one file, `permissions/mcp-endpoint.ts`, to serve the single `approve` tool that a `claude` program started by Lobby asks before it edits a file or runs a command. The library brings 17 packages of its own with it, a web framework among them. The replacement is a small hand-written server on Node's own `http`: it answers `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call` as plain JSON replies, keeps the session id header, and refuses everything else. The address, the per-task token, the host and origin checks and the deny-on-any-error rule stay exactly as they are.
  - It is its own task, separate from the board, because it touches merged code that the security review covered. That review is repeated on it.
  - **It is proven against the real `claude` program before it merges,** with the opt-in live test, because the recorded fixtures only show what Lobby expects, not everything the program sends. If the real program does not accept the hand-written server, the library stays and the product owner is told.
- Electron is the platform and is not counted. Tools used only to build and test (TypeScript, Vite, Vitest, Playwright) are not shipped and are not counted.
- From here on, adding a runtime package to the core needs a decision record.

### 6.10 The look

The design system reached `main` on 2026-12-01 (`design/`: `tokens.json`, the generated `tokens.css` with its `--lobby-*` variables, the fonts, and `system.html`, which shows 32 components and the composed pieces). `stage-1-2` takes `main` in before this work starts.

- The board, the settings view and the glance use the `--lobby-*` variables from `design/tokens.css` and are built to the composed pieces it already defines: window frame, section header, session row, Needs you, status pill, microapp tile and settings row. Nothing gets a colour, size or spacing of its own.
- The token file and the two font families are plain files that ship with the app. They are not packages and add no runtime dependency.
- The pieces' styles live inside `system.html` today, not in a stylesheet an app can load. How they reach the board and the glance (copied out into a stylesheet beside the tokens, or generated) is the builder's, with one rule: one source, not a second copy that can drift.
- The board itself (grid, widget frame, handle, add) has no piece in the design system yet. It is drawn in the mockup from the existing tokens and cards, and the mockup is approved before it is built.
- `design/shell` and its native window module are tooling for viewing the design system. The app does not take the native module: a compiled add-on in the core would be a runtime dependency and needs a decision record first. Electron's own title bar options are used.

### 6.11 Commands

Every action the board offers is a named command in the main process, and the board's buttons and drags call those commands. Nothing on the board changes state any other way. This is what makes the board operable by an agent without a second implementation.

The commands of this slice:

| Command | What it does |
|---|---|
| list microapps | Installed microapps: name, description, whether each has a widget and a page, whether its widget is on the board, whether it is open and where |
| read the board | The widgets on the board, their order and sizes |
| add a widget | Puts an installed microapp's widget on the board, at a size it supports |
| remove a widget | Takes one off the board |
| move or resize a widget | Changes its place or its size |
| open a microapp | Opens its full page inside Lobby, or outside when asked |
| close a microapp | Closes its open page |
| bring Lobby forward | Shows Lobby's window |

Each command checks its own input, returns a plain result or a plain reason for refusing, and is tested without any screen. Names are the builder's.

**What is deliberately not a command:** connecting or disconnecting a harness, changing the task model or any other setting, switching a microapp's permission, installing or removing a microapp, and anything that reads session status. Session status belongs to the glance and is covered by its permission; it reaches an agent only when microapps' own tools arrive in stage 3.

### 6.12 The Lobby connector, moved into this slice

The main design already has it (section 6.5 there): one MCP server named for Lobby, added to each harness's configuration with a once-per-harness permission like the hooks, and removable the same way. It was stage 3. It moves here so that the person's agent can operate the board from the start (the product owner, 2026-12-01).

- **What it offers in this slice:** the commands of 6.11 as tools, and nothing else. A microapp's own tools join it in stage 3, under the rules the main design sets for them.
- **Who can call it:** a session the person runs in their own harness, once they have connected Lobby in settings. A task that Lobby itself starts gets the same tools when plan Task 13 builds that. (Note added with the plan, 2026-12-01: no task builds this in stage 2. It is left for stage 3 and listed in the plan for the product owner to overrule.)
- **The harness still asks.** A tool call from the agent goes through the harness's own permission prompt, as any MCP tool does. Lobby adds no approval of its own for these commands, because none of them can do what the person could not undo with a click. **[writer's call]**
- **The server is Lobby's own small MCP server** (6.9), the same code that serves the approval tool, on the loopback address, with its own secret, and with the same checks on where a request comes from.
- **Settings gets a second switch per harness:** "Let my agent operate Lobby", separate from the hooks, off until the person turns it on. Connecting shows exactly what will be added to the harness's configuration first, keeps a copy, and Disconnect removes it. **[writer's call]** on it being separate: seeing sessions and being operated are different things to agree to.
- **Results are Lobby's own words.** In this slice every name and description a tool returns comes from a microapp that ships with Lobby. From stage 3, text written by a microapp's author is marked as untrusted content, as the main design says.
- **When Lobby is not running** the tools are simply not there. What the person sees in the harness then is recorded by the experiment below.

**An experiment comes first (experiment 8),** because none of this has been seen working for a session started outside Lobby. Experiment 4 showed a loopback MCP server reached by a program that Lobby launched with `--mcp-config`. It did not show a server added to the person's own configuration. The experiment answers, in a temp configuration where the harness allows one and otherwise with the product owner's go-ahead, a backup and a verified restore:

1. Does Claude Code in the terminal, and in the desktop app, load an MCP server from the person's configuration and list Lobby's tools?
2. Which form works and leaks least: an address with a secret in the configuration, or a small command that reads the address from a file only the person can read, as the hooks do?
3. What does the person see in a session when Lobby is closed, and when Lobby starts after the session did?
4. Does a call wait for the harness's permission prompt?

If the desktop app does not load it, the connector covers terminal sessions and the product owner is told, as with experiment 3.

**The rule about real harness files grows.** The file that holds a harness's MCP servers is a real harness settings file like the ones `AGENTS.md` already names. It is never edited without the product owner's go-ahead in chat, a backup, a restore and an empty `diff`, and tests never touch it.

### 6.13 Records that change with it

- A new decision record that supersedes ADR 0015 (the glance is a microapp; the home screen is a board), and one that amends ADR 0018 (the limits bind the core only, microapps are not limited, the restated rule in section 3, and no runtime dependency in the core without a record). Both name the product owner as the decider.
- The main design's sections 6.1 to 6.4 and 6.6, and the architecture document, are brought into step.
- The threat model gains rows for: widget pages that run whenever Lobby is open; a microapp's use of memory and processor being unlimited; the sessions feed; a frame's identity being its address; a widget loading another microapp's files; the board page having no harness calls.
- Plan Task 11 is re-planned, and `scripts/tracking/items.json` with it. Task 16 measures the core with an empty board against the unchanged limits, and reports the glance widget's cost beside it as a number, not a limit.
- The kit in `experiments/07-widget-board/` is committed with a result file, like the other experiments.
- New plan tasks, each with its own issue: the hand-written MCP server that replaces `@modelcontextprotocol/sdk` (6.9), experiment 8 and the Lobby connector (6.12). Task 11 itself is split, at least into the mockup, the microapp host with the board and its commands, the glance microapp, and the settings view. The milestones are updated to match.
- The main design's section 6.5 and its build order (section 8) change: the Lobby connector is in stage 2, with Lobby's own commands as its first tools.
- `AGENTS.md` names the harness's MCP configuration file among the real settings files.
- The threat model also gains rows for: an agent in an outside session operating the board, including one that was steered by text it read; the connector's address and secret; and the connector's entry in a harness's configuration.

## 7. Risks accepted

- **A full board is heavy.** At about 91 MB for each microapp with a widget, six widgets add about 550 MB. Lobby does not limit it; it shows it (6.8). If that turns out to put people off, the shared process of section 4 is the saving to reach for.
- **An agent that was steered by something it read can rearrange the board or open a microapp.** The harness's own prompt stands in front of every call, no command reaches settings, permissions or a harness, and everything a command does can be undone with a click. From stage 3, when imported microapps exist, opening one is running a stranger's page, and this is looked at again then.
- **A stranger's code on the home screen.** Not in this slice, where the only widget is Lobby's own. From stage 3 it runs sandboxed whenever the window is open.
- **The memory numbers come from a three-row widget.** A heavier widget costs more, and that is its author's and the person's business, not Lobby's.

## 8. Still the product owner's to decide

**Where these stand since the approval of 2026-12-01:** point 1 is the first question of plan Task 11. Point 2 was approved with this design, as written here. Point 3: both additions stay in the plan, each where it can be dropped alone (Step 5 of Task 28, and Task 30).

1. **The size the window opens at.** A narrow window that sits beside the harness (about 420 px wide, one column of widgets) or a wide one (about 960 px, three columns). The design system's pieces are shown wide, but that is the design tool's window, not a decision about Lobby's. The grid reflows either way, so this does not block the plan; it is needed before the mockup is drawn.
2. **What a first start weighs.** The limit now describes an empty board, but a first start shows the glance's widget, which Lobby itself put there. That is about 97 MB more, so roughly 480 MB against the 432 MB limit. Under the principle in section 1 that is the glance's cost and the person can remove it, and plan Task 16 reports both numbers. This is named here so that it is approved knowingly, not found later.
3. **How much this slice holds.** The slice chosen was "the board, the sandboxed widget page and one permission". It now holds a good deal more, all of it asked for or agreed on 2026-12-01: a full-page view for a microapp, inside and outside; the microapps view with search; the removal of React; Lobby's own MCP server in place of the library; the named commands; and the Lobby connector with its experiment. It is no longer thin: it is most of what stage 2 has left, and several tasks. The writer's two additions, the permission switches in settings (6.5) and the usage numbers (6.8), can still be left for stage 3 without changing anything else.

Writer's calls most worth a second look: one process per microapp, which reverses the shared process first agreed (section 4); settings not counted against the limit while open (section 3); and no way to dismiss a finished session (6.6).

## 9. Left to the builder

- Field names in the manifest, the library's call names and the IPC channel names.
- Cell sizes, the grid's implementation and how a drag is drawn.
- Where the layout file lives inside the config folder and its shape.
- How the board page's plain TypeScript is organised, and how its end-to-end tests drive it.
- Tests, written first, including one for each isolation claim in 6.3 and 6.5.
