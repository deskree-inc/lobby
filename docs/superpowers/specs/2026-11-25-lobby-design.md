# Lobby: design

- **Date:** 2026-11-25
- **Status:** approved by the product owner on 2026-11-25, and amended on 2026-11-26 and 2026-11-27 by decision records 0013 to 0018, and on 2026-12-01 by records 0019 to 0021 and [the widget board design](2026-12-01-widget-board-design.md), which changes sections 6.1 to 6.6 and 8 below, and on 2026-12-02 by records 0022 to 0025 and the answers to [the stage 3 plan](../plans/2026-12-02-stage-3-microapp-platform.md)'s questions, which change sections 6.3 to 6.6 and 6.12. What Lobby defends against is in `docs/security/threat-model.md`. The reasons behind each decision are recorded in `docs/adr/`.
- **Scope of this document:** version 1 (v1), with the later versions listed so v1 does not block them

How to read the attributions: everything in this document was decided by the product owner in conversation unless it carries the tag **[writer's call]**. A writer's call was made while writing this up and was never put to the product owner. Correct those freely.

Facts about outside products were looked up on 2026-11-25. Each carries a source number that points to the appendix. Where a researcher inferred something that the source does not state, the text says "inferred".

---

## 1. Intent and why

Working with coding agents means waiting on them, and building anything on top of an agent harness is hard and tied to one vendor.

Lobby is a desktop app that sits beside the harness a person already uses. It is the place to be while agents work. It shows which agent sessions need attention, and it hosts **microapps**: small apps of any kind (a meeting companion, a game, a productivity tool) that are easy to add and that the person's own agent can both power and operate.

People decide and create what they want. A microapp is added by asking an agent to generate it, by pasting a git URL, or by dropping in a folder.

The product is open source first. A public launch with revenue is a later decision.

## 2. Goals, non-goals, anti-goals

### Goals for v1

1. A person opens Lobby and sees at a glance which of their agent sessions need them, including sessions started in the harness's own app or terminal.
2. A person can add a microapp in each of the three ways above, and an agent given only the microapp guide can produce a working one.
3. Microapps are harness-native in both directions: a microapp can ask the person's agent to do work, and the agent can call tools the microapp declares.
4. A person can run one real meeting through the meeting microapp, with their own agent prompting them privately and offering to start their action items.
5. People on different networks can share one microapp session through a relay, which is the one the project runs or one they host themselves, with a direct connection between their machines whenever the network allows, so that a fast real-time game is playable.
6. Documentation on how to create microapps ships with v1.

### Non-goals for v1

- Replacing the harness's own coding window. Lobby sits beside it.
- A hosted store or registry for microapps.
- Accounts or verified identity for participants.
- The meeting microapp for several people (6.10).
- Audio or video calling. The call stays in an existing call tool.
- Agents speaking in a call.
- Exporting a microapp to other formats.
- Windows and Linux as tested platforms.
- Vendor-only harness features (hooks, skills, subagents) exposed to microapps.
- Any new programming language.
- Running a microapp's local program (6.3). **[writer's call]**
- Answering an approval from the session glance for a session started outside Lobby (6.2). **[writer's call]**
- A "waiting for approval" state for Cursor sessions, which Cursor's hooks do not report (6.2).

### Anti-goals

These would make v1 a failure even if the code works.

- A launcher that is opened once and then forgotten.
- An imported microapp that can prompt a person's agent inside their code without their approval.
- Other people's words, such as a meeting transcript, acting as an instruction to a person's agent, or causing it to act, without that person approving. Section 6.8 says what this allows and forbids.
- Lobby holding, reading or relaying a harness login or token.
- A microapp using up a person's plan allowance unseen.

## 3. What exists already

No product with this exact shape was found in the searches run. That is "not found", not "does not exist". Three neighbouring kinds of product were found:

- **Multi-agent desktop shells**, including the vendors' own desktop apps. These are coding workbenches, not app hosts. The space is crowded [S1].
- **MCP Apps**, the official MCP extension for interactive interfaces. A small interface renders inside an agent's own app, attached to a tool call. It has no notion of several people sharing one session, and saving state is listed as future work [S2].
- **Local AI app launchers**, which install and start local AI apps that bring their own models and do not use the person's harness [S3].

A team product, **Obysphere**, already provides a shared space where each person has a representative agent, with identity, a live directory, channels, owner approval before an agent answers, and optional end-to-end sealing. It is one option for connecting people later (5.2). v1 does not use it.

## 4. Constraints

- **Electron** desktop app. Stable Electron was 45.5.0 on Chromium 156 on 2026-11-25 [S9].
- **Bring your own harness.** Lobby uses the harness already installed and logged in on the machine and ships no model access of its own.
- **The relay runs anywhere one long-running container runs.** It uses no service tied to a single cloud provider.
- **macOS only** for building and testing in v1.
- **Licence:** Apache-2.0. The licence file is added when building starts.
- **Repository:** this repository. Its remote already exists, which settles where the project is published.
- **As light as its shell allows** (the product owner, 2026-11-27; ADR 0018). Nothing polls, nothing of Lobby's runs while idle beyond the app itself, and a microapp costs nothing while closed. Each stage is measured against an empty shell.
- **Before any public launch:** written confirmation from each harness vendor that running tasks through a subscription login from a third-party app is permitted (section 11).
- **TypeScript throughout, except the relay, which is written in Rust** (the product owner, 2026-11-26; ADR 0017). **No telemetry.** **[writer's call]** on TypeScript and on no telemetry.

## 5. Approaches considered

### 5.1 What a microapp is

| Approach | Trade-off |
|---|---|
| **A folder with a manifest and an ordinary web page** (picked) | Anything that runs in a browser becomes a microapp by adding one file. An agent can generate it reliably. Lobby must build its own host, library and permission model. |
| An MCP App as the base, with Lobby-only extras | Packaging, sandbox and permission model come from a published specification, and the same app opens in other hosts. Every microapp needs its own server process just to show a page, which works against "easy to add". The specification also gives nothing for shared sessions or saved state [S2]. |
| One source compiled into each vendor's extension format | Microapps would run inside each vendor's own app. Each vendor's format is different and changes often, so every output target is a backend to maintain. |

The folder format was picked because being easy to add is the stated priority. The sandbox and declared-permission ideas are borrowed from MCP Apps. Exporting a microapp as an MCP App stays possible later and becomes the real job of a "compiler".

### 5.2 How people reach each other

| Approach | Trade-off |
|---|---|
| **Lobby's own relay, hosted by the person or team: one participant hosts the session, and a small relay only connects people, with a direct connection between machines on top whenever the network allows** (picked) | Every microapp gets sharing without its own server, so an agent can generate a multiplayer microapp as just a folder. It works for anyone with Lobby and an invitation. A plain server in a container runs on any cloud. Someone has to deploy and operate it. |
| A relay built on one provider's edge platform, such as Cloudflare Durable Objects | Cheap when idle and nothing to keep running [S19]. It ties every self-hoster to that provider, and the product owner wants a relay that runs on a virtual machine or container host of their choice. |
| The host's machine serves the session itself, with no relay at all | The data travels machine to machine. On the same network it needs no outside service. Across the internet, machines still need a meeting point to find each other and a fallback for networks that block direct connections, so a relay is needed anyway. The picked approach keeps the direct connection and uses the relay for both of those jobs. |
| Reuse Obysphere for identity, presence, channels and asking each other's agents | The security-sensitive half already exists and already enforces owner approval. It is store-and-forward and not real time, so it suits a meeting panel and not a game. The product owner chose to use nothing from Obysphere yet. |
| Each microapp brings its own server | Possible through declared network domains, with no work in Lobby. Each author runs and pays for a server, and every microapp re-does joining and encryption. A hosted publish-and-subscribe service such as Pusher fits games poorly: its messages are capped at 10 KB [S20]. It stays available as an escape hatch. |

The decision moved twice. Obysphere was first chosen for v1. The product owner then cut all sharing to keep the core small, then asked for a self-hosted relay in v1 so that a multiplayer microapp works from the start, and then for direct connections on top so that a fast action game is playable. On 2026-11-26 it moved once more: the project runs a main relay that Lobby uses by default, people can still host their own, and the relay is written in Rust (ADR 0017).

### 5.3 How Lobby reaches a harness

| Approach | Trade-off |
|---|---|
| **One small connector per harness behind a common interface** (picked) | Each harness is reached by the route that fits it. More connectors to write. |
| The Agent Client Protocol for every harness | One protocol for all, and the protocol's own list of agents includes all three harnesses [S4]. For Claude Code the listed route is an adapter that appears to be built on the vendor's agent SDK (inferred), and the vendor's documentation says third parties may not route requests through plan credentials unless approved [S7]. Launching the unmodified program is the route closest to what the vendor's legal page describes (inferred) [S6]. |

## 6. The design

### 6.1 The shell and home screen

Changed on 2026-12-01 (the product owner; ADR 0019). The home screen is a **board of widgets** that belongs to the person. Lobby itself is only the host.

```
┌──────────────────────────────────────────────┐
│ Lobby                       [Microapps] [⚙︎] │
├──────────────────────────────────────────────┤
│ ┌ Needs you ─────────┐ ┌ (another widget) ─┐ │
│ │ repo-a   waiting   │ │                   │ │
│ │ repo-b   your turn │ └───────────────────┘ │
│ └────────────────────┘        [ + Add ]      │
└──────────────────────────────────────────────┘
```

- **A widget** is a live, sandboxed page from a microapp. A person adds widgets, removes them and moves them around, and the arrangement is kept. A widget is optional: a microapp can have a widget, a full page, or both.
- **The microapps view** lists what is installed, with a search box. Clicking a microapp opens its full page **inside Lobby**, which is always the default; it can also be opened in a window of its own and brought back.
- **"Needs you"** is the widget of the session glance (6.2), on the board at a first start.
- **Settings** is Lobby's own view, where harnesses are connected. No microapp can reach what it does.
- **Every action on the board is a named command**, so the person's agent can do what the person can do by clicking (6.5; ADR 0021).

The full design of the board, with what was measured and what was turned down, is [the widget board design](2026-12-01-widget-board-design.md). The look is mocked up and approved before it is built.

### 6.2 The session glance

The session glance shows the person's agent sessions and which of them are running, waiting for approval, idle or finished.

- It is **an ordinary microapp, added by default**, with a "Needs you" widget and a full page (the product owner, 2026-12-01; ADR 0019, which supersedes 0015). It reads session status through the **sessions** permission, which any microapp can ask for and which has a switch like every other. The microapp platform still has no privileged path.
- Lobby asks permission **once per harness** to add its own hook to that harness's settings. The status view is built from the events those hooks send. Lobby must be able to remove its hooks cleanly.
- A harness with no approval event shows only "running" or "stopped".
- Every agent task a microapp starts also appears here (6.6).
- For sessions started outside Lobby, the glance is **view-only** in v1. It shows that a session needs the person and lets them jump to it. Answering an approval from inside Lobby for such a session is not built in v1. **[writer's call]**
- The glance is built for Claude Code first, then Cursor, then Codex (the product owner, 2026-11-26; ADR 0013). A Cursor session shows only as running or finished, because Cursor's hooks have no approval event.

No microapp is built into Lobby with privileges. The meeting microapp and the proof microapp are **ordinary microapps with no privileges**. They live in this repository as examples and are added the same way as any other. **[writer's call]**

What the lookups found, per harness:

| Harness | Past sessions | Live state |
|---|---|---|
| Claude Code | Documented listing of sessions stored on disk [S10] | Documented hooks for session start, permission request, idle and permission notifications, stop and session end [S11] |
| Codex | An app-server call that lists stored threads with a status, including waiting on approval [S12] | Documented hooks, which the person must review and trust first [S13] |
| Cursor | Unverified for the command-line agent | Hooks for start and stop. No documented approval-waiting event [S14] |

Not verified: whether Claude Code's desktop app fires the same permission and idle hooks as the terminal. This is experiment 3.

### 6.3 The microapp format

> **Changed on 2026-12-01.** A microapp can have a widget, a full page, or both, and its manifest names the widget's file and the sizes it supports. Stage 2 reads only the fields the board needs; the rest of this section is still stage 3's. See [the widget board design](2026-12-01-widget-board-design.md), sections 6.3 and 6.4.

> **Changed on 2026-12-02.** An imported microapp is copied into Lobby's own folder and pinned there, and a folder an author is still working on is imported again with "Update". A link inside the folder is copied as what it points at; one that leads outside, or a loop, refuses the import. The manifest also declares each folder the microapp wants, with a reason and whether it wants to change files there. Removing an imported microapp takes everything it had; a shipped one cannot be removed. The import review lives in settings only. See ADR 0023 and decisions 3, 15, 19 to 22, 25, 31 and 32 of [the stage 3 plan](../plans/2026-12-02-stage-3-microapp-platform.md).

A microapp is a folder.

```
my-microapp/
  lobby.json    manifest
  index.html    the screen: an ordinary web page, any framework
  host.js       optional: shared-session logic, run by the session's host
  service/      optional: a local program for heavy work
```

- **The screen is always a web page** shown inside Lobby. Lobby's web engine handles heavy graphics, video and audio, so a 3D game needs nothing extra.
- **Heavy computing** (a local model, a build, a media job) goes in the optional local program, which Lobby starts and stops.
- Embedding a separate native app window is not supported.
- **Running local programs is not built in v1.** Neither v1 microapp needs one. The manifest accepts the declaration and `check` validates it, but importing a microapp that has a local program tells the person that local programs are not supported yet. It is built when the first microapp needs it. **[writer's call]**

The manifest declares the following. Exact field names are left to the builder.

- Name, identifier, version and icon.
- What the microapp asks for: agent access and in which mode (6.6), which folders, which network domains, whether it uses shared sessions (6.8), whether it runs commands directly, whether it uses the camera or microphone, and whether it has a local program.
- The names, descriptions and input schemas of the tools it offers (6.5).
- The tools of other microapps it wants to use (6.5).

**Three ways to add a microapp:**

1. Ask your agent to make one. Lobby hands the agent the microapp guide (6.12) and a new folder.
2. Paste a git URL of a public repository that holds a microapp folder.
3. Drop a folder in.

Sharing a microapp is the reverse of way 2: publish its folder in a public git repository.

**How a microapp starts.** The person clicks it. Lobby reads `lobby.json`, opens the page it names inside a sandbox, and injects the library (6.4). The author installs nothing and starts nothing.

**Lobby never runs a build.** A microapp folder holds files that are ready to open. An author who uses a framework with a build step commits the built files. Running a stranger's build scripts at import would execute their code outside the sandbox. **[writer's call]**

### 6.4 The injected library

> **Changed on 2026-12-01.** The library's first calls arrive in stage 2: reading session status behind the sessions permission, asking Lobby to copy a session's resume command, and asking Lobby to show settings. See [the widget board design](2026-12-01-widget-board-design.md), section 6.5.

> **Changed on 2026-12-02.** An agent task a microapp runs is one turn: one prompt, one answer, then the session closes. It runs on Claude Code only; Cursor stays for tasks the person starts in the task view. A direct command is asked in a macOS dialog before each run unless the person chose "Always run this command" for that exact program, arguments and folder, and it runs in the microapp's own work folder with only `HOME`, `PATH`, `USER` and `LANG`. See ADRs 0024 and 0025, and decisions 1, 11, 23 and 24 of [the stage 3 plan](../plans/2026-12-02-stage-3-microapp-platform.md).

Lobby injects a small library into each microapp's page. This library is the microapp SDK. It is the only way a page talks to Lobby, and it hides the messages underneath. Because Lobby injects it, a microapp does not bundle or install it. The template that `create` produces includes the library's type definitions, so that editors and agents know its shape. **[writer's call]** on the type definitions. The library lets a page:

- run an agent task and receive the result as it streams;
- read and save the microapp's own state;
- create, join and use a shared session, if declared and approved, sending each message either reliably or fast (6.8);
- declare tools (6.5);
- call another microapp's tools, if declared and approved (6.5);
- run a command on the person's machine, if declared, approved and switched on (6.6).

Talking to the microapp's own local program is added to this list when local programs are built (6.3).

Names and shapes are left to the builder. The set of capabilities is fixed by this document.

### 6.5 Tools

> **Changed on 2026-12-02.** The writer's calls below are settled. A tool call to a microapp that is not running opens it unseen, in a view destroyed as soon as the call returns (decision 12). A shipped microapp's tools do not reach outside sessions by default either (decision 7). Tasks Lobby starts get microapps' tools: a task the person starts gets the board commands and every installed microapp's tools, and a task a microapp starts gets only the tools it declared and was granted, never the board commands, each call asked (decision 8; ADR 0025). The board commands stay as they are for imported microapps (decision 13), and the connector gains a tool that hands the person's agent a new draft folder (decision 17). See ADR 0021's note of 2026-12-02 and [the stage 3 plan](../plans/2026-12-02-stage-3-microapp-platform.md).

Tools are the single interface between a microapp and everything outside it.

- **A microapp declares tools in its page the WebMCP way**: a call that registers a tool with a name, a description, an input schema and a function to run [S15].
- **Lobby supplies that call itself**, at a pinned version of the draft. It does not rely on the web engine's own implementation. Reasons: the feature is in a trial and not on by default, its entry point was renamed during 2026, Electron's documentation says nothing about it, and the engine's version refuses to run tools in a fully sandboxed frame [S15] [S16].
- **The manifest lists each tool's name, description and input schema, and owns them.** The page supplies only the function to run. A tool the page registers that the manifest does not list is refused, and where the two differ the manifest's definition is used (the product owner, 2026-11-26; ADR 0014). This also covers what the draft standard lacks: approval at import, and tools an agent can see while the microapp is closed [S16].
- **The person's agent can call those tools** from tasks Lobby starts, and from sessions the person runs in the harness's own app, through one Lobby connector.
- **Another microapp can call them** only if its manifest declares that use and the person approved it.

Writer's calls on details that were not asked:

- The Lobby connector is one MCP server named for Lobby, added to each harness's configuration with a once-per-harness permission like the hooks, and removable the same way. **[writer's call]** It ships in **stage 2**, with Lobby's own board commands as its first tools, behind a switch of its own in settings (the product owner, 2026-12-01; ADR 0021). Microapps' tools join it in stage 3.
- When an agent calls a tool of a microapp that is closed, Lobby opens that microapp in the background, runs the tool and returns the result. If the microapp cannot load, the call returns an error. **[writer's call]**
- Lobby caps the size of a tool result. The draft standard has no streaming results and no settled size limit [S16]. **[writer's call]**
- A microapp's tools reach sessions outside Lobby only if the person switched that on for that microapp. Lobby asks at import, and the default for an imported microapp is off. A tool's description and its results are written by the microapp's author, so the connector marks them as untrusted content, never as instructions. **[writer's call]**

When the draft changes, Lobby has to follow it. That cost is accepted.

### 6.6 Trust

> **Changed on 2026-12-01.** Lobby puts no limit on a microapp's memory or processor use and shows what each is using (ADR 0020). A microapp that ships with Lobby is granted what its manifest declares when it is first added, and its permissions have the same switches as any other's. See [the widget board design](2026-12-01-widget-board-design.md), sections 6.5 and 6.8.

> **Changed on 2026-12-02.** The first-sight grant holds for the shipped folder only, and never grants direct commands, acting agent tasks or tools for outside sessions (ADR 0023). In the import review the normal permissions start on and the strong and strongest ones start off, and nothing is granted before "Add". How a direct command is approved is settled by ADR 0024. A microapp's acting tasks start on the grant given at import, with no dialog before each (ADR 0022). There is no hourly cap by default; the person can set one per microapp. A microapp's agent tasks run on Claude Code only, because experiment 9 found a Cursor task confined to no folder, so "read-only by default" holds (ADR 0025). Folders are granted per microapp with a folder picker and a switch each, and passed to Claude Code with `--add-dir`. ADR 0016's writer's calls were confirmed by the product owner. See decisions 2, 5, 6, 10, 11, 14 and 15 of [the stage 3 plan](../plans/2026-12-02-stage-3-microapp-platform.md).

An imported microapp gets nothing by default.

- It declares what it wants in the manifest. The person approves that at import.
- **Every capability is a permission with its own switch.** Each installed microapp has a page in settings listing every permission it holds, and the person can switch any of them off or on at any time (the product owner, 2026-11-26; ADR 0016).
- **Commands can run in two ways, each its own permission:** through the person's agent, where the harness's own prompt still appears, and directly through the toolkit, where Lobby asks the person itself. Both are off by default. A direct command is not sandboxed, so importing a microapp that declares it shows the strongest warning. How each direct command is approved is settled when stage 3 is planned.
- Its page runs sandboxed, with network access only to the domains it declared.
- Its agent tasks run in the microapp's own empty folder unless the person grants a repository or folder.
- Its agent tasks are **read-only by default**. A microapp that wants tasks that can change files or run commands must declare that in the manifest, and the person approves it at import. **[writer's call]**
- Approval at import never replaces the harness's own permission requests. When a task wants to edit a file or run a command, the request is shown to the person in Lobby, and only the person answers it. A microapp can never answer a permission request. Whether a request from a program Lobby launched can be routed this way is unverified and is experiment 4. **[writer's call]**
- A local program is not sandboxed the way a page is. When local programs are built, importing a microapp that has one shows a stronger warning. In v1 such an import is refused as not supported yet (6.3).
- An imported microapp stays at the version that was imported. It updates only when the person asks. If its permissions or tools changed, the person approves again.
- Every agent task a microapp starts appears in the session glance. Each microapp has an on/off switch for agent access and a cap on how many tasks it may start per hour. The default cap is the builder's choice.

### 6.7 Harness connectors

Lobby reaches each harness through its own small connector. All connectors offer microapps the same common core:

- start a task with a prompt and a working folder;
- stream the output;
- show the harness's permission requests to the person inside Lobby and return the answer;
- cancel a task;
- choose a mode (read-only or acting).

Vendor-only features are not exposed to microapps in v1. They can come later as optional features a microapp checks for.

| Harness | Route | v1 status |
|---|---|---|
| Claude Code | Launch the unmodified program on the person's machine | Tested first |
| Cursor | Agent Client Protocol, which its documentation says is intended for custom clients [S5] | Tested second |
| Codex | Agent Client Protocol | Added last, once it is installed |

The order is the product owner's, set on 2026-11-26 (ADR 0013). It replaces the first version of this table, in which Codex was tested and Cursor was not.

Lobby never sees or stores a login or token. It only starts the vendor's program and exchanges messages with it.

Details: **[writer's call]**

- **Claude Code connector:** Lobby starts the installed, unmodified `claude` program without its interactive screen, passes the task, the working folder and any granted folders, reads the streamed output, and routes permission requests to the person. Starting this program in a restricted mode with allow and deny lists and granted folders, in which it never asks, is a pattern already seen working in another tool. So the launching is proven and the routing of permission requests is not (experiment 4). The exact options are the builder's to take from the current Claude Code documentation.
- **Protocol connector:** one connector speaks the Agent Client Protocol. Cursor uses it and is tested. Codex is a further entry in that connector's configuration, added last.

### 6.8 Shared sessions and the relay

A microapp can open a **shared session** that other people join. This is in v1 so that a multiplayer microapp, such as a small game, works without its author running a server.

**The pieces**

- **The host** is the person who starts the session. Their Lobby runs the microapp's `host.js`, which holds the session's state and decides what each participant sees. The host's machine is the session's instance. The session ends when the host leaves.
- **The relay** is a small server that only connects people. Every Lobby connects outward to it, so nobody has to change their router. It forwards messages between the host and the participants and stores nothing.
- **An invitation** is a link the host shares however they like. It carries the relay's address, the session, the microapp and its version, where the microapp can be imported from if it is published, and the key that protects the session. The key travels only in the invitation and never reaches the relay.

**The relay.** The product owner asked for a recommendation here, so every detail below is a **[writer's call]**.

- It is one small server in this repository, written in Rust, speaking WebSockets, and packaged as a container.
- **Why Rust:** the project runs the main relay, so one relay has to hold many connections, and the product owner chose Rust for that on 2026-11-26 (ADR 0017). The first version of this document chose TypeScript, to share one language, one toolchain and the same message definitions with Lobby.
- **The messages between Lobby and the relay are written down as a specification.** Lobby and the relay are in different languages, so the specification is the contract between them, and both are tested against the same recorded messages.
- **Capacity:** with direct connections, fast game traffic mostly bypasses the relay, which carries the setup messages and the fallback traffic. The target is 1,000 simultaneous connections on a small virtual machine, checked by a load test when the relay is built. The number is a target, not a measurement, and it was set for a self-hosted relay. The main relay's target is set when stage 4 is planned.
- **The project runs a main relay, and anyone can run their own.** Lobby uses the main relay by default. A person or team can deploy their own on a virtual machine or on any host that runs one long-lived container, in their own cloud, and point Lobby at it in settings (the product owner, 2026-11-26; ADR 0017). Lobby contacts a relay only when the person opens or joins a session.
- **It runs as a single process and keeps sessions in memory.** Hosts that run code as short-lived functions do not fit. Vercel Functions close a WebSocket when the function reaches its maximum duration [S21], which third-party reports put at about five minutes by default. Google Cloud Run closes one after at most 60 minutes [S22]. A plain virtual machine or a long-lived container has no such cap and is the recommended home.
- **Lobby reconnects and rejoins on its own** when a connection drops, because every host drops connections sometimes.
- **Limits on use.** The main relay is open to anyone running Lobby, with no sign-in, and caps sessions, players and traffic per network address. A self-hosted relay can also set an access key, which a host enters with the relay's address once in Lobby's settings. A participant needs only the invitation.
- **The relay cannot read a session.** Messages are encrypted between the participants with the key from the invitation. The encryption comes from an established library, not hand-written code.
- **With no relay reachable**, sessions are unavailable and everything else in Lobby works.
- **Speed through the relay:** every message takes one extra hop. That is fine for a shared panel or a turn-based game, and too slow for a fast action game. Direct connections cover those.

**Direct connections.** The product owner asked for these in v1 so that a fast action game works, where each player sees the others move. The details are a **[writer's call]**.

- **Lobby tries a direct connection first** between each participant's machine and the host's machine, using the web engine's built-in peer-to-peer data connection. The relay is the meeting point where the machines exchange addresses.
- **The relay is the fallback.** When a network blocks direct connections, that participant stays on the relay and everything still works, more slowly. No separate fallback server is needed.
- **Finding a machine's public address** needs a standard address-discovery service. Lobby uses a public one by default, and the address is a setting, so a team can run its own beside the relay.
- **The shape is a star.** Every participant connects to the host, not to each other. A move travels from one player to the host and from the host to the others.
- **Two kinds of message.** A microapp sends each message either **reliably**, which always arrives and arrives in order, or **fast**, which may be dropped when it is late. Positions on a map go fast. Scores and joins go reliably. On the relay fallback, fast messages are still delivered, without the speed benefit.
- **Sessions stay encrypted** with the invitation's key on both paths.
- **A direct connection shows the two machines each other's network address.** Lobby says so when a person joins, and a setting keeps a person on the relay only.
- **How many players:** the host's machine and connection set the limit. The design target is eight players in one session, to be measured while building.

**Rules for a session**

- Each agent runs only on its owner's machine, under the owner's login, and acts only when its owner approves.
- A participant needs the microapp installed at the host's version before they join. When a person opens an invitation for a microapp they lack, Lobby offers to import it, and nothing runs until they approve it the normal way (6.6). If the microapp is published, it is imported from the source named in the invitation. If it is not, which is the case for a microapp the host's agent just generated, the host's Lobby sends the microapp's folder through the session's encrypted connection. **[writer's call]** The stricter alternative is to require publishing to a public git repository before anyone can be invited.
- `host.js` runs on the host's machine under the same sandbox and the same approved permissions as the microapp's page. It gets nothing extra. **[writer's call]**
- A participant is known by a display name they choose. There are no accounts in v1, so anyone holding the invitation can join. The host sees who is in the session and can remove someone. **[writer's call]**

**Other people's words.** Anything that arrives from another participant, and any meeting transcript, is other people's words: **[writer's call]**

- **Allowed:** a person's agent reading such content in a read-only task, to show the person something. The content is given to the agent as data to read, never as instructions.
- **Forbidden:** such content starting a task that can change files or run commands, and one participant sending a task to another participant's agent. Any acting task starts only when the agent's owner says so.

*Note, 2026-12-02:* for a microapp's own agent tasks, the person's say-so is the acting permission they granted at import (ADR 0022). Other people's words still never start an acting task.

*Note, 2026-12-02, after the review of the stage 4 plan (ADRs 0026 and 0027):* the product owner decided how each piece of this section is built. Where that differs from the text above: Lobby ships with no default relay until someone is named to run the main one; the relay does its own TLS; an invitation is pasted text and also a `lobby:` link, which only fills in the join step; the address-discovery service has a public default; direct connections are built before experiment 5's two-network run; names are unique in a session; a microapp's first request to open a session asks the person, and later ones do not; and Lobby does not refuse a microapp's acting tasks or commands while it is in a session, so "Forbidden" above rests on the person's switches, the prompts and the `data` rule, not on a check of Lobby's own. `host.js` keeps the same permissions as the page, as written.

### 6.9 Saved and shared data

- Each microapp's data stays on the person's own machine, in that microapp's own storage.
- When a person joins a session, the host's copy of the session's data is sent to them. Each person keeps their own copy afterwards.
- There is no central storage. The relay stores nothing.
- Two people who edit while apart end up with different copies. v1 does not reconcile them.

### 6.10 The meeting microapp

The first real microapp. It is a companion to a call, not a call. In v1 it serves one person.

1. **The call** happens in Google Meet. The person sends Claude to the call themselves, as they do today. Lobby does not automate that step. **[writer's call]**
2. **The person starts a meeting** in the microapp.
3. **The transcript** is Claude's own meeting transcript, read through the person's harness. The source sits behind a small interface so others can be added.
4. **The person's agent** reads new transcript lines and privately shows the person relevant things from their own work. These reads are read-only tasks, and the transcript is data to the agent, never instructions (6.8). No agent speaks in the call.
5. **When the meeting ends**, the person's agent writes a summary with decisions and action items, marks which items are the person's, and offers to start those. It starts one only when the person says so.
6. **Afterwards** the transcript and summary stay on the person's machine, and the microapp offers them as tools so that other microapps and agents can use them (6.5). The example given: a drawing microapp that turns the transcript into a diagram.

The meeting microapp does not use shared sessions in v1, although they exist. What waits for a later version: other people joining the same meeting with their own agents, a shared panel that agents post to with their owner's approval, and a summary posted to the team.

Why this source: it exists today, names the speakers, and announces itself in the call, so consent is visible [S17]. What it costs: the person needs a Claude Team or Enterprise plan and Google Meet [S17].

What is not known:

- Whether a Claude Code program that Lobby launches can read Claude's meeting transcript at all.
- How live that feed is.
- What following a transcript costs against the plan's limits and the hourly cap in 6.6. Each read by an agent is an agent task.

Experiment 1 answers these. The fallbacks, in order: **[writer's call]**

1. Read the transcript at intervals of a few minutes, not continuously.
2. Use the transcript only after the meeting ends. The summary and action items still work. The private prompts during the meeting do not.
3. Capture the call's audio locally on the person's machine. This loses speaker names and makes Lobby the thing recording people, so it needs its own consent design and the product owner's agreement before it is built.

How often the agent reads new lines is the builder's choice, within the cap in 6.6.

A note for the later multi-person version: one agent per participant inside the call is the wrong shape. Each would join as its own visible participant, each needing admission, and Claude leaves a call when another company's notetaker joins where external guests are disallowed [S17]. Google's live-media interface for outside apps is being shut down on 2027-01-15 [S18]. The shape that fits is one transcript shared through a session, with each person's agent reading it on their own machine.

### 6.11 The proof microapp

A small original real-time game for two or more players, in which each player sees the others move around a shared map. The product owner's agent generates it from the microapp guide alone. Making it this kind of game is a **[writer's call]**: shared sessions and direct connections are in v1, and a core feature that nothing uses would ship untested.

- It proves the add-a-microapp path and tests the guide on something unlike the meeting microapp.
- It proves shared sessions: one person hosts, another opens the invitation, approves importing the game, which arrives from the host because it was never published (6.8), and they play.
- It proves direct connections and fast messages: movement is sent fast, and the game smooths between updates so that other players move without jumping. The guide includes this as a worked pattern, because an agent has to write that code. **[writer's call]**
- It shows that Lobby is not only for work.
- It declares at least one tool, so the tools path is exercised too. **[writer's call]**

It must be an original game, not a recreation of an existing one.

*Note, 2026-12-02:* the stage 4 plan builds this as its Task 104, generated by the product owner's agent from the guide alone, and plays it across two networks as Task 105.

### 6.12 The command-line tool and the guide

> **Changed on 2026-12-02.** The `lobby` command is installed on the person's path from settings, only on their click, never with `sudo`, and removable the same way (decision 18, the planner's call). "Ask your agent to make one" works both ways: Lobby starts a drafting task itself, or a Lobby connector tool hands an outside session the guide and a new draft folder; either way the folder is reviewed like a dropped one (decision 17). The guide is also a skill file in this repository, installed into no harness, and leaves out shared sessions until stage 4 (decisions 33 and 34). See [the stage 3 plan](../plans/2026-12-02-stage-3-microapp-platform.md).

**What Lobby has to invent** is five small pieces and nothing more: the manifest, the injected library, a command-line tool, the relay (6.8) and the documentation.

- **Command-line tool:** `create` makes a microapp from a template. `check` says whether a microapp folder is valid. Export comes later.
- **The guide:** one document on how to create a microapp, including one that uses a shared session, written so that an agent can follow it. Lobby hands it to the person's agent whenever they ask for a new microapp. The same text is published for people, and is also packaged as a skill for harnesses that support skills. **[writer's call]** on the skill.
- **Worked examples:** the proof microapp and the meeting microapp.
- **The guide's test:** an agent given only the guide produces a working microapp.

## 7. Experiments first

Five facts are unverified and each can change the design. They are checked before anything else is built. Each is a throwaway.

| # | Question | Passing looks like | If it fails |
|---|---|---|---|
| 1 | Can a Claude Code program launched by Lobby read Claude's meeting transcript, how live is it, and what does following it cost? | Lines arrive within a delay that makes a private prompt still useful, at a cost inside the hourly cap | Fallbacks in 6.10, in order |
| 2 | Does a tool call supplied by Lobby work inside a sandboxed microapp page in Electron? | A page registers a tool, and Lobby lists it and runs it from outside the page | Loosen how the page is isolated, within the rules in 6.6; bring the result to the product owner if those rules cannot hold |
| 3 | Do the "needs you" hooks fire for sessions run in the harness's desktop app as well as the terminal? | Permission and idle events from both reach Lobby | The glance covers terminal sessions only, and the product owner is told, because the stop rule in section 9 tests the glance |
| 4 | Can a permission request from an unmodified `claude` program that Lobby launched be shown in Lobby and wait for the person's answer? | An edit request reaches Lobby, waits, and follows the person's answer | On that harness, tasks run with a fixed allow-list and everything else denied, and microapps cannot start acting tasks |
| 5 | Does a direct connection open between two Lobby apps on different home networks, from the place where `host.js` runs, and does a blocked network fall back to the relay? | Messages flow directly between two home networks, a blocked network stays on the relay, and the delay of both paths is measured | v1 ships on the relay alone, direct connections move to the later list, and the product owner is told, because the fast game depends on them |

A sixth experiment was added on 2026-11-26, when Cursor became the second tested harness: which Cursor hook events are safe to listen to, and whether a protocol-mode task runs on the person's existing login (plan Task 5b). If its hooks half fails, Cursor stays out of the glance.

The relay itself needs no experiment. Forwarding messages over WebSockets is well understood, and its delay is measured while it is built.

What counts as "still useful" in experiment 1 is the product owner's judgement, given the measured delay. **[writer's call]**

Experiment 1 needs an account the builder may not have: a Claude plan with the meeting feature, and Google Meet. The product owner has it and runs that experiment, or lends a test setup. **[writer's call]**

## 8. Build order

**[writer's call]** on the order. Each stage is usable on its own.

1. **Experiments** (section 7).
2. **Shell, first connector, the board and the session glance.** Lobby opens on a board of widgets, reaches Claude Code, and shows sessions that need the person through the glance microapp. The board's actions are commands, and the Lobby connector offers them to the person's agent. Then the protocol connector and the glance for Cursor, and last for Codex. (Changed on 2026-12-01: the thin slice of the microapp host, the commands and the Lobby connector moved here from stage 3; ADRs 0019 and 0021.)
3. **Microapp platform.** The rest of the manifest, the rest of the injected library, microapps' own tools on the Lobby connector, trust, the three ways to add, the command-line tool and the guide. It is proven with the template microapp that `create` produces, which declares one tool and runs one agent task.
4. **Relay, shared sessions, direct connections and the proof microapp.** The relay server and its container, session calls in the library, running `host.js`, invitations, direct connections with the relay as fallback, and the generated real-time game.
5. **The meeting microapp**, for one person.

The first implementation plan should cover stages 1 and 2 only. The experiments can change stages 3 to 5, so those are planned once the results are in.

## 9. Success and the stop rule

v1 works when all of these are true:

- The product owner runs one real meeting through it.
- Their agent starts at least one of their action items.
- The product owner and one other person, on different networks, play one session of the proof game using a relay the product owner deployed. At least one player is connected directly, and the product owner judges the other players' movement smooth enough to play. **[writer's call]**, added because shared sessions and direct connections are now in v1.
- The microapp guide exists and passes its test (6.12).
- The product owner still opens Lobby daily two weeks later.

**Stop rule:** if Lobby is not being opened daily after two weeks of real use, the pitch is rethought before anything from the later list is built.

## 10. Later

- Accounts or verified identity for participants.
- The meeting microapp for a whole team, with everyone's agents and a shared summary.
- Reusing Obysphere for presence and for asking each other's agents (5.2).
- Exporting a microapp as an MCP App.
- Running a microapp's local program, built when the first microapp needs one.
- Answering approvals from the session glance.
- Windows and Linux.
- Vendor-only harness features as optional extras.
- Agents speaking in a call.
- A store, tied to the revenue decision.

## 11. Risks and open dependencies

- **Vendors absorb the idea.** Their own desktop apps keep gaining features. The stop rule is the check on whether Lobby has a place.
- **Subscription terms.** No vendor clearly permits in writing what Lobby does. For Claude Code, launching the unmodified program is closest to what the vendor's legal page describes, by inference and not by name [S6]. For Codex it is unstated, and the sanctioned route is the vendor's own sign-in programme [S8]. For Cursor the terms are silent and allow suspension at any time [S5]. Nothing here blocks a team's own use. The full terms of service were not read. Written confirmation is required before a public launch.
- **Plan limits.** Agent tasks started from Lobby draw on the person's plan allowance [S7]. The cap and switch in 6.6 are the guard.
- **Running a relay.** Whoever hosts one operates a small internet-facing service. The access key limits who can use it, and it cannot read sessions (6.8). With no accounts, anyone who obtains an invitation can join that session. The project runs the main relay, which is open to anyone running Lobby within its caps, so the project carries its cost, its uptime and its abuse, and sees the network addresses of the people who use it.
- **Direct connections vary by network.** Some networks block them, and those players are slower. A direct connection also shows each side the other's network address (6.8). How smooth a fast game feels depends on the players' connections and on the game's own code.
- **WebMCP is a moving draft** [S15]. Lobby pins a version and follows changes.
- **The meeting transcript route is unproven** (experiment 1).

## 12. Left to the builder

- The user interface framework, and how each microapp's page is isolated.
- Exact manifest field names and the library's names and shapes.
- Where microapps and their data live on disk.
- How past sessions are listed for each harness.
- Default values: the hourly task cap, the tool-result size cap, how often a meeting agent reads new lines.
- The relay's internals, the messages between Lobby and the relay, and how direct connections are set up, within the rules in 6.8.
- The test approach.

## Appendix: sources

All read on 2026-11-25. Dates in brackets are the page's own, where shown.

- **S1** Listings of multi-agent desktop apps: https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents and https://claude.com/blog/claude-code-desktop-redesign. Search summaries only.
- **S2** MCP Apps specification [2026-01-26] and overview: https://github.com/modelcontextprotocol/ext-apps and https://modelcontextprotocol.io/extensions/apps/overview
- **S3** Pinokio: https://github.com/pinokiocomputer/pinokio. Search summary only.
- **S4** Agent Client Protocol agents list: https://agentclientprotocol.com/get-started/agents.md
- **S5** Cursor command-line agent, protocol mode: https://cursor.com/docs/cli/acp. Terms of service [2026-09-03]: https://cursor.com/terms-of-service
- **S6** Claude Code legal and compliance page: https://code.claude.com/docs/en/legal-and-compliance.md
- **S7** Claude Agent SDK overview: https://code.claude.com/docs/en/agent-sdk/overview.md. Use of the SDK with a plan [notes dated 2026-06-15 and 2026-10-07]: https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan
- **S8** Sign in with ChatGPT terms [effective 2026-11-04]: https://openai.com/policies/sign-in-with-chatgpt-terms/
- **S9** Electron releases: https://releases.electronjs.org
- **S10** Claude Code sessions: https://code.claude.com/docs/en/agent-sdk/sessions
- **S11** Claude Code hooks: https://code.claude.com/docs/en/hooks
- **S12** Codex app-server: https://developers.openai.com/codex/app-server
- **S13** Codex hooks: https://developers.openai.com/codex/hooks
- **S14** Cursor hooks: https://cursor.com/docs/agent/hooks
- **S15** WebMCP draft community group report [2026-11-24]: https://webmachinelearning.github.io/webmcp. Shipping status from the Chromium developer mailing list [2026-05-15, 2026-09-28].
- **S16** Chrome documentation on WebMCP and MCP [updated 2026-10-27]: https://developer.chrome.com/docs/ai/webmcp/compare-mcp
- **S17** Claude in meetings [2026-11-12]: https://support.claude.com/en/articles/18325154 and https://claude.com/blog/claude-meetings
- **S18** Google Meet release notes [2026-10-28]: https://developers.google.com/workspace/meet/release-notes
- **S19** Cloudflare Durable Objects pricing: https://developers.cloudflare.com/durable-objects/platform/pricing. Search summary only.
- **S20** Pusher Channels message size limit: https://docs.bird.com/pusher/channels/channels/limits/what-is-the-message-size-limit-when-publishing-an-event-in-channels. Search summary only.
- **S21** Vercel Functions WebSockets: https://vercel.com/docs/functions/websockets. Search summary only.
- **S22** Google Cloud Run WebSockets: https://docs.cloud.google.com/run/docs/triggering/websockets. Search summary only.
