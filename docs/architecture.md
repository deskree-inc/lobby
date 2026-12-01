# Lobby: software architecture

- **Date:** 2026-11-26, brought into step with the widget board design on 2026-12-01
- **State of the code:** stage 2 is being built; the empty Electron shell (plan Task 7) is in `apps/lobby`. This document describes what the design and the two plans say will be built. On 2026-12-01 the home screen became a board of widgets ([the widget board design](superpowers/specs/2026-12-01-widget-board-design.md), [its plan](superpowers/plans/2026-12-01-widget-board.md), records 0019 to 0021).

This is a map. It shows the parts, where they run, how they talk and who owns what. It decides nothing: every choice here comes from the [design](superpowers/specs/2026-11-25-lobby-design.md), the [plan for stages 1 and 2](superpowers/plans/2026-11-25-lobby-stage-1-2.md) or a [decision record](adr/README.md), cited by number, and those say why. Where something is not settled, this document says so and names what settles it.

Each part carries one of three states:

| State | Meaning |
|---|---|
| **Planned** | A task in the stage 1-2 plan or the widget board plan builds it. Task numbers 11 and 19 to 30 are the widget board plan's |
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
| Board page | The window's own page: the board, the microapps view and the header of an open microapp. It owns no state and redraws what the main process says | Only the eight commands and the list of installed microapps. No call that touches a harness, a setting or a permission (0019). |
| Settings view, task view | Lobby's own pages for connecting harnesses and for running a task. Each is a view over the board that exists only while open, with a preload of its own | Its own fixed list of calls, answered only for that view's main frame |
| Microapp page | A microapp's widget, as a sandboxed frame on the board, or its full page, as a view inside Lobby or in a window of its own. Each microapp is served from its own site under the `lobby-app` scheme and runs in a process of its own | Only the library, and only its own site's files. Its origin is opaque and it has no storage. The main process answers a call only when the sending frame's place in the tree and its document's token are the ones it recorded (experiment 7, plan Task 24) |
| Harness program Lobby started | The vendor's unmodified program, as a child process | Whatever the harness reaches, in the task's one working folder |
| Forwarding script | Four lines of shell, started by the harness for each hook event | One local address, read from a file in Lobby's own folder |
| Relay | A separate Rust server, on another machine | Forwards messages. Stores nothing and cannot read a session |

**Staying light.** Lobby is meant to add as little as it can on top of an empty Electron window (0018). Nothing polls: harnesses push events. There is one timer and one window of Lobby's own, nothing of Lobby's runs while idle beyond the app itself, a microapp costs nothing unless its widget is on the board or its page is open, and there is no network use outside a session. Plan Task 7 measures the empty shell and Task 16 holds the finished stage to that baseline.

**Trust boundaries.** The letters are the actors in the [threat model](security/threat-model.md).

| Boundary | Who is on the far side | What holds it |
|---|---|---|
| Microapp page to main process | **A**, an imported microapp | Sandbox, a content policy that allows only the microapp's own site, declared permissions with a switch each, the library as the only way through, and a check of the sending frame on every call (0007, 0016, 0019) |
| The person's agent to the board | An agent in an outside session, which may have been steered by text it read | The harness's own permission prompt, eight commands that reach no harness, setting or permission, and a switch that is off until the person turns it on (0021) |
| Session content to the person's agent | **B**, another participant or a transcript | Such content is data in a read-only task and never starts an acting task or a command (0008) |
| The two local addresses | **C**, a web page in the person's browser. **D**, another user account on the machine | Loopback only, a token or an unguessable address, and refusal of any browser origin or foreign host. Both addresses are kept off every command line (plan Tasks 9, 10 and 12) |
| Lobby to the relay | **E**, the relay's operator and the network | Sessions encrypted with a key that travels only in the invitation (0005) |
| Lobby to a harness settings file | **F**, Lobby's own mistakes | A plan shown first, a backup, an atomic write, and removal of only Lobby's entries (plan Task 10) |

## 4. The parts

### Stage 2: the shell, the session glance, running a task

All **Planned**. Paths are under `apps/lobby/`.

| Part | What it does | Where | Task |
|---|---|---|---|
| Board page | The board, the microapps view with search, and the header of an open microapp. Plain TypeScript, no framework | `src/renderer/board/` | 24, 25, 26 |
| Preload | One file for the window: the board's calls in the board's frame, the library everywhere else | `src/preload/lobby.ts` | 24 |
| Microapps | Reads each `lobby.json`, lists what is installed, and holds which permissions each microapp has | `src/main/microapps/` | 23 |
| Saved board | Which widgets are on the board, in what order and at what size | `src/main/board/layout.ts` | 23 |
| Commands | The eight named actions of the board. The board's buttons and the agent's tools both call them | `src/main/commands.ts` | 23 |
| Microapp host | Serves each microapp from its own site with its policy, knows which frame is which microapp, stops a frame leaving its site, and answers the library | `src/main/host/` | 24, 26 |
| Sessions service | Config, the hook endpoint, the store, the snapshot and each harness's status, in one place | `src/main/sessions.ts` | 22 |
| Settings view | Harness rows, the task model, the record of opens, each microapp's permission switches and "Let my agent operate Lobby" | `src/main/settings/`, `src/renderer/settings/`, `src/preload/settings.ts` | 28, 29 |
| Task view | The "Run a task" panel and the permission prompt | `src/main/tasks/`, `src/renderer/tasks/` | 13 |
| Glance microapp | The "Needs you" widget and the full list of sessions. Plain files, no build step | `microapps/glance/` | 27 |
| Lobby's MCP server | One small hand-written server for the approval tool and the Lobby connector | `src/main/mcp/server.ts` | 20 |
| Lobby connector | The commands as tools for the person's agent, and Lobby's entry in a harness's MCP configuration | `src/main/connector/` | 29 |
| Usage | What each running microapp is using, read only while the microapps view shows it | `src/main/host/usage.ts` | 30 |
| Config | Lobby's own port and token, and one address file per harness | `src/main/config.ts` | 9 |
| Local event endpoint | Receives hook events on a loopback address. Always answers with an empty body, so it can never carry a decision | `src/main/glance/ingest-server.ts` | 9 |
| Normalizers | Turn one harness's hook payload into a glance event, keeping only the session, the folder, the kind of event and a tool name | `src/main/glance/normalize-claude.ts`, `normalize-cursor.ts`, `normalize-codex.ts` | 9, 15, 18 |
| Glance state machine | Pure functions from events to session states: running, waiting, idle, finished, stale | `src/main/glance/state.ts` | 8 |
| Glance store | Holds the states and marks silent sessions stale. The sessions service passes changes on | `src/main/glance/store.ts` | 9 |
| Hook installer | Adds and removes Lobby's entries in a harness's settings file. One installer, two file shapes | `src/main/hooks/installer.ts`, `targets.ts` | 10, 15, 18 |
| Forwarding script | What every Lobby hook runs. It posts the event and prints nothing | `resources/hook-forward.sh` | 10 |
| Connector interface | Start a task, stream its output, pass on its permission requests, cancel it | `src/main/connectors/types.ts`, `contract.ts` | 12 |
| Claude Code connector | Starts the unmodified `claude` program with a fixed set of isolation flags | `src/main/connectors/claude-code.ts`, `resolve-program.ts` | 12 |
| Protocol connector | Speaks the Agent Client Protocol through a small client of Lobby's own (0020). Cursor and Codex are entries in it | `src/main/connectors/acp-wire.ts`, `acp.ts`, `acp-agents.ts` | 14, 17 |
| Permission broker | Holds every pending permission request until the person answers | `src/main/permissions/broker.ts` | 12 |
| Local approval endpoint | The address a started `claude` program calls to ask for approval, one per task | `src/main/permissions/mcp-endpoint.ts` | 12, 20 |
| Record of opens | Notes each day Lobby is started, in a local file | `src/main/opens.ts` | 22 |

The session glance is an ordinary microapp on the board, with no privilege another microapp could not ask for (0019, which supersedes 0015). The thin slice of the microapp host that it needs is built in stage 2; the rest of the platform is stage 3.

### Stage 3: the microapp platform

All **Designed**. No file layout exists yet.

| Part | What it does | Decided in |
|---|---|---|
| Manifest | `lobby.json`: name, version, the permissions the microapp asks for, and the definition of each tool it offers | 0001, 0014 |
| Microapp host | Opens a microapp's page in a sandbox and injects the toolkit | 0001, 0007 |
| Toolkit | The injected library, and the only way a page talks to Lobby: run an agent task, save state, use a shared session, offer tools, call another microapp's tools, run a command | 0001, 0016 |
| Tool registry | Takes each tool's name, description and inputs from the manifest and only the function from the page. Refuses a tool the manifest does not list | 0004, 0014 |
| Lobby connector | One MCP server through which sessions outside Lobby call microapp tools. Off by default for imported microapps | 0004 |
| Permissions and settings | A page per microapp where each permission has its own switch | 0016 |
| Importer | The three ways to add a microapp: generated by the person's agent, a git URL, a dropped folder. Pins the version | 0001, 0007 |
| Task cap | A per-microapp switch for agent access and a cap on tasks per hour | 0007 |
| Direct commands | A toolkit call that runs a command without the agent. Where it runs and how each command is approved are **Open** | 0016 |
| Command-line tool and guide | `create` and `check`, and a guide written so that an agent can follow it | Design 6.12 |

### Stage 4: shared sessions

All **Designed**.

| Part | What it does | Decided in |
|---|---|---|
| Relay | A Rust server speaking WebSockets, in one container. It connects people, forwards messages and stores nothing | 0005, 0017 |
| Session client | Lobby's side: connects outward to a relay, reconnects by itself, encrypts every message | 0005 |
| Session host | Runs the microapp's `host.js`, which holds the session's state. Where in Lobby it runs is **Open** (experiment 5) | 0005 |
| Invitation | A link carrying the relay's address, the session, the microapp and its version, and the session key | 0005 |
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
| The board: which widgets, their order and sizes | The main process, changed only through the eight commands (0021) | The board page, which draws it and owns nothing |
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
  participant W as Glance widget, a sandboxed frame
  H->>S: A hook fires, with its payload on standard input
  S->>E: Posts the payload to the address in Lobby's own file
  E-->>S: 200 with an empty body, never a decision
  E->>N: The payload
  N->>G: A glance event with no prompt text and no tool input
  G->>L: The sessions changed
  L->>W: The session records, only if the glance holds the sessions permission
  Note over E: A wrong token, a browser origin or a foreign host gets 403
  Note over S: With Lobby closed the script exits at once and prints nothing
```

### A task asks for permission

A task started from Lobby through Claude Code. **Planned** (Tasks 12 and 13), and it rests on experiment 4.

```mermaid
sequenceDiagram
  participant W as Task view
  participant C as Claude Code connector
  participant P as The claude program
  participant A as Local approval endpoint
  participant B as Permission broker
  participant G as Glance store
  W->>C: Start a task with a prompt, a folder and a mode
  C->>P: Starts it with the isolation flags and a private file naming the approval address
  C->>G: Started and prompted, as a Lobby task
  P-->>C: Streamed output
  P->>A: May I make this edit
  A->>B: A pending request
  B->>W: A prompt showing the tool and the file path or command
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
| Lobby's own folder: `opens.log` | One date per day Lobby was started | | Record of opens, Task 22 |
| Lobby's own folder: `snapshot.json` | Session ids, folder paths, titles and states, saved on quit | Owner only | Sessions service, Task 22 |
| Lobby's own folder: `board.json` | The widgets on the board, their order and sizes | Owner only | Commands, Task 23 |
| Lobby's own folder: `grants.json` | Which permissions each microapp holds | Owner only | Grants, Task 23 |
| Lobby's own folder: `config.json`, two more fields | The Lobby connector's port and secret, made when its switch is first turned on | Owner only | Connector, Task 29 |
| The file that holds a harness's MCP servers | Lobby's one entry, beside the person's own. Which file, and how the entry is added, is what experiment 8 finds | The file's own | Connector's installer, Task 29 |
| A temp folder made for one task | The file naming that task's approval address | Owner only, deleted when the task ends | Claude Code connector, Task 12 |
| `~/.claude/settings.json`, `~/.cursor/hooks.json`, `~/.codex/hooks.json` | Lobby's hook entries, beside the person's own | The file's own | Hook installer, Tasks 10, 15, 18 |
| Beside each of those: `<file name>.lobby-backup` | The file as it was before Lobby's first change | | Hook installer, the first time only |
| Each microapp's folder and data | **Designed.** Where they live is left to the builder (design section 12) | | Stage 3 |

**Never written:** a harness login, key or token; prompt text; tool input; the person's email address.

## 8. What it is built with

| Part | Built with | Decided in |
|---|---|---|
| The app | Electron and TypeScript, with no runtime package and no framework. macOS only in v1 | 0010, 0020 |
| Microapps and the toolkit | Ordinary web pages and JavaScript | 0001 |
| Tools | The WebMCP way of declaring tools, with a call Lobby supplies itself | 0004 |
| Reaching Claude Code | Starting the installed, unmodified program | 0003 |
| Reaching Cursor and Codex | The Agent Client Protocol, with a client of Lobby's own | 0002, 0013, 0020 |
| Reaching outside sessions | The Model Context Protocol, served by a small server of Lobby's own | 0004, 0020, 0021 |
| The relay | Rust, WebSockets, one container | 0017 |
| Direct connections | The web engine's own peer-to-peer data connections | 0006 |
| Tests | Unit tests, generated-case tests and end-to-end tests of the real app | Plan header |
| Footprint | The core, with an empty board, measured against an empty shell, with limits on memory, idle processor use and start time. A microapp's use is shown, not limited | 0018, 0020 |

Exact versions are in the plans' headers.

## 9. What is not settled

| Question | What settles it |
|---|---|
| Can a permission request from a started `claude` program be shown in Lobby, and which flags keep a task from inheriting the person's own rules? | Experiment 4 (plan Task 1) |
| Do the "needs you" hooks fire in the desktop app as well as the terminal? | Experiment 3 (Task 2) |
| How is a microapp's page isolated: its own view, or a sandboxed frame? | Settled on 2026-12-01: a sandboxed frame for a widget and a view for a full page (experiments 2 and 7, record 0019) |
| Does a session started outside Lobby load Lobby's tools from the person's own harness configuration, in the terminal and in the desktop app, and how should the entry be added? | Experiment 8 (widget board plan Task 21) |
| Where in Lobby does `host.js` run, and do direct connections open across two networks? | Experiment 5 (Task 4) |
| Can a started `claude` program follow a meeting transcript, and at what cost? | Experiment 1 (Task 5) |
| Which Cursor hook events may Lobby listen to, and does a Cursor task run on the existing login? | Experiment 6 (Task 5b) |
| Is a task one prompt and one result, or a session with several turns? | The results gate (Task 6, step 2a) |
| Where does a direct command run, how is each one approved, and how does it relate to a microapp's local program, which v1 does not run? | The stage 3 plan (0016) |
| The exact names in the manifest and the toolkit | The stage 3 plan (design section 12) |
| The main relay's caps, its capacity target, and who operates it | The stage 4 plan (0017) |
| Signing, notarising, updating and fully removing the app | Not in any plan. Open items 6 and 7 in the threat model |

## 10. Where to read more

| For | Read |
|---|---|
| What v1 is and is not | The [design](superpowers/specs/2026-11-25-lobby-design.md) |
| Why each choice was made | The [decision records](adr/README.md) |
| What is built first, file by file | The [plan for stages 1 and 2](superpowers/plans/2026-11-25-lobby-stage-1-2.md) |
| What Lobby defends and what it does not | The [threat model](security/threat-model.md) |
| What is done and what is ready | `node scripts/tracking/track.mjs status`, described in the [tracking notes](../scripts/tracking/README.md) |
