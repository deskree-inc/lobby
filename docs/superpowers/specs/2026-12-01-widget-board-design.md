# The widget board: design

Written 2026-12-01. Status: **draft, waiting for the product owner's approval.** It changes sections 6.1 to 6.4 and 6.6 of [the Lobby design](2026-11-25-lobby-design.md), reverses ADR 0015 and changes one number and one rule in ADR 0018. It re-plans Task 11 of [the stage 1-2 plan](../plans/2026-11-25-lobby-stage-1-2.md).

Everything here is the product owner's decision from the conversation of 2026-12-01 unless it is marked **[writer's call]**.

## 1. Intent

Lobby's home screen belongs to the person, not to Lobby. The home screen is a **board of widgets**. People add widgets, remove them and move them around, and they can add widgets of their own. Lobby itself is only the host.

The session glance stops being a fixed part of Lobby's shell. It becomes an ordinary microapp that is added by default and puts a "Needs you" widget on the board.

**The principle behind the numbers (the product owner, 2026-12-01).** Lobby's core must be as light as possible, and without dependencies where that is possible. What a microapp consumes is not limited by Lobby: it is the choice of the person who adds it. What Lobby can offer is a view of what each microapp is using.

"The core" in this document means everything that runs when the board is empty and no microapp is open: the main process, the board page, and the settings view while it is open.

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

**Non-goals for this piece of work**

- Importing a microapp (the three ways to add one), tools, agent tasks, shared sessions and the command-line tool. They stay in stage 3 and later.
- Searching inside a microapp's own content. Search finds microapps by name and description. **[writer's call]**
- A second widget format that Lobby draws from data. Turned down, see section 4.

**Anti-goals**

- A privileged path through the microapp platform. No check anywhere reads "unless it is the built-in one".
- A widget that can edit a harness's settings, or reach the controls that do.
- A core that grows heavier because of the board. The board's own page must fit the existing limit.
- A limit, a cap or a throttle that Lobby puts on a microapp's memory or processor use.

## 3. Constraints

- **The limits bind the core only.** ADR 0018's limits stay as confirmed (memory within 50 MB of the 382.1 MB baseline, idle processor use under 1 percent, start within 500 ms of the baseline) and are measured with an empty board and no microapp open. A widget or an open microapp is outside them. The product owner first agreed on 2026-12-01 to raise the memory limit by 120 MB for the board, and then set the principle in section 1, which replaces that: nothing is raised, and microapps are not counted.
- **ADR 0018's rule "a microapp costs nothing while closed" is restated:** a microapp costs nothing unless the person has put its widget on the board or opened its page.
- **What is already merged stays.** The hook endpoint, the state machine, the session store, the hook installer and the connector (plan Tasks 8, 9, 10 and 12) run in the main process and do not change.
- **Rules that already hold still hold:** no real harness settings file is touched without the product owner's go-ahead; a Lobby hook never returns a decision; nothing private in anything committed.
- **The sandbox is the one experiment 2 proved:** a page with `sandbox: true`, context isolation, no Node, a `lobby-app` scheme, a content security policy that blocks network access, and Lobby's library put into the page's world by a preload.

## 4. Approaches

Three choices were laid out, each with the alternatives below.

### What a widget is made of

| | A. A live mini-page | B. A card Lobby draws |
|---|---|---|
| What it is | A small web page from the microapp, running on the board | The microapp sends content and Lobby draws it |
| Can show | Anything | Only what the card format allows |
| Cost | Memory while Lobby is open | Almost none |
| Risk | A stranger's code runs whenever Lobby is open, sandboxed | No stranger's code on the board |

**Picked: A.** It fits "add your own widget" and reuses the microapp format. Its memory cost was measured before it was accepted (section 5), and the limit was raised for it.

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

- **The window's own page is the board.** It is an unprivileged page: its preload offers only what the board needs (the list of installed microapps, the saved layout, saving a layout, opening a microapp's full page, opening settings). It has no call that connects, disconnects or reads a harness, and none that changes the task model.
- **Settings is a separate view with its own preload,** opened over the board when the person asks and destroyed when closed. It holds the harness rows (Connect shows the plan text and installs only after the person confirms; Disconnect removes the entries), the "Model for tasks Lobby runs" field and "Opened on N of the last 14 days". Only this view has the `harness:*` and `config:*` calls from plan Task 11.
- **A microapp's full page is its own view** over the board, with a way back. It is destroyed when closed. One is open at a time. **[writer's call]**
- **The microapps view** lists installed microapps (icon, name, description), filters as the person types, and opens a microapp's full page on a click. It is part of the board page. In this slice it lists one microapp.

### 6.2 The board

- A grid. Each widget occupies a whole number of cells. A widget's manifest names the sizes it supports from a fixed set (small, medium, large; exact cell counts are the builder's), and the person picks among them. **[writer's call]**
- The person drags a widget by a handle that the board draws, not the widget. The board also draws each widget's frame, title and a menu with Remove and Size. A widget's page cannot move, resize or remove itself or draw outside its frame.
- "Add" lists the widgets of installed microapps that are not on the board.
- The layout (which widgets, where, what size) is saved in Lobby's config folder and restored at start. A saved widget whose microapp is gone is dropped silently.
- **Any widget can be removed, the glance's included.** An empty board says so and points at "Add". **[writer's call]**
- A first start puts the glance's "Needs you" widget on the board.
- The window is resizable and the grid reflows to its width. The default size is the product owner's to choose (section 8).

### 6.3 A widget's page

- Each widget is a frame in the board page with `sandbox="allow-scripts"`, so its origin is opaque.
- **Each microapp has its own site** under the `lobby-app` scheme, so its widget frame runs in a process of its own, apart from the board and from other microapps. Its full page is served from the same site.
- The content security policy blocks network access, as in experiment 2. A per-domain allow-list is stage 3's.
- **A widget can load only its own microapp's files.** The policy on each response allows that microapp's site only, and a frame that tries to navigate anywhere else is stopped.
- Lobby's library reaches the frame through a preload that runs in subframes, as experiment 2's `frame` variant did.
- **Lobby decides which microapp a frame is from by the frame's own address,** set when the board created it, and never by anything the page says. Every library call is checked against that microapp's permissions in the main process.
- A widget runs while the window is open. When the window is hidden, timers in widget frames are throttled by the engine; Lobby adds nothing of its own for this. **[writer's call]**

### 6.4 The manifest, for this slice

`lobby.json` is read for these fields only. Anything else in it is ignored for now and is not an error, so that the stage 3 manifest can be a superset. Exact field names are the builder's, as in the main design.

- Name, identifier, version, description and icon.
- The full page's file, if the microapp has one.
- The widget's file and the sizes it supports, if it has one.
- The permissions it asks for. This slice knows one: **sessions**.

A microapp with neither a page nor a widget is refused.

### 6.5 The sessions permission

A new ordinary permission, with its own switch per microapp like every other (ADR 0016). A microapp that holds it can, through the library:

- **read session status and be told when it changes.** It receives the `SessionRecord` fields: harness, session id, folder, title, origin, status, the waiting tool's name and the time of the last event. Never a tool's input.
- **ask Lobby to copy a session's resume command** to the clipboard. Lobby builds the text (`claude --resume <sessionId>`) from its own record; the page supplies only which session. A widget cannot write anything else to the clipboard. **[writer's call]**

It cannot change a session, answer an approval, or reach a harness.

Because the feed carries folder paths, titles and tool names, importing someone else's microapp that asks for this permission shows a warning that names what it will see. Importing is stage 3, so that warning is built there. In this slice the only holder is the glance.

Any microapp, with or without the permission, can ask Lobby to **open settings**. That only shows the settings view. **[writer's call]**

### 6.6 The glance microapp

An ordinary microapp folder in this repository, under `microapps/glance/`, added by default. Its manifest asks for the sessions permission. It is held to the same checks as any other.

- **Widget, "Needs you":** the sessions for which `needsYou` is true, waiting ones first. A waiting session shows the tool's name. A desktop session that has sent `Stop` shows as idle. When nothing needs the person it says so. A Claude Code row has "Copy resume command".
- **Full page:** every session with its status, the harness, where it runs and its folder, with stale sessions marked.
- **When no harness is connected** the widget says so and offers a button that opens settings.
- Labels, and whether a finished session can be dismissed, are the product owner's (section 8).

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

- The numbers come from what Electron already reports per process. Nothing is installed or sampled for it.
- They are read only while the microapps view is showing, and refreshed while it stays open. Nothing reads them while Lobby is idle, so ADR 0018's "nothing polls" holds.
- Lobby shows the numbers and does nothing else with them: no warning, no cap, no closing a microapp.

### 6.9 Dependencies of the core

Today `apps/lobby` ships three runtime packages: `react` and `react-dom`, used only by the skeleton's screen, and `@modelcontextprotocol/sdk`, used by the approval endpoint that plan Task 12 merged.

- **React goes.** The board page and the settings view are written in plain TypeScript against the page's own DOM. The skeleton screen that uses React is deleted in this work anyway.
- **The glance microapp uses no framework and has no build step.** Its folder holds plain files that are ready to open.
- **`@modelcontextprotocol/sdk` goes too** (the product owner, 2026-12-01: replace it if that is possible and doable). It is used in one file, `permissions/mcp-endpoint.ts`, to serve the single `approve` tool that a `claude` program started by Lobby asks before it edits a file or runs a command. The library brings 17 packages of its own with it, a web framework among them. The replacement is a small hand-written server on Node's own `http`: it answers `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call` as plain JSON replies, keeps the session id header, and refuses everything else. The address, the per-task token, the host and origin checks and the deny-on-any-error rule stay exactly as they are.
  - It is its own task, separate from the board, because it touches merged code that the security review covered. That review is repeated on it.
  - **It is proven against the real `claude` program before it merges,** with the opt-in live test, because the recorded fixtures only show what Lobby expects, not everything the program sends. If the real program does not accept the hand-written server, the library stays and the product owner is told.
- Electron is the platform and is not counted. Tools used only to build and test (TypeScript, Vite, Vitest, Playwright) are not shipped and are not counted.
- From here on, adding a runtime package to the core needs a decision record.

### 6.10 Records that change with it

- A new decision record that supersedes ADR 0015 (the glance is a microapp; the home screen is a board), and one that amends ADR 0018 (the limits bind the core only, microapps are not limited, the restated rule in section 3, and no runtime dependency in the core without a record). Both name the product owner as the decider.
- The main design's sections 6.1 to 6.4 and 6.6, and the architecture document, are brought into step.
- The threat model gains rows for: widget pages that run whenever Lobby is open; a microapp's use of memory and processor being unlimited; the sessions feed; a frame's identity being its address; a widget loading another microapp's files; the board page having no harness calls.
- Plan Task 11 is re-planned, and `scripts/tracking/items.json` with it. Task 16 measures the core with an empty board against the unchanged limits, and reports the glance widget's cost beside it as a number, not a limit.
- The kit in `experiments/07-widget-board/` is committed with a result file, like the other experiments.

## 7. Risks accepted

- **A full board is heavy.** At about 91 MB for each microapp with a widget, six widgets add about 550 MB. Lobby does not limit it; it shows it (6.8). If that turns out to put people off, the shared process of section 4 is the saving to reach for.
- **A stranger's code on the home screen.** Not in this slice, where the only widget is Lobby's own. From stage 3 it runs sandboxed whenever the window is open.
- **The memory numbers come from a three-row widget.** A heavier widget costs more, and that is its author's and the person's business, not Lobby's.

## 8. Still the product owner's to decide

1. **The window's default size.** A narrow window that sits beside the harness (420 px wide, one column of widgets) or a wider one (about 860 px, three columns). The grid reflows either way.
2. **The label for an idle session:** "Your turn" or "Idle".
3. **Finished sessions:** they stay under "Needs you" with no way to dismiss them today. Keep that, or add a dismiss.

## 9. Left to the builder

- Field names in the manifest, the library's call names and the IPC channel names.
- Cell sizes, the grid's implementation and how a drag is drawn.
- Where the layout file lives inside the config folder and its shape.
- How the board page's plain TypeScript is organised, and how its end-to-end tests drive it.
- Tests, written first, including one for each isolation claim in 6.3 and 6.5.
