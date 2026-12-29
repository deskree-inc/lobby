# Lobby: software architecture

- **Date:** 2026-11-26, brought into step with the widget board design on 2026-12-01
- **State of the code:** stage 2 is being built; the empty Electron shell (plan Task 7) is in `apps/lobby`. The relay's sessions in memory (the stage 4 plan, Task 82), its limits and access key (Task 83), its TLS (Task 109) and its load test (Task 85) are in `relay/`, with its container in `relay/Dockerfile` and the guide to deploying it in `docs/relay/deploy.md` (Task 84); the image has not yet been built with Docker. This document describes what the design and the two plans say will be built. On 2026-12-01 the home screen became a board of widgets ([the widget board design](superpowers/specs/2026-12-01-widget-board-design.md), [its plan](superpowers/plans/2026-12-01-widget-board.md), records 0019 to 0021).

This is a map. It shows the parts, where they run, how they talk and who owns what. It decides nothing: every choice here comes from the [design](superpowers/specs/2026-11-25-lobby-design.md), the [plan for stages 1 and 2](superpowers/plans/2026-11-25-lobby-stage-1-2.md) or a [decision record](adr/README.md), cited by number, and those say why. Where something is not settled, this document says so and names what settles it.

Each part carries one of three states:

| State | Meaning |
|---|---|
| **Planned** | A task in the stage 1-2 plan, the widget board plan or the [stage 3 plan](superpowers/plans/2026-12-02-stage-3-microapp-platform.md) builds it. Task numbers 11 and 19 to 30 are the widget board plan's. Task numbers 33 to 76 are the stage 3 plan's, as are those of its [state-store file](superpowers/plans/2026-12-02-stage-3-state-store.md), which holds Task 36 |
| **Designed** | The design or a decision record requires it, for a stage with no plan yet |
| **Open** | Not settled. See [What is not settled](#9-what-is-not-settled) |

## 1. What Lobby is

A desktop app that sits beside the AI coding harness a person already uses. It shows which of their agent sessions need them, and it hosts microapps: small web apps that the person's own agent can both power and operate. It does not replace the harness's own coding window, and it ships no model access of its own.

## 2. Lobby and the things around it

```mermaid
flowchart LR
  person(["The person"])
  subgraph machine["The person's machine"]
    lobby["Lobby"]
    harness["Harness programs<br/>Claude Code, Cursor, Codex"]
    settings[("Harness settings files")]
  end
  vendor["Harness vendor's service"]
  relay["Relay<br/>the project's, or self-hosted"]
  others["Other people's Lobby"]
  git["Public git repository"]

  person --> lobby
  person --> harness
  lobby -- "starts tasks, shows their prompts" --> harness
  harness -- "hook events" --> lobby
  lobby -- "adds and removes its own hooks" --> settings
  harness -- "the person's own login" --> vendor
  lobby -- "only when a session is opened or joined" --> relay
  relay --> others
  lobby -. "direct connection when the network allows" .-> others
  lobby -- "imports a microapp" --> git
```

| Neighbour | What passes between them | Decided in |
|---|---|---|
| Harness programs | Lobby starts a task and reads its output. The harness sends hook events and permission requests back | 0002, 0003, 0009 |
| Harness settings files | Lobby adds its own hook entries once per harness, after the person agrees, and removes exactly those | 0009 |
| Harness vendor's service | Nothing from Lobby. The harness talks to its vendor under the person's own login, which Lobby never sees | 0002, 0010 |
| Relay | Session set-up messages and fallback traffic, encrypted so the relay cannot read them. Contacted only when a session is opened or joined | 0005, 0017 |
| Address-discovery service | Contacted only while a direct connection is being made, and never with "stay on the relay" on. Its default is a public one; the person can change or empty it | 0006, 0026 |
| Other people's Lobby | Session messages, directly when the network allows and through the relay when it does not | 0006 |
| Public git repository | A microapp's folder, fetched at import. Lobby never runs a build | 0001 |

## 3. Where things run

```mermaid
flowchart TB
  subgraph machine["The person's machine"]
    subgraph app["Lobby"]
      main["Main process<br/>sessions, board and commands, hook installer,<br/>connectors, permission broker, MCP server"]
      win["Board page<br/>sandboxed, unprivileged"]
      views["Settings view and task view<br/>sandboxed, open on demand"]
      pages["Microapp pages<br/>widget frames and full pages,<br/>one process per microapp"]
    end
    started["Harness programs Lobby started"]
    own["The person's own harness sessions<br/>terminal or desktop app"]
    script["Forwarding script<br/>run by the harness on each hook"]
    files[("Harness settings files")]
  end
  relay["Relay, stage 4"]
  peers["Other people's Lobby, stage 4"]

  win -- "the eight commands" --> main
  views -- "their own fixed lists of calls" --> main
  pages -- "library calls, checked by sending frame" --> main
  own -- "Lobby connector: the commands as tools" --> main
  main -- "starts, reads output" --> started
  started -- "permission request to a local address" --> main
  own -- "runs" --> script
  script -- "posts the event to a local address" --> main
  main -- "writes its hook entries" --> files
  main -- "session messages" --> relay
  main -. "direct connection" .-> peers
```

**Processes**

| Process | Runs | Can reach |
|---|---|---|
| Main process | Lobby's own logic, in TypeScript on Node | Files, child processes, the network |
| Board page | The window's own page: the board, the microapps view and the header of an open microapp. It owns no state and redraws what the main process says | Only the eight commands and the list of installed microapps, and, for an open microapp's header, the four shared-session calls: its session, copying its invitation (the main process writes the clipboard, so the page never holds an invitation), removing someone and leaving. No call that touches a harness, a setting or a permission (0019). |
| Settings view, task view | Lobby's own pages for connecting harnesses and for answering the asks of the tasks microapps start (the task view opens by itself on a new ask, ADR 0051). Each is a view over the board that exists only while open, with a preload of its own; settings is also made, hidden, while the pointer or focus is on the gear (ADR 0030) | Its own fixed list of calls, answered only for that view's main frame |
| Transport page | Lobby's own page for direct connections, in a view attached to no window that nobody sees. It exists only while some session has a peer to connect to; once Lobby closes the last one, it is answered no more and its contents are closed within half a second, time for it to tell the other ends. It holds one peer connection for each, with a `reliable` and a `fast` data channel | Only its own `transport:` calls, answered only for its main frame, and its peer connections. It has no `window.lobby` and only ever handles signals and sealed bytes, never a key, an invitation or a plain message |
| Microapp page | A microapp's widget, as a sandboxed frame on the board, or its full page, as a view inside Lobby or in a window of its own. Each microapp is served from its own site under the `lobby-app` scheme and runs in a process of its own | Only the library, and only its own site's files. Its origin is opaque and it has no storage, except the full page of a microapp that declares the camera, the microphone or the screen, whose origin is its own site, with storage of its own (stage 3 plan, decision 16). The main process answers a call only when the sending frame's place in the tree and its document's token are the ones it recorded (experiment 7, plan Task 24) |
| Harness program Lobby started | The vendor's unmodified program, as a child process | Whatever the harness reaches, in the task's one working folder |
| Forwarding script | Four lines of shell, started by the harness for each hook event | One local address, read from a file in Lobby's own folder |
| Relay | A separate Rust server, on another machine | Forwards messages. Stores nothing and cannot read a session |

**Staying light.** Lobby is meant to add as little as it can on top of an empty Electron window (0018). Nothing polls: harnesses push events. There is one window of Lobby's own, and the session sweep is Lobby's one standing timer. The board page also reads what each microapp is using every 5 seconds, but only while the apps list is showing on Home and the window is visible, never at any other time: hiding the list, an app in front, or a hidden or minimised window stops those reads. It reads each open tab's shared session every second, from the main process and never from a relay, but only while a microapp is open inside and the window is visible: closing the last one, or a hidden or minimised window, stops those reads. Beyond that and the app itself nothing of Lobby's runs while idle, a microapp costs nothing unless its widget is on the board or its page is open, and there is no network use outside a session. Plan Task 7 measures the empty shell and Task 16 holds the finished stage to that baseline.

**Trust boundaries.** The letters are the actors in the [threat model](security/threat-model.md).

| Boundary | Who is on the far side | What holds it |
|---|---|---|
| Microapp page to main process | **A**, an imported microapp | Sandbox, a content policy that allows only the microapp's own site, declared permissions with a switch each, the library as the only way through, and a check of the sending frame on every call (0007, 0016, 0019) |
| The person's agent to the board | An agent in an outside session, which may have been steered by text it read | The harness's own permission prompt; the eight commands and one tool that makes a draft folder, none of which reaches a harness, a setting or a permission; and a switch that is off until the person turns it on (0021) |
| Session content to the person's agent | **B**, another participant or a transcript | Such content is data in a read-only task and never starts an acting task or a command (0008) |
| The two local addresses | **C**, a web page in the person's browser. **D**, another user account on the machine | Loopback only, a token or an unguessable address, and refusal of any browser origin or foreign host. Both addresses are kept off every command line (plan Tasks 9, 10 and 12) |
| Lobby to the relay | **E**, the relay's operator and the network | Sessions encrypted with a key that travels only in the invitation (0005) |
| Lobby to a harness settings file | **F**, Lobby's own mistakes | A plan shown first, a backup, an atomic write, and removal of only Lobby's entries (plan Task 10) |

## 4. The parts

### Stage 2: the shell, the session glance (removed by ADR 0051), running a task

All **Planned**. Paths are under `apps/lobby/`.

| Part | What it does | Where | Task |
|---|---|---|---|
| Board page | The board, the microapps view with search, and the header of an open microapp. Plain TypeScript, no framework | `src/renderer/board/` | 24, 25, 26 |
| Preload | One file for the window: the board's calls in the board's frame, the library everywhere else | `src/preload/lobby.ts` | 24 |
| Microapps | Reads each `lobby.json`, lists what is installed, and holds which permissions each microapp has | `src/main/microapps/` | 23 |
| Saved board | Which widgets are on the board, in what order and at what size. A microapp with no widget of its own is there as one cell, a tile the board page draws itself (0089). It also keeps the place and size of the widget of a microapp blocked as changed on disk | `src/main/board/layout.ts` | 23 |
| Commands | The eight named actions of the board. The board's buttons and the agent's tools both call them | `src/main/commands.ts` | 23 |
| Microapp host | Serves each microapp from its own site with its policy, knows which frame is which microapp, stops a frame leaving its site, and answers the library | `src/main/host/` | 24, 26 |
| Sessions service | Config, the hook endpoint, the store, the snapshot and each harness's status, in one place | `src/main/sessions.ts` | 22 |
| Settings view | Harness rows, the task model, the record of opens, each microapp's permission switches, "Let my agent operate Lobby" and the session settings | `src/main/settings/`, `src/renderer/settings/`, `src/preload/settings.ts` | 28, 29 |
| General settings | Open at login, the menu bar, sound, the Dock badge and theme, saved in Lobby's folder. Reaches the login item, the Dock, the beep, the theme and the menu bar icon only through a seam `index.ts` gives; the badge and the sound follow the count of sessions waiting on the person, and the menu bar switch is acted on by the menu bar icon (Task 112) | `src/main/general.ts` | 111 |
| Menu bar | With "Keep in the menu bar" on, an icon in the menu bar titled with the count of sessions waiting on the person, with Open Lobby and Quit in its menu. Reaches Electron's tray only through a seam `index.ts` gives. Closing the window never quits Lobby: it keeps running in the Dock, and in the menu bar too with the switch on | `src/main/menu-bar.ts` | 112 |
| Task view | The permission prompt for the tasks microapps start; it starts no task of its own (ADR 0051) | `src/main/tasks/`, `src/renderer/tasks/` | 13 |
| Glance microapp | Removed by ADR 0051. It was the "Needs you" widget and the full list of sessions | (none) | 27 |
| Lobby's MCP server | One small hand-written server for the approval tool and the Lobby connector | `src/main/mcp/server.ts` | 20 |
| Lobby connector | The commands as tools for the person's agent, and Lobby's entry in a harness's MCP configuration: through `claude mcp` and `codex mcp`, in Grok Build's and Antigravity's JSON file of MCP servers, or from a plugin file of Lobby's for OpenCode (ADR 0084). What the harness starts is the bridge: a bash script, and on Windows a small program (`native/bridge`, ADR 0106) | `src/main/connector/` | 29 |
| Usage | What each running microapp is using, read only while the microapps view shows it | `src/main/host/usage.ts` | 30 |
| Config | Lobby's own port and token, and one address file per harness | `src/main/config.ts` | 9 |
| Local event endpoint | Receives hook events on a loopback address. Always answers with an empty body, so it can never carry a decision | `src/main/glance/ingest-server.ts` | 9 |
| Normalizers | Turn one harness's hook payload into a glance event, keeping only the session, the folder, the kind of event and a tool name | `src/main/glance/normalize-claude.ts`, `normalize-cursor.ts`, `normalize-codex.ts`, `normalize-opencode.ts` | 9, 15, 18; ADR 0075, 0076 |
| Glance state machine | Pure functions from events to session states: running, waiting, idle, finished, stale | `src/main/glance/state.ts` | 8 |
| Glance store | Holds the states and marks silent sessions stale. The sessions service passes changes on | `src/main/glance/store.ts` | 9 |
| Hook installer | Adds and removes Lobby's entries in a harness's settings file. One installer, two file shapes | `src/main/hooks/installer.ts`, `targets.ts` | 10, 15, 18 |
| Forwarding script | What every Lobby hook runs. It posts the event and prints nothing | `resources/hook-forward.sh` | 10 |
| Connector interface | Start a task, stream its output, pass on its permission requests, cancel it | `src/main/connectors/types.ts`, `contract.ts` | 12 |
| Claude Code connector | Starts the unmodified `claude` program with a fixed set of isolation flags | `src/main/connectors/claude-code.ts`, `resolve-program.ts` | 12 |
| Protocol connector | Speaks the Agent Client Protocol through a small client of Lobby's own (0020). Grok Build (Cursor), OpenCode and Antigravity are entries in it, and Codex is one through a translation of its own `app-server` protocol (0083, 0086) | `src/main/connectors/acp-wire.ts`, `acp.ts`, `acp-agents.ts`, `codex-wire.ts` | 14, 17 |
| Permission broker | Holds every pending permission request until the person answers | `src/main/permissions/broker.ts` | 12 |
| Local approval endpoint | The address a started `claude` program calls to ask for approval, one per task | `src/main/permissions/mcp-endpoint.ts` | 12, 20 |
| Record of opens | Notes each day Lobby is started, in a local file | `src/main/opens.ts` | 22 |

The session glance was an ordinary microapp on the board, with no privilege another microapp could not ask for (0019, which supersedes 0015); since ADR 0051 it no longer ships, and any microapp allowed `sessions` can show sessions. The thin slice of the microapp host that it needs is built in stage 2; the rest of the platform is stage 3.

### Stage 3: the microapp platform

All **Planned** in the [stage 3 plan](superpowers/plans/2026-12-02-stage-3-microapp-platform.md). Paths are under `apps/lobby/` unless they start with `templates/` or `docs/`, which are at the repository root. Pages of Lobby's own wait for the stage 3 mockup (Task 70).

| Part | What it does | Where | Task | Decided in |
|---|---|---|---|---|
| Manifest | `lobby.json`: name, version, the permissions the microapp asks for, the domains and folders it wants, the tools of other microapps it uses, and the definition of each tool it offers, with its input schema in a stated subset of JSON Schema | `src/main/microapps/manifest.ts`, `src/main/microapps/schema.ts` | 34 | 0001, 0014; stage 3 plan, decisions 26, 28 and 30 |
| Folder check | The one check of a microapp folder, shared by import and `check`: the manifest, missing files, links, limits, a local program and build files. `check --tools` also runs the page, hidden, to compare the tools it registers with the manifest | `src/main/microapps/check.ts`, `src/main/check-mode.ts` | 35, 58 | 0001, 0014, 0023; stage 3 plan, decision 27 |
| State | Each microapp's own keys and values, kept by the main process and reached through the library | `src/main/microapps/state.ts`, `src/main/host/library.ts` | 36, 45 | 0023; stage 3 plan, decision 27 |
| Agent gate | The switch for a microapp's agent tasks and the optional hourly cap, counted across restarts. A record it cannot read refuses every start | `src/main/microapps/agent-gate.ts` | 37 | 0007, 0025 |
| Permission words | What each permission says in the import review and in settings, with its weight | `src/main/microapps/words.ts` | 38 | Stage 3 plan, decision 4 |
| Grants | Every permission key, each with its own switch. An imported microapp holds nothing until the person approves it. The first-sight grant is for the shipped folder only, and never covers `commands`, `servers`, `agent-act`, `agent-projects`, `outside-tools` or shared sessions | `src/main/microapps/grants.ts` | 39 | 0007, 0016, 0023; stage 3 plan, decision 7 |
| Installed microapps | Shipped and imported microapps behind one registry. An imported copy is pinned by its manifest's digest and is not listed once it changes on disk. The board reloads when one is installed or removed. Once such a microapp is approved again, its widget is put back where it was, without a restart | `src/main/microapps/installed.ts` | 40 | 0007, 0023 |
| Importer | Stages a folder, shows what it asks for and installs it on "Add"; updates and removes. A git address is checked, then cloned with no transport but `https`, no submodule, hook or filter, and none of the person's own git settings. With the GitHub login switch on, the person's own Add from git and Update may fetch a private `https://github.com/<owner>/<repo>` through their `gh` login, which Lobby never reads; an address that came from an invitation is recorded as invited, and its Update never uses the login (issue #320). Community lists the microapps in Lobby's own public repository, cloned with no login, in a tab of the board's own with a search, groups and a page per app that says what it needs on this computer and what it can reach (ADR 0098); Review and add opens Settings' review of that folder, as Add from git does (ADRs 0054, 0056). A Claude artifact, its .html file or the page the person's own Claude Code saves from its link, is first converted into a microapp's folder, its libraries and fonts downloaded into it (ADR 0087) | `src/main/microapps/importer.ts`, `src/main/microapps/git.ts`, `src/main/microapps/catalog.ts`, `src/main/microapps/artifact.ts`, `src/renderer/board/community-view.ts` | 41, 42 | 0001, 0007, 0023, 0054, 0056, 0087; stage 3 plan, decision 27 |
| Tool registry | Takes each tool's name, description and inputs from the manifest and only the function from the page. Refuses a tool the manifest does not list and an input its schema refuses, and caps a call's result and time | `src/main/microapps/tools.ts` | 43 | 0004, 0014; stage 3 plan, decisions 27 and 30 |
| Library types | The library's public types, the one source of the template's `lobby.d.ts` | `src/shared/library.ts`, `scripts/library-types.mjs`, `templates/microapp/lobby.d.ts` | 44 | 0001, 0004 |
| Tool runner and background pages | Runs a tool in a microapp's frame and takes a reply only from the frame it asked. Tools are declared the WebMCP way in the widget or the full page. A microapp that is not open is loaded unseen for one call and destroyed after it | `src/main/host/tool-runner.ts`, `src/main/host/background.ts`, `src/preload/lobby.ts` | 46, 47, 48 | 0004; stage 3 plan, decisions 12 and 27 |
| Lobby connector: microapps' tools and the draft tool | Each microapp's tools as MCP tools for outside sessions, only while its `outside-tools` switch is on, with its author's text marked as untrusted. One more tool hands the person's agent a new draft folder and the guide | `src/main/connector/microapp-tools.ts`, `src/main/connector/draft-tool.ts` | 49, 74 | 0004, 0021; stage 3 plan, decisions 7, 17, 28 and 29 |
| Outside addresses | A granted domain is added to the page's policy for fetches, images, media and fonts, never for scripts | `src/main/host/scheme.ts` | 50 | 0007, 0019; stage 3 plan, decision 26 |
| Camera, microphone and screen | Allowed only to a full page's main frame, for the media types whose switches are on. A screen is under a switch of its own, the picture only, and macOS's own picker chooses it each time (ADR 0092, proposed). Every other request stays refused. Switching any of the three off closes the microapp's open full page. That page is served with its own site as its origin, which Chromium needs before it asks Lobby's handler | `src/main/host/media.ts`, `src/main/host/scheme.ts` | 51, 52 | 0016, 0092; stage 3 plan, decision 16 |
| A microapp's own peer connections | None leaves a microapp's page: every document of its site is served with the `Connection-Allowlist` header saying `webrtc=block`, which the browser engine enforces. Only the full page as Lobby opens it is served `webrtc=allow`, while the microapp's `peer-connections` switch is on. Switched on, an open page loads again; switched off, it is closed | `src/main/host/scheme.ts`, `src/main/host/peers.ts` | | 0097 |
| Where a microapp's document may connect | The same header names its own site and the domains it holds at that load, so the engine looks up no other name. A full page that tries to leave its site is loaded again, and a domain switched off loads the open page and the widget again | `src/main/host/scheme.ts`, `src/main/host/domains.ts`, `src/main/host/surfaces.ts` | | 0110 (proposed) |
| The desk: one mouse and keyboard for several computers | Under the `desk` switch. The main computer's input goes to the computer the pointer is on, over a TLS connection on the local network whose key both ends got by pairing with a code in Lobby's own dialogs. A native program of its own reads and makes the input and gives it back when Lobby goes quiet. A microapp's page only arranges the computers | `src/main/desk/`, `native/desk/`, `scripts/desk.mjs`, `src/main/host/ask-window.ts` | none | 0095 |
| Agent tasks a microapp starts | One turn on the agent chosen in Settings, Claude Code unless the person picks another (0083, 0086), in the microapp's own work folder, read-only unless `agent-act` is on, with the folders the person granted and left on added (`--add-dir` on Claude Code; each other agent its own way), and, for a read-only task under `agent-projects`, the project on Lobby's list the person clicked (0058). Each ask is answered in the task view | `src/main/microapps/agent.ts`, `src/main/tasks/service.ts`, `src/main/connectors/claude-code.ts` | 53, 73 | 0007, 0008, 0022, 0025, 0058 |
| Microapps' tools in Lobby's tasks | A task the person starts gets the board commands and every microapp's tools; a microapp's task gets only the tools it declared and was granted. Each call is asked | `src/main/connectors/claude-code.ts`, `src/main/connectors/acp.ts`, `src/main/connector/server.ts` | 55 | 0021, 0025 |
| Direct commands | A library call that runs a program with only `HOME`, `PATH`, `USER` and `LANG`, after Lobby's own dialog unless the person chose to always run that exact command: Run once in the microapp's own work folder, a remembered command in a new, empty folder each time. On Windows a command for git or gh gets the installed program's full path before Lobby asks. Switching the permission off forgets every remembered command | `src/main/host/run-command.ts`, `src/main/host/windows-command.ts`, `src/main/host/ask-window.ts`, `src/preload/ask.ts`, `src/renderer/ask/` (served as `lobby-app://ask/`) | 54 | 0016, 0024, 0034, 0109 |
| Showing a folder | `window.lobby.showFolder(path)`: a folder in a Finder window after a click, no permission; a package is only selected | `src/main/host/show-folder.ts` | — | 0033 |
| What the fingers on the trackpad did | `window.lobby.onTrackpad(cb)`: a full page is told, in one word and nothing else, when the two fingers of a scroll over it land and lift, when the glide after a flick starts and ends, and when a pinch ends, so what it pans or zooms can hold and let go as the fingers do. The scroll's words come from the native add-on and go only to the page that scroll's wheel events reached. No permission; macOS only | `src/main/host/surfaces.ts`, `native/window-style` | — | 0059 |
| Microapp settings: service and channels | Everything settings offers for microapps, as plain methods, then as calls only the settings view can make: switches, cap, folders, remembered commands, import, update, removal, the review of an app made in Community and the `lobby` command | `src/main/microapps/settings.ts`, `src/main/settings/microapps.ts`, `src/preload/settings.ts` | 56, 63 | 0016, 0019, 0023, 0024, 0025 |
| Microapp settings: pages | "Add a microapp" and its review, a page per microapp, its tasks' asks in the task view, and "Make one with my agent" | `src/renderer/settings/settings.ts`, `src/renderer/settings/microapp-page.ts`, `src/renderer/tasks/tasks.ts` | 64, 65, 66, 67 | 0016, 0023, 0025; stage 3 plan, decision 17 |
| Command-line tool | `lobby create`, `lobby check` and `lobby artifact`, on Node alone, or on a packaged Lobby's own executable run as Node | `src/cli/lobby.ts`, `src/main/check-mode.ts` | 57, 58 | 0014, 0087, 0100; stage 3 plan, decisions 18 and 27 |
| Template | The microapp `create` copies: a widget, a page, one tool and a read-only agent task | `templates/microapp/` | 59 | 0001, 0014 |
| Guide | One document an agent can follow, the same text as a skill file, and the test of an agent given only the guide | `docs/microapps/guide.md`, `docs/microapps/skill/SKILL.md`, `docs/experiments/10-guide-test.md` | 60, 61 | Stage 3 plan, decisions 33 and 34 |
| Drafts | A new folder holding the template and the guide, for the person's own agent to fill through the draft tool | `src/main/microapps/drafts.ts` | 62 | Stage 3 plan, decision 17; 0104 |
| Making an app | Has the agent chosen in Settings make an app from the person's words, in Community: a read-only task answers with the files as text, Lobby writes them, checks the app and opens it unseen, a second task reads it, and what is found goes back once. The person tries it, asks for changes, and adds it through the review | `src/main/making/`, `src/shared/making.ts`, `src/renderer/board/making-view.ts` | | 0104 |
| Folder grants | The folders the person picks for a microapp, one switch each, added to its next agent task in the way experiment 9 found | `src/main/microapps/folders.ts`, `docs/experiments/09-extra-folders.md` | 71, 72, 73 | 0025 |
| The `lobby` launcher | Puts `lobby` on the person's path on their click in settings, keeps it pointing at this Lobby, and takes it away | `src/main/launcher.ts`, `src/renderer/settings/settings.ts` | 75, 76 | 0100; stage 3 plan, decision 18 |

### Stage 4: shared sessions

The [stage 4 plan](superpowers/plans/2026-12-02-stage-4-shared-sessions.md) builds this stage. The relay's sessions in memory (Task 82), its limits and access key (Task 83) and its TLS (Task 109) are built in `relay/`. Its container, `relay/Dockerfile`, and the guide to deploying it, `docs/relay/deploy.md`, are written (Task 84); the image has not yet been built with Docker. The page that holds direct connections is built in `src/main/host/transport.ts` (Task 96), with its page in `src/renderer/transport/` and its preload in `src/preload/transport.ts`; choosing a direct connection over the relay, and falling back to it, is built in `src/main/sessions/direct.ts` and `src/main/sessions/service.ts` (Task 97). The shape is a star: once a guest is live on the relay, it and the host try a direct connection for up to 10 seconds, and guests never connect to each other. With relay-only on at either end, that end makes no peer connection and never contacts the discovery service. An invitation is also a `lobby:` link, handled in `src/main/sessions/links.ts` (Task 108): a link only fills in the join step and joins, imports or connects nothing by itself. Lobby runs as a single instance, so a link opened while it runs reaches the running one, and it registers for the scheme only as a packaged app. The packaged preview's `Info.plist` declares the `lobby` scheme (issue #264), which its registration needs on macOS. A direct pair keeps carrying messages while the relay link reconnects, and the session still ends when the link ends. Task 98's end-to-end tests (`apps/lobby/test/e2e/sessions.spec.ts`) cover the direct path and both kinds of fallback on one machine, and its measurement of eight players is in [eight-players](experiments/eight-players.md): `Result: PASS`, with a 95th percentile delay of 15.1 ms direct on one machine. The header of an open microapp shows when it is in a session and who is in it, and lets the host copy the invitation, remove someone and end the session, and a guest leave, inside the bar, since the microapp's page covers everything below it; it is built in `src/renderer/board/` (Task 102). The session settings (relay address, access key, stay on the relay, address discovery, your name) are built in `src/renderer/settings/settings.ts` on Task 93's channels (Task 100), and the page never shows the access key. Lobby's default relay is the main relay ([main-relay](relay/main-relay.md)), `MAIN_RELAY` in `src/main/sessions/settings.ts`, set in `src/main/index.ts` (Task 106). The join page is built there too (Task 101): pasted text is read with `readInvitation`, and the page shows the microapp's name as text and the relay's parsed host, and contacts no relay until the person presses Join; a guest who lacks the microapp goes through the import review on the page first. A `lobby:` link opens the join page filled in from `pendingInvitation()`'s summary, never its text, and its invitation is joined only through `joinPending`, on the person's Join, and only while it is still the one the page showed (a token `pendingInvitation()` gives names it).

| Part | What it does | Decided in |
|---|---|---|
| Relay | A Rust server speaking WebSockets, in one container. It connects people, forwards messages and stores nothing | 0005, 0017 |
| Session client | Lobby's side: connects outward to a relay, reconnects by itself, encrypts every message | 0005 |
| Session host | Runs the microapp's `host.js`, which holds the session's state, in a page of the microapp's own that nobody sees, with the microapp's sandbox and switches and nothing more (`src/main/host/host-page.ts`, Task 89; stage 4 decision 5) | 0005 |
| Invitation | A link carrying the relay's address, the session, the microapp and its version, and the session key. Opened as a `lobby:` link it only fills in the join step (`src/main/sessions/links.ts`, Task 108) | 0005 |
| Direct connection | A peer-to-peer data connection from each participant to the host, in a star, with the relay as meeting point and fallback | 0006 |

### Stage 5: the meeting microapp

**Designed.** It is an ordinary microapp with no privileges, built on the stage 3 platform (0012, 0015).

## 5. Who owns each piece of state

Each piece of state has one writer. A second writer is a bug.

| State | Its one owner | Kept out of |
|---|---|---|
| The port and token of the local event endpoint | Lobby's config, in Lobby's own folder | Every harness settings file. A port change touches none of them |
| A glance row for a session started outside Lobby | Hook events, through the glance store | |
| A glance row for a task Lobby started | The connector that started it. Hook events for that session are ignored | The hook path, so the row never appears twice |
| A pending permission request | The permission broker | The task view, which only shows it and returns the answer. The board page never sees one |
| The board: which widgets, their order and sizes | The main process, changed only through the eight commands (0021), and through Lobby putting back a re-approved microapp's widget from its saved entry, the start-time load done late. That put-back is no command and is reachable by no page or agent | The board page, which draws it and owns nothing |
| Which microapp a frame is | The main process, from the frame's place in the tree and its document's token | Anything the page says, and the address the frame reports |
| Lobby's entry in a harness's MCP configuration | The connector's installer | Every entry that is not Lobby's |
| Lobby's entries in a harness settings file | The hook installer | Every entry that is not Lobby's, which it never edits or reorders |
| A tool's name, description and inputs | The microapp's manifest (0014) | The page, which supplies only the function |
| A microapp's permissions | Lobby's own grants file, changed only by the person in the settings view (0016) | The microapp, the board page, and every command |
| A shared session's state | The host's `host.js` (0005) | The relay, which stores nothing |
| A session's key | The invitation (0005) | The relay |
| A microapp's data | That microapp's own storage on each person's machine | Any central store. There is none |

## 6. How the main things happen

### A hook event reaches the list

A session the person started in a terminal or a desktop app. **Planned** (Tasks 9, 10, 22, 24 and 27).

```mermaid
sequenceDiagram
  participant H as Harness session
  participant S as Forwarding script
  participant E as Local event endpoint
  participant N as Normalizer
  participant G as Glance store
  participant L as Library, in the main process
  participant W as A microapp's widget, a sandboxed frame
  H->>S: A hook fires, with its payload on standard input
  S->>E: Posts the payload to the address in Lobby's own file
  E-->>S: 200 with an empty body, never a decision
  E->>N: The payload
  N->>G: A glance event with no prompt text and no tool input
  G->>L: The sessions changed
  L->>W: The session records, only if the microapp holds the sessions permission
  Note over E: A wrong token, a browser origin or a foreign host gets 403
  Note over S: With Lobby closed the script exits at once and prints nothing
```

### A task asks for permission

A task a microapp started through Claude Code (since ADR 0051 the task view starts none). **Planned** (Tasks 12 and 13), and it rests on experiment 4.

```mermaid
sequenceDiagram
  participant M as A microapp
  participant W as Task view
  participant C as Claude Code connector
  participant P as The claude program
  participant A as Local approval endpoint
  participant B as Permission broker
  participant G as Glance store
  M->>C: Start a task with a prompt, a folder and a mode
  C->>P: Starts it with the isolation flags and a private file naming the approval address
  C->>G: Started and prompted, as a Lobby task
  P-->>C: Streamed output
  P->>A: May I make this edit
  A->>B: A pending request
  B->>W: A prompt showing the tool and the file path or command; the view opens by itself
  W->>B: The person's answer
  B-->>A: Allow or deny
  A-->>P: The reply
  P-->>C: Done
  C->>G: Ended
  Note over B: Cancelling the task or quitting Lobby denies everything pending
```

The protocol connector follows the same shape. The permission request then arrives over the protocol itself and no local approval endpoint is used.

### An outside session calls a microapp's tool

**Designed** for stage 3.

```mermaid
sequenceDiagram
  participant S as Agent session outside Lobby
  participant L as Lobby connector
  participant R as Tool registry
  participant M as Microapp page
  S->>L: Which tools are there
  L-->>S: Tools of microapps switched on for outside sessions, as their manifests define them
  S->>L: Call a tool
  L->>R: Is this tool listed and allowed
  R->>M: Opens the microapp in the background if it is closed, then runs the function
  M-->>R: The result
  R-->>L: The result, capped in size
  L-->>S: The result, marked as untrusted content
```

### Two people share a session

**Designed** for stage 4, and the direct connection rests on experiment 5.

```mermaid
sequenceDiagram
  participant H as Host's Lobby
  participant R as Relay
  participant G as Guest's Lobby
  H->>R: Opens a session
  Note over H: The microapp's host.js holds the session's state
  H-->>G: An invitation link, sent however the host likes
  Note over G: If the guest lacks the microapp, nothing runs until they approve importing it
  G->>R: Joins the session
  R->>H: A guest has joined
  G->>R: Encrypted messages for the host
  R->>H: Forwarded unread
  H->>G: Network addresses, exchanged through the relay
  G->>H: A direct connection, when the network allows
  Note over R: The key travels only in the invitation, so the relay cannot read the session
  Note over G: If the network blocks direct connections, the guest stays on the relay
```

## 7. What Lobby writes to disk

"Lobby's own folder" is the app's user-data folder. Everything here is from the stage 1-2 plan unless marked.

| File | Holds | Access | Written by |
|---|---|---|---|
| Lobby's own folder: `config.json` | The port and token of the local event endpoint | Owner only | Config, Task 9 |
| Lobby's own folder: `ingest-<harness>.conf` | The full local address for one harness, token included, as a `curl` configuration file | Owner only | Config, Task 9 |
| Lobby's own folder: `hook-forward.sh` | The forwarding script | Executable | Hook installer, Task 10 |
| Lobby's own folder: `opens.log` | One date per day Lobby was started. After the Privacy page's Clear it holds one `cleared <date>` line first: no day on or before that date counts | | Record of opens, Task 22; the Clear, widget board plan Task 113 |
| Lobby's own folder: `snapshot.json` | Session ids, folder paths, titles and states, saved on quit. The Privacy page's Clear empties it at once | Owner only | Sessions service, Task 22; the Clear, widget board plan Task 113 |
| Lobby's own folder: `board.json` | The widgets on the board, their order and sizes. It also holds the entries of blocked microapps' widgets | Owner only | Commands, Task 23 |
| Lobby's own folder: `grants.json` | Which permissions each microapp holds | Owner only | Grants, Task 23 |
| Lobby's own folder: `config.json`, two more fields | The Lobby connector's port and secret, made when its switch is first turned on | Owner only | Connector, Task 29 |
| Lobby's own folder: `lobby-bridge.sh`; on Windows `lobby-bridge.exe` and `lobby-bridge-tools.json` | The bridge a harness starts as Lobby's MCP server, and the list of tools it offers: inside the script, beside the program. No address and no secret | Owner only, executable | Connector, Task 29b; ADR 0106 |
| Lobby's own folder: `connector-address` | The connector's full local address, its secret included, only while it listens | Owner only | Connector, Task 29b |
| Lobby's own folder: `general.json` | Open at login, the menu bar, sound, the Dock badge, theme, and Use my GitHub login (issue #320) | Owner only | General settings, Task 111 |
| Lobby's own folder: `desk.json` | The computers that share a mouse and keyboard with this one: their names, squares and the key of each pair, whether sharing is on, and Wayland's own token for allowing it again | Owner only, 0600 | The desk, ADR 0095 |
| The file that holds Claude Code's or Codex's MCP servers (Codex: `config.toml` in `CODEX_HOME`) | Lobby's one entry, beside the person's own, added and removed only through `claude mcp` and `codex mcp`. Lobby never opens the file | The file's own | Connector's installer, Task 29; ADR 0081, 0084 |
| `~/.cursor/mcp.json`, `~/.gemini/config/mcp_config.json` | Lobby's one server under `mcpServers`, beside the person's own, for Grok Build and Antigravity | The file's own; a new file 0600 | Connector's installer, ADR 0084 |
| `~/.config/opencode/plugins/lobby-tools.js` | Lobby's OpenCode tools plugin, a file of its own that adds Lobby's server | Owner only (0600) | Connector's installer, ADR 0084 |
| A temp folder made for one task | The file naming that task's approval address, and its scope's address when the task has Lobby's tools | Owner only, deleted when the task ends | Claude Code connector, Task 12 |
| `~/.claude/settings.json`, `~/.cursor/hooks.json`, `~/.codex/hooks.json` | Lobby's hook entries, beside the person's own | The file's own | Hook installer, Tasks 10, 15, 18; ADR 0075 |
| `~/.gemini/config/hooks.json` | Lobby's one hook, named `lobby`, beside the person's own | The file's own; a new file 0600 | Antigravity hook installer, ADR 0085 |
| `~/.gemini/antigravity-cli/settings.json`, `~/.gemini/config/config.json`, `~/.gemini/config/projects/*.json`, and whether `.agents/hooks.json` exists in a task's folder or above it | Read only, before each Antigravity task: whether they let a command or an edit run unasked | The file's own | Antigravity; `src/main/connectors/acp-agents.ts`, ADR 0086 |
| `*.rules` in `~/.codex/rules`, `/etc/codex/rules` and `.codex/rules` of a task's folder and those above it | Read only, before each Codex task: whether a rule allows a command | The file's own | Codex; `src/main/connectors/acp-agents.ts`, ADR 0086 |
| `~/.config/opencode/plugins/lobby.js` | Lobby's OpenCode plugin, a file of its own | Owner only (0600) | OpenCode installer, ADR 0076 |
| Beside each of those: `<file name>.lobby-backup` | The file as it was before Lobby's first change, for the hook settings files, `mcp.json` and `mcp_config.json` | | Hook installer and connector's installer, the first time only |
| Lobby's own folder: `microapps/<id>/` | Stage 3. An imported microapp's files, copied in at approval with each inside link replaced by what it points at | Owner only, folders 0700, files 0600 | Installed microapps, Task 40 |
| Lobby's own folder: `staging/` | Stage 3. The copy of a microapp under review, deleted at quit and at the next start | Owner only, folders 0700, files 0600 | Importer, Tasks 41 and 42 |
| Lobby's own folder: `microapp-data/<id>/state.json` | Stage 3. One microapp's own keys and values | Owner only, 0600 | State, Tasks 36 and 45 |
| Lobby's own folder: `microapp-data/<id>/work/` | Stage 3. The folder a microapp's agent tasks and its Run-once direct commands run in | Owner only, 0700 | Agent tasks a microapp starts, Task 53 |
| Lobby's own folder: `drafts/` | Stage 3. One folder per draft, holding the template and the guide, for an agent to fill | Owner only, folders 0700, files 0600 | Drafts, Task 62 |
| Lobby's own folder: `making/<n>/` | An app being made or waiting to be added: its files in `app/`, the guide its agent reads, its picture, and `state.json` (which step, which agent, what was found; never the person's words). Deleted once the app is added or the person deletes it | Owner only, folders 0700, files 0600 | Making an app, ADR 0104 |
| Lobby's own folder: `installed.json` | Stage 3. Where each imported microapp came from, when it was approved and its manifest's digest | Owner only, 0600 | Installed microapps, Task 40 |
| Lobby's own folder: `agent-starts.json` | Stage 3. Each microapp's hourly cap, if one is set, and the times of its starts in the last hour | Owner only, 0600 | Agent gate, Task 37 |
| Lobby's own folder: `folder-grants.json` | Stage 3. The folder the person picked for each folder a microapp declared | Owner only, 0600 | Folder grants, Task 72 |
| Lobby's own folder: `always-run.json` | Stage 3. The commands the person chose to always run, per microapp: the program, its arguments and the folder. Never their output | Owner only, 0600 | Direct commands, Task 54 |
| Lobby's own folder: `servers/approved.json` | Stage 3. The launch.json entries the person chose to start, per microapp: the folder, the entry's name, a digest of what it starts and the microapp's version. Never its output | Owner only, 0600 | Servers, issues #294 and #303 |
| Lobby's own folder: `servers/started.json` | Stage 3. What Lobby started, by pid, with its folder, the entry's name, the time, the port and the microapp that asked. A note counts only for a process that started within 3 s of its time | Owner only, 0600 | Servers, issues #294 and #307 |
| Lobby's own folder: `servers/board-key` | Stage 3. The secret the board's keys for places and unlisted projects are made from. Never sent to a page | Owner only, 0600 | Servers, issue #317 |
| Lobby's own folder: `servers/logs/` | Stage 3. Each started server's output, one file per folder and entry. Never sent to a microapp (ADR 0049) | Owner only, folder 0700, files 0600 | Servers, issue #307 |
| Lobby's own folder: Chromium's web storage for `lobby-app://m-<id>` | Stage 3. All the web storage of the full page of a microapp that declares the camera, the microphone or the screen, the only microapp page with an origin of its own (decision 16): localStorage, IndexedDB, Cache Storage and the origin private file system included. Removing the microapp clears it, through `clearPageStorage` in `src/main/host/scheme.ts` (threat-model row 18) | Chromium's own | The page itself, through Chromium, from Task 52 |
| `~/.local/bin/lobby`, and on Windows `lobby.cmd` beside it | Stage 3. The launcher that puts `lobby` on the person's path. Written only on the person's click in settings, rewritten at start when the Lobby it runs has moved or updated, and removed from settings or by the Windows uninstaller | Executable, 0755 | The `lobby` launcher, Tasks 75 and 76 |

Stage 3's files and folders in Lobby's own folder are written through a temp file and a rename.

**Never written:** a harness login, key or token; prompt text; tool input; the person's email address; a direct command's output.

## 8. What it is built with

| Part | Built with | Decided in |
|---|---|---|
| The app | Electron and TypeScript, with no runtime package and no framework. macOS only in v1 | 0010, 0020 |
| The window | The IDE's window type, through one small add-on of Lobby's own, so macOS draws the corners and places the traffic lights. The same add-on reports a two-finger scroll's touch, lift and glide (0059). Lobby opens without it | 0028 |
| Microapps and the toolkit | Ordinary web pages and JavaScript | 0001 |
| Tools | The WebMCP way of declaring tools, with a call Lobby supplies itself | 0004 |
| Reaching Claude Code | Starting the installed, unmodified program | 0003 |
| Reaching Cursor and Codex | The Agent Client Protocol, with a client of Lobby's own | 0002, 0013, 0020 |
| Reaching outside sessions | The Model Context Protocol, served by a small server of Lobby's own | 0004, 0020, 0021 |
| The relay | Rust, WebSockets, one container | 0017 |
| Direct connections | The web engine's own peer-to-peer data connections | 0006 |
| Tests | Unit tests, generated-case tests and end-to-end tests of the real app | Plan header |
| Footprint | The core, with an empty board, measured against an empty shell, with limits on memory, idle processor use and start time. A microapp's use is shown, not limited | 0018, 0020 |
| Packaging | `@electron/packager` as a development dependency only. `pnpm --filter lobby package` builds an ad-hoc-signed Apple Silicon preview, `apps/lobby/dist/Lobby-darwin-arm64/Lobby.app` and its zip; `pnpm --filter lobby e2e:packaged` checks the zip without starting it, `e2e:packaged-launch` starts it, and a person publishes it with `pnpm --filter lobby publish:preview` | 0032, issue #264 |

Exact versions are in the plans' headers.

## 9. What is not settled

| Question | What settles it |
|---|---|
| Can a permission request from a started `claude` program be shown in Lobby, and which flags keep a task from inheriting the person's own rules? | Experiment 4 (plan Task 1) |
| Do the "needs you" hooks fire in the desktop app as well as the terminal? | Experiment 3 (Task 2) |
| How is a microapp's page isolated: its own view, or a sandboxed frame? | Settled on 2026-12-01: a sandboxed frame for a widget and a view for a full page (experiments 2 and 7, record 0019) |
| Does a session started outside Lobby load Lobby's tools from the person's own harness configuration, in the terminal and in the desktop app, and how should the entry be added? | Experiment 8 (widget board plan Task 21) |
| Where in Lobby `host.js` runs | Settled on 2026-12-02 by stage 4 decision 5, built in Task 89: a page of the microapp's own that nobody sees |
| Do direct connections open across two networks? | Experiment 5 (Task 4) |
| Can a started `claude` program follow a meeting transcript, and at what cost? | Experiment 1 (Task 5) |
| Which Cursor hook events may Lobby listen to, and does a Cursor task run on the existing login? | Experiment 6 (Task 5b) |
| Is a task one prompt and one result, or a session with several turns? | The results gate (Task 6, step 2a) |
| Where does a direct command run, how is each one approved, and how does it relate to a microapp's local program, which v1 does not run? | The stage 3 plan (0016) |
| The exact names in the manifest and the toolkit | The stage 3 plan (design section 12) |
| The main relay's caps, its capacity target, and who operates it | The stage 4 plan (0017) |
| Signing, notarising and updating the app | ADR 0032 (Proposed): Electron's own updater, GitHub Releases and update.electronjs.org. The updater is built (ADR 0071, `src/main/updates.ts`) and checks only in a Developer ID build in Applications; nothing updates until the repository is public and a signed release is out. The unsigned, ad-hoc-signed preview is published by hand as a GitHub pre-release (issue #264) and never checks. Open item 6 in the threat model |
| Fully removing the app | Not in any plan. Open item 7 in the threat model |

## 10. Where to read more

| For | Read |
|---|---|
| What v1 is and is not | The [design](superpowers/specs/2026-11-25-lobby-design.md) |
| Why each choice was made | The [decision records](adr/README.md) |
| What is built first, file by file | The [plan for stages 1 and 2](superpowers/plans/2026-11-25-lobby-stage-1-2.md) |
| What Lobby defends and what it does not | The [threat model](security/threat-model.md) |
| What is done and what is ready | `node scripts/tracking/track.mjs status`, described in the [tracking notes](../scripts/tracking/README.md) |
