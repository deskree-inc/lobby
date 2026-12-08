# Stage 3, the Microapp Platform: Implementation Plan

> **Reviewed by the product owner on 2026-12-02.** Every question the draft asked is answered below under "Decisions". Task 36 was built ahead of the review from [its own file](2026-12-02-stage-3-state-store.md) and is merged (issue #66).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a microapp something anyone can add and anyone's agent can use: the rest of the manifest, importing (the three ways to add one), a switch for every permission, a microapp's own tools on the Lobby connector, agent tasks a microapp starts, folders the person grants, outside addresses by domain, state kept through the library, direct commands, the `lobby` command, the guide, and the template microapp that proves the whole path.

**Architecture:** Everything is built on the stage 2 host and changes none of its rules. Each capability comes in up to three layers, as Tasks 23, 31 and 32 did: a pure service in the main process with no Electron (tested under Vitest alone), the host wiring that registers its calls with `handleFor` and puts them in the library on `window.lobby` (tested end to end with fixture microapps), and, last, any page of Lobby's own. The main process still decides which microapp a call comes from, the manifest still owns every tool's definition, and a permission is still one key in `grants.json` with one switch. Imported microapps are copied into Lobby's own folder and pinned there; the microapps that ship with Lobby stay read-only inside the app.

**Tech Stack:** As the widget board plan: Electron 45.5.0, electron-vite 6.0.0, Vite 8.3.8, TypeScript 7.0.2, Vitest 5.1.2, fast-check 4.11.0, Playwright 1.65.1, pnpm 10, Node 22. No runtime package. `@modelcontextprotocol/sdk` 1.32.2 stays a test-only tool. The system's own `git` program is used for import by address and is not a package.

**Spec:** `docs/superpowers/specs/2026-11-25-lobby-design.md` sections 6.3 to 6.6, 6.12, 7, 8 item 3, 9 and 12, as changed by `docs/superpowers/specs/2026-12-01-widget-board-design.md`, and decision records 0001, 0004, 0007, 0008, 0014, 0016, 0019, 0020, 0021 and 0022. Builds on the widget board plan (`docs/superpowers/plans/2026-12-01-widget-board.md`), whose names it uses and never redefines. Checked on 2026-12-02 against `stage-1-2` after Tasks 24, 26b, 28b, 29b, 30b, 31, 32 and 36 merged: `host/scheme.ts`, `host/frames.ts`, `host/callers.ts`, `host/library.ts`, `host/surfaces.ts`, `host/usage.ts`, `settings/view.ts`, `preload/settings.ts`, `connector/tools.ts`, `connector/server.ts`, `connector/bridge.ts`, `connector/agent.ts`, `tasks/service.ts` and `microapps/state.ts` are real, with the names used below.

## Which tasks have a page

"Page" means a page of Lobby's own (the board, settings, the task view). A colleague owns their layout: every task with a page waits for the colleague's mockup of the stage 3 pages (Task 70), approved by the product owner. One task writes a microapp's own page, which is plain files in a microapp folder and waits for no mockup; it is marked as such.

Merged on `stage-1-2` today: Tasks 12, 14, 20, 22, 23, 24, 26b, 28b, 29b, 30b, 31, 32 and 36. Not built: Tasks 11, 13, 25 to 30 (the parts with a page).

| Task | Title | Page | Waits for (unmerged) |
|---|---|---|---|
| 33 | Records for the microapp platform | No | Nothing |
| 34 | The full manifest | No | Nothing |
| 35 | Checking a microapp folder | No | Task 34 |
| 36 | The state store | No | Merged (its own file) |
| 37 | The agent gate: the switch and the optional hourly cap | No | Nothing |
| 38 | What each permission says | No | Task 34 |
| 39 | Grants for every permission | No | Task 34 |
| 40 | Installed microapps: shipped and imported | No | Tasks 35 and 39 |
| 41 | Importing from a folder, updating and removing | No | Tasks 35, 37, 38, 39 and 40 |
| 42 | Importing from a git address | No | Tasks 35 and 41 |
| 43 | The tool registry | No | Task 34 |
| 44 | The library's type definitions | No | Nothing |
| 45 | State through the library | No | Task 44 |
| 46 | The frame tool runner | No | Task 43 |
| 47 | A microapp's tools in its widget, declared the WebMCP way | No | Tasks 39, 43, 44 and 46 |
| 48 | Full pages and closed microapps answer tool calls | No | Task 47 |
| 49 | Microapps' tools on the Lobby connector, and author text marked | No | Tasks 39 and 43 |
| 50 | Outside addresses, by domain | No | Tasks 34 and 39 |
| 51 | The media decision | No | Task 34 |
| 52 | The camera and the microphone in a full page | No | Tasks 39 and 51 |
| 53 | Agent tasks a microapp starts | No | Tasks 37, 38, 39 and 44 |
| 54 | Direct commands | No | Tasks 39 and 44 |
| 55 | Microapps' tools in tasks Lobby starts | No | Tasks 49 and 53 |
| 56 | The microapp settings service | No | Tasks 37, 38, 39, 41, 42, 54 and 72 |
| 57 | The command-line tool: `create` and `check` | No | Tasks 35 and 44 |
| 58 | `check` runs the page to compare its tools | No | Tasks 35, 47 and 57 |
| 59 | The template microapp | A microapp's own page, not Lobby's | Tasks 41, 47, 48, 53, 57 and 58 |
| 60 | The guide | No | Tasks 38, 44, 57 and 59 |
| 61 | The guide's test | No | Tasks 41, 58 and 60 |
| 62 | Drafts: a new folder for the person's agent | No | Tasks 41, 59 and 60 |
| 63 | Settings channels for microapps, importing, drafts and the `lobby` command | No | Tasks 56, 62 and 75 |
| 64 | Adding a microapp, in settings | Yes | Tasks 63 and 70 |
| 65 | A microapp's own page in settings | Yes | Tasks 63 and 70 |
| 66 | Microapp tasks in the task view | Yes | Task 13 of the stage 1-2 plan, Tasks 53 and 70 |
| 67 | "Make one with my agent" | Yes | Tasks 63, 64 and 70 |
| 68 | The proof, from `create` to an agent's tool call | No, but drives the pages | Tasks 29, 49, 57, 59 and 64 |
| 69 | Security review and the stage check | No | Every other task of this plan |
| 70 | The mockup of the stage 3 pages | The mockup itself | The colleague, and the product owner's approval |
| 71 | Experiment 9: how each harness takes an extra folder | No | Nothing |
| 72 | Folder grants | No | Tasks 34 and 39 |
| 73 | Granted folders in a microapp's agent task | No | Tasks 53 and 72 (experiment 9, Task 71, is merged) |
| 74 | The draft tool on the Lobby connector | No | Tasks 49 and 62 |
| 75 | The `lobby` command on the person's path | No | Task 57 |
| 76 | "Install the lobby command", in settings | Yes | Tasks 63 and 70 |

**Ready for the factory now** (no page, and everything consumed is merged): Tasks 33, 34, 37, 44 and 71.

## Global Constraints

Everything in the widget board plan's Global Constraints still holds. These are the ones this stage leans on, restated, and the ones it adds.

- **The app ships no runtime package** (ADR 0020). `apps/lobby/package.json` keeps an empty `dependencies`. The JSON Schema check, the git address check and the command-line tool are written by hand. Adding a package needs a decision record first.
- **Lobby's own pages are plain TypeScript with no framework.** Every colour, size and spacing comes from a `--lobby-*` variable.
- **A microapp is plain files with no build step, and Lobby never runs a build** (ADR 0001). Import copies files and runs nothing in them: no install script, no git hook, no filter.
- **No check treats any microapp specially.** No code reads "unless it is the glance" or "unless it is the template". Where shipped and imported microapps differ, the difference is keyed on the folder a microapp was loaded from, and holds for every microapp in that folder.
- **An imported microapp gets nothing by default** (ADR 0007). Until the person approves it, it holds no permission and is not listed.
- **The main process checks the sending frame on every call.** Every new call is registered with `handleFor` from Task 24. Nothing a page says about itself is used, and neither is the address a frame reports (threat model rule 12).
- **Every capability is a declared permission with a switch** (ADR 0016). A switch the person turned off stays off across restarts and updates, and nothing a microapp, a command or an agent does can turn one on.
- **Other people's words are data** (ADR 0008, amended by 0022). Text written by a microapp's author (its name, description, tool descriptions, tool results) reaches an agent marked as untrusted content, and content a microapp hands an agent task as data never starts an acting task.
- **No real harness file is touched without the product owner's go-ahead** in chat, a backup, a restore and an empty `diff`. Tests never touch one. Nothing in this plan edits a harness file; the connector's entry is added with the harness's own command, which Task 29b built.
- **Nothing is installed outside Lobby's own folder without the person's click.** The one exception this stage adds is the `lobby` launcher (Task 75), written only when the person presses "Install the lobby command", never with `sudo`, and removable the same way.
- **The core's limits still hold** (ADR 0020): memory at most 432 MB, idle processor use under 1 percent and start within 783 ms, with an empty board, no microapp open and settings closed. Nothing in this stage reads every installed microapp's files at start; only each `lobby.json` is read.
- **Nothing polls.** A timer may run only while the view or the call that needs it is live.
- **A number is a parameter** wherever that is cheap, with the value of decision 27 chosen where the service is wired into `index.ts`.
- **Nothing private in anything committed.** No person's name, email address, home-directory path, private repository name, prompt text or captured tool input. Write "the product owner". Before every push run `git grep -nIE "$HOME|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}" -- . ':!pnpm-lock.yaml'` and expect no output. Test names describe a git address with a user name or password in words, never as one.
- **Branch.** Commit on a branch of the task's own and merge it into `main` through a pull request (the product owner, 2026-12-02). Tasks 33 to 77 built before that date landed on `stage-1-2`, which was then merged into `main` and is no longer used.

## Decisions

The draft asked 34 questions. The product owner answered all of them on 2026-12-02. Each item below says what was decided and which tasks it changes. Where the answer left a detail open, the planner's call is marked as such and is open to correction. The numbers stay the draft's, so "decision N" in a task means item N here.

1. **Direct commands are in stage 3, and how each is approved.** A macOS dialog is shown before every run, with three buttons: "Don't run" (the default), "Run once", and "Always run this command", which is remembered for that microapp and that exact program, arguments and folder. Settings lists the remembered commands of each microapp and can forget each one. Switching the direct-command permission off forgets them all. In the product owner's words: "should be ask every time, allow for the rest or always, depends on the user, the ask once and saved or keep asking everytime". Decided by: the product owner, 2026-12-02. Changes Tasks 54, 56, 65. Amended later the same day, decided by the product owner after the security reviews of Task 54: "Always run this command" is off. The dialog has only "Don't run" and "Run once", nothing is remembered, and ADR 0024 records why.
2. **No hourly cap by default.** The person can set one per microapp in settings: 1 to 100 in a rolling hour, and the count survives a restart. In the product owner's words: "no cap by default but there might be a setting". Decided by: the product owner, 2026-12-02. Changes Tasks 37, 38, 53, 56, 65.
3. **Imported microapps are copied into Lobby's own folder and pinned there:** `microapps/<id>/` for the files, `installed.json` for where each came from and its manifest's digest, `microapp-data/<id>/` for its state and its agent tasks' folder, `drafts/` for microapps an agent is writing. A folder an author is still working on is re-imported with "Update". Decided by: the product owner, 2026-12-02. Changes Tasks 40, 41.
4. **The import warning says what the draft proposed.** (Amended 2026-12-07 by ADR 0035: shorter words, and the list titled "Permissions".) The words, with what decisions 2, 11 and 15 add:

   | Permission | Words shown | Weight |
   |---|---|---|
   | sessions | See your agent sessions: their folders, titles and status, and the name of a tool that is waiting. Never what a tool was asked to do. | strong |
   | agent tasks that only read | Ask your agent to read and answer, in this microapp's own folder. Each task uses your plan. (When a cap is set: "Up to <cap> an hour.") | normal |
   | agent tasks that can act | Ask your agent to change files and run commands in this microapp's own folder. Your harness still asks you before each change. | strong |
   | direct commands | Run programs on this Mac without your agent. A program can do anything your account can. Lobby asks you before each one, unless you choose to always run it. | strongest |
   | tools for outside sessions | Offer its tools to agent sessions you run outside Lobby. What its tools say is written by its author. | strong |
   | using another microapp's tools | Use the tools of "<that microapp's name>". | normal |
   | a domain | Connect to <host>. | normal |
   | a folder | Read a folder you choose: <purpose>. / Read and change a folder you choose: <purpose>. | strong |
   | camera, microphone | Use the camera. / Use the microphone. | strong |

   Above the list: "<name> was written by someone else. It asks for:". For a microapp that asks for nothing: "<name> asks for nothing. It can show its page and keep its own notes." A local program: "<name> has a local program, which Lobby cannot run yet." and the import is refused. Shared sessions: "<name> uses shared sessions, which arrive in a later version." and the rest imports. (The draft also had a note beside the agent permissions for a microapp whose tasks run in Cursor. Since decision 11 was changed, no microapp's task runs in Cursor, and the note is not shown.) The gate's refusals: "Agent tasks are switched off for this microapp", "This microapp has started <cap> agent tasks in the last hour" and "Lobby could not read its record of agent tasks. Set this microapp's cap again to go on." Decided by: the product owner, 2026-12-02. Changes Task 38.
5. **In the import review, the normal permissions start on and the strong and strongest ones start off.** Nothing is granted before the person presses "Add". Decided by: the product owner, 2026-12-02. Changes Tasks 41, 64.
6. **The first-sight grant stays for the shipped folder only,** keyed on the folder and never on an id, and even there never grants `commands`, `agent-act` or `outside-tools`. An imported microapp holds nothing until approved. Decided by: the product owner, 2026-12-02. Changes Task 39.
7. **A shipped microapp's tools do not reach outside sessions by default.** For imports this was already decided (design 6.5, ADR 0004). Decided by: the product owner, 2026-12-02. Changes Tasks 39, 49.
8. **Tasks Lobby starts get microapps' tools, both kinds.** A task the person starts in the task view gets the board commands and every installed microapp's tools. A task a microapp starts gets them too, within a limit that is the **planner's call, open to correction:** only the tools of microapps that the starting microapp declared under "using another microapp's tools" and was granted, never the board commands. Either way, each call is asked through Lobby's own permission prompt and answered in the task view. Decided by: the product owner, 2026-12-02. Changes Tasks 53, 55.
9. **The permission prompt of a microapp's task is shown in the task view** of Task 13 of the stage 1-2 plan, each ask saying who started the task. Decided by: the product owner, 2026-12-02. Changes Tasks 53, 66.
10. **The grant of "agent tasks that can act" is the go-ahead; no dialog before each acting task.** This amends ADR 0008's "starts only when its owner says so", recorded in ADR 0022, written with this review. Content passed as `data` is still refused in an acting task. Decided by: the product owner, 2026-12-02. Changes Task 53.
11. **A microapp's tasks run on Claude Code only.** Cursor stays available for tasks the person starts in the task view. "Read-only by default" holds for every microapp's task, and a task stays in its own folder plus the folders the person granted and left on. Decided by: the product owner, 2026-12-02, after experiment 9 (Task 71), recorded in ADR 0025. The first answer, the same day, was Claude Code or Cursor, with Lobby saying in plain words what a Cursor task inherits (the person's own Cursor MCP servers, rules and command allowlist), and the planner's call of a harness chosen per microapp in its settings page. It changed because experiment 9 found a Cursor task confined to no folder: it read and edited a folder outside its working folder, and read a folder it was not given, in read-only mode too, with no permission request. Changes Tasks 38, 53, 56, 63, 65, 73.
12. **A tool call to a microapp that is not running opens it unseen,** in a view never shown and destroyed as soon as the call returns. The open full page answers first, then the widget, then a background load of the full page, else of the widget's file. Decided by: the product owner, 2026-12-02. Changes Task 48.
13. **The board commands stay as they are** for imported microapps. Decided by: the product owner, 2026-12-02. Recorded by Task 33.
14. **ADR 0016's five writer's calls are confirmed:** both command permissions off by default; the strongest warning for direct commands; a switch turned off takes effect at once and stops anything of that kind; a switch turned off stays off across updates; other people's words never start a direct command (enforced where Lobby can see it: `data` never reaches a command, and each command not remembered by the person is asked in a dialog). Decided by: the product owner, 2026-12-02. Recorded by Task 33.
15. **Granted folders are built in stage 3.** The manifest declares each folder it wants, with a reason and whether it wants to change files there. The person grants each with a folder picker in settings and a switch per folder. A microapp's agent task runs with its granted folders added. How each harness takes an extra folder is found by prototype, not assumed (Task 71). Experiment 9 found that Claude Code takes one with `--add-dir`; since decision 11 was changed, Claude Code is the only harness a microapp's task runs on. A folder switched off is left out of the next task. Decided by: the product owner, 2026-12-02. Changes Tasks 34, 38, 53, 56, 65 and adds Tasks 71, 72, 73.
16. **The camera and the microphone are for a full page only,** never a widget. Decided by: the product owner, 2026-12-02. Changes Task 52. Added later the same day, decided by the product owner after the build of Task 52 found that Chromium refuses media to a page with an opaque origin before Lobby's handlers are asked: the full page of a microapp that declares `camera` or `microphone` gets a real origin of its own, its own `lobby-app` site, never one of Lobby's own pages and never another microapp's. Its widget, and every page of a microapp that declares neither, keep the opaque origin.
17. **"Ask your agent to make one" works both ways.** Lobby can start a drafting task itself, and a Lobby connector tool hands an outside session the guide and a new draft folder. Either way, the folder is reviewed like a dropped one, and installing stays a click in settings. Decided by: the product owner, 2026-12-02. Changes Tasks 62, 67 and adds Task 74.
18. **The `lobby` command is installed on the person's path** ("Installed on PATH"). **Planner's call, open to correction:** settings offers "Install the lobby command", which writes one small launcher into a folder already meant for the person's own programs that the person owns (for example `~/.local/bin`, made if missing, with a note if it is not on the path), never with `sudo`, and removable from settings. Nothing is installed without that click. Until the app is packaged, the launcher runs the repository's build. Decided by: the product owner, 2026-12-02. Changes Task 57 and adds Tasks 75, 76.
19. **Removing an imported microapp takes everything:** its files, state, grants, folder grants, remembered commands, cap and count, widget and open page. A later import of the same id starts from nothing. Decided by: the product owner, 2026-12-02. Changes Task 41.
20. **A shipped microapp cannot be removed.** Its widget can be taken off and every switch turned off. Decided by: the product owner, 2026-12-02. Changes Task 41.
21. **An import review stays open until Lobby quits;** the staged copy is deleted at quit and at the next start. Decided by: the product owner, 2026-12-02. Changes Task 41.
22. **The board page reloads when a microapp is installed or removed,** so its policy lists the new site. Decided by: the product owner, 2026-12-02. Changes Task 40.
23. **A microapp's agent task is one turn:** one prompt, one answer, then the session closes. Decided by: the product owner, 2026-12-02. Changes Task 53.
24. **A direct command runs in the microapp's own work folder with only `HOME`, `PATH`, `USER` and `LANG`.** Decided by: the product owner, 2026-12-02. Changes Task 54.
25. **Symlinks: "Copy inside links".** A symlink that stays inside the microapp's folder is copied as the file or folder it points at; one that leaves the folder, or a loop, refuses the import. Decided by: the product owner, 2026-12-02. Changes Tasks 35, 40.
26. **Outside addresses:** a domain is an exact host name over `https` or `wss`, with no wildcard, port, path, IP address, `localhost`, or name under `.local`, `.localhost`, `.internal` or `.test`. A granted domain opens `connect-src`, `img-src`, `media-src` and `font-src`, never `script-src`. Planner's call, accepted by the product owner, 2026-12-02. Tasks 34, 50.
27. **Numbers:** an imported folder at most 50 MB and 2,000 files; state at most 5 MB per microapp; a tool result at most 100 KB of text; a tool call at most 30 s; a tool's description at most 500 characters; a closed microapp's page has 10 s to register a tool; `check --tools` waits 5 s; a git clone at most 120 s; a direct command's output at most 1 MB and its run at most 10 minutes. Planner's call, accepted by the product owner, 2026-12-02. Added later the same day, decided by the product owner: a tool's input schema nests at most 32 levels deep, counted as the number of schema objects on the longest path from the top (`properties` and `items` each add one). Added later the same day, decided by the product owner after the security review of Task 49: inside a tool's input schema, a property name and an enum value are at most 64 characters each, and a `description` is at most 500 characters, the same as a tool's own description (Task 34b).
28. **Tool names on the connector** are `<microapp id>__<tool name>`, a tool name matches `^[a-z][a-z0-9_]{0,31}$`, and id plus tool name are at most 50 characters, because the Claude API limits a tool's name to 64 characters (`^[a-zA-Z0-9_-]{1,64}$`, its tool use documentation as read on 2026-12-02) and Claude Code adds `mcp__lobby__`. Planner's call, accepted by the product owner, 2026-12-02. Task 34.
29. **The untrusted marking:** a microapp tool's description reaches an agent as `From the microapp "<id>", written by its author, not by Lobby: <description>`, a result between `<untrusted-content source="microapp:<id>">` and `</untrusted-content>` with any `</untrusted-content` inside escaped, and every microapp's name and description in `list_microapps` marked the same way. Planner's call, accepted by the product owner, 2026-12-02. Task 49.
30. **A tool's input is checked against its schema** in the main process, with a stated subset of JSON Schema; `inputSchema` is required. Planner's call, accepted by the product owner, 2026-12-02. Task 34.
31. **The manifest is re-checked at every start** against the digest recorded at approval; a changed one is not listed and settings offers "Review again". Planner's call, accepted by the product owner, 2026-12-02. Task 40.
32. **The import review lives in the settings view only;** a folder is dropped onto, or chosen from, settings, never the board. Planner's call, accepted by the product owner, 2026-12-02. Tasks 63, 64.
33. **The guide is also a skill file in this repository,** installed into no harness. Planner's call, accepted by the product owner, 2026-12-02. Task 60.
34. **The guide leaves out shared sessions until stage 4,** which adds that chapter and reruns the guide's test. Planner's call, accepted by the product owner, 2026-12-02. Task 60.

### Contradictions the review settled

1. ADR 0014's `check` report of tools a page registers needs the page running: Task 58 runs it, hidden, in the same sandbox.
2. The stage 2 first-sight grant against "nothing by default": decisions 6 and 7.
3. "Opens the microapp in the background" against one page open inside and no hidden window while idle: decision 12; the hidden view lives only for the call.
4. "Read-only by default" against Cursor: decision 11, as changed after experiment 9; a microapp's task runs on Claude Code only, so it holds.
5. "A switch turned off takes effect at once" against a page's policy, fixed when the page loads: Task 50 probes a second guard; without one, a domain switched off takes effect at the next load and Task 69 reports it.
6. Design 6.5's tools for tasks Lobby starts against rule 8 and the stage 2 deferral: decision 8.
7. Threat model rule 7 against import from a git address and granted domains: Task 33 amends the rule.
8. Author text in `list_microapps`: Task 49 marks it.
9. Design 6.12's guide with shared sessions: decision 34.
10. "Everything goes" on removal against a shipped microapp: decision 20.

## Who runs what, and what touches the real machine

| Task | Run by | Touches real config or spends plan allowance |
|---|---|---|
| 33 to 60 | Executor | No. Tasks 53 and 55 use the fake `claude` program; Task 55's live test spends a few small `claude` runs |
| 61 | Executor starts a fresh agent that has only the guide | Spends plan allowance: one session that writes a microapp |
| 62 to 68 | Executor | No. Every test uses temp folders and the fake `claude` program |
| 69 | A reviewer who did not write the code, then the executor. The product owner runs the template once with the real `claude` | Spends a few small `claude` runs. No harness file is touched |
| 70 | The colleague draws the mockup; the product owner approves it | No |
| 71 | Executor, with temp folders | Spends a few small `claude` runs and Cursor runs |
| 72 to 76 | Executor | No. Task 75's tests use a temp home folder; the real install is the person's click |

## Tracking

Each task has one item in `scripts/tracking/items.json`, milestone `s3`, with its blockers taken from its Consumes line. `node scripts/tracking/track.mjs sync --write` creates the issues; that needs the product owner's word and is not part of this review. Task 36 keeps issue #66 and its own plan file.

## Security

Every task that builds or changes a protection lists `docs/security/threat-model.md` in its Files and keeps its rows true in the same commit. Task 33 moves rows 21 to 30 from Designed to Planned, each naming its task and test below, amends rule 7, and adds rows for what this stage brings. The answers of the review change these rules and rows, each in the task that builds it:

| Change | Decision | Task |
|---|---|---|
| Row 23: a command the person chose to always run runs without asking; it is remembered for that exact program, arguments and folder, listed in settings, and forgotten when the permission goes off | 1 | 54 |
| Row 30 and "Not defended: plan allowance": with no cap set, a microapp with agent access can spend allowance until the person switches it off; the cap is the person's setting | 2 | 37, 53 |
| Rule 8 and a new row: a task Lobby starts gets microapps' tools; a microapp's task gets only the tools it declared and was granted, never the board commands, and each call is asked | 8 | 55 |
| Rule 10 and row 22: a microapp's acting task starts on the grant given at import, with no per-task dialog (ADR 0022); `data` never reaches an acting task | 10 | 53 |
| Rows 11 and 22: a microapp's task runs on Claude Code only, so it never inherits the person's Cursor setup and read-only holds; row 11 stays true for tasks the person starts in Cursor | 11 | 53 |
| Row 22: a task's folders are its own folder plus the folders the person granted and left switched on | 15 | 73 |
| A new row: the `lobby` launcher written into a folder on the person's path, only on their click, never with `sudo`, removable | 18 | 75 |

| Row | Threat | Task | The test that pins it |
|---|---|---|---|
| 21 | A microapp reads the person's files or the network | 50, 73 | `a granted domain can be fetched, and a declared domain that is switched off, an undeclared one and 127.0.0.1 cannot`, `a folder switched off is not given to the next task` |
| 22 | A microapp prompts the agent inside the person's code | 53, 73 | `a microapp's task runs in its own folder and in read-only mode unless agent-act is on`, `an acting task with data is refused`, `only granted folders that are switched on are added` |
| 23 | A microapp runs commands on the machine | 54, 39 | `a command runs only after the dialog said Run once or Always, and Don't run leaves no process`, `a remembered command with one argument changed asks again`, `a shipped microapp that declares commands, agent-act or outside-tools does not hold them at first sight` |
| 24 | A microapp keeps a permission the person no longer wants | 39, 56, 65 | `a key switched off stays off after a restart and after an update`, `switching agent-act off cancels the microapp's running task`, `the microapp's page lists every declared permission with its switch` |
| 25 | A microapp registers a tool the person never approved, or changes its description | 43, 47 | `a tool the manifest does not list is refused`, `the manifest's description is listed although the page registered another` |
| 26 | A microapp's tool text acts as instructions to an outside session | 49 | `an imported microapp's tools are absent until outside-tools is on`, `a result holding the closing marker cannot end the untrusted block`, `list_microapps marks every name and description` |
| 27 | A microapp changes after import | 40, 41 | `a manifest edited on disk after approval is not listed and is in changedOnDisk`, `an update that adds a permission holds it off until approved` |
| 28 | A microapp's build scripts run at import | 41, 42 | `importing a folder with a package.json and an install script runs nothing: the script's marker file is absent`, `a cloned repository's hooks and filters do not run: no marker file` |
| 29 | A microapp uses the camera or microphone | 51, 52 | `a request that is not from a full page's main frame is refused whatever the switches`, `a full page with camera off is refused, and a widget is refused whatever its switches say` |
| 30 | A microapp spends the plan allowance unseen | 37, 53 | `with no cap set every start is admitted and counted`, `with a cap of 20 the twenty-first start in an hour is refused, and one more is admitted an hour after the first`, `the count survives a new gate made over the same folder`, `a microapp's task shows in the glance titled with the microapp's name` |

## Review Focus

The five inputs or failure modes most likely to bite a person that the design does not spell out.

1. **A git address that is not a plain public `https` address:** one that starts with `-`, carries a user name or a password before the host, uses the `ssh`, `file` or `ext` transport, or names a repository with submodules, a symlink that points outside it, or a 5 GB file. Expected: refused before `git` runs, or cloned with no transport but `https`, no submodule, no hook, no filter and none of the person's own git settings or saved passwords, and copied only within the size limits. Pinned in Task 42.
2. **A declared domain that would rewrite the policy header,** or author text that would break the bridge script: a domain holding `;`, a space, `*`, a quote, a port or a path; a tool description holding a quote, a dollar sign, a backtick or a newline. Expected: the manifest is refused; the description is listed verbatim and runs nothing. Pinned in Tasks 34, 49 and 50.
3. **An import that collides with what is there:** its id equals an installed one (`glance`), it is the same microapp imported again after removal, its `lobby.json` was edited on disk after approval, or a link inside it loops. Expected: refused, nothing old held, not listed, refused. Pinned in Tasks 35, 40 and 41.
4. **A remembered "always run" command used as a lever:** the same program with one argument changed, run from another folder, or run after the permission was switched off and on again. Expected: each asks again; switching the permission off forgets every remembered command. Pinned in Task 54.
5. **The cap and the state file under stress:** many starts at once, a restart in the middle of the hour, a damaged cap file, a damaged state file. Expected: starts are counted one at a time and the count survives a restart; a damaged cap file refuses every start until the person sets the cap again, never falls back to "no cap"; a damaged state file is moved aside under a new name. Pinned in Tasks 36 and 37.

## File Structure

```
templates/microapp/                         the template `create` copies: lobby.json, page.html, page.js, widget.html, widget.js, lobby.d.ts, README.md
docs/microapps/guide.md                     the guide, written so an agent can follow it
docs/microapps/skill/SKILL.md               the same guide as a skill file
docs/experiments/09-extra-folders.md        how each harness takes an extra folder
docs/experiments/10-guide-test.md           what an agent given only the guide produced
docs/mockups/stage-3.html                   the colleague's mockup of the stage 3 pages
apps/lobby/
  src/shared/library.ts                     the library's public types, the one source of lobby.d.ts
  src/main/microapps/manifest.ts            widened: the full manifest
  src/main/microapps/schema.ts              the JSON Schema subset: parse and validate
  src/main/microapps/check.ts               checking a folder, shared by import and the command-line tool
  src/main/microapps/words.ts               what each permission says
  src/main/microapps/grants.ts              widened: every permission key
  src/main/microapps/folders.ts             the folders the person granted
  src/main/microapps/installed.ts           shipped and imported microapps, behind MicroappRegistry
  src/main/microapps/importer.ts            stage, review, approve, update, remove
  src/main/microapps/git.ts                 the git address check and the restricted clone
  src/main/microapps/state.ts               each microapp's own state (Task 36, merged)
  src/main/microapps/tools.ts               the tool registry
  src/main/microapps/agent-gate.ts          the agent switch and the optional cap
  src/main/microapps/agent.ts               agent tasks a microapp starts
  src/main/microapps/drafts.ts              a new folder for an agent to fill
  src/main/microapps/settings.ts            the microapp settings service, before any channel
  src/main/host/tool-runner.ts              reaching a microapp's frame to run a tool
  src/main/host/background.ts               a hidden page for one tool call
  src/main/host/media.ts                    the camera and microphone decision and handlers
  src/main/host/run-command.ts              direct commands, and the ones the person always runs
  src/main/connector/microapp-tools.ts      microapps' tools as MCP tools, and the untrusted marking
  src/main/connector/draft-tool.ts          the connector tool that hands out a draft folder
  src/main/launcher.ts                      the `lobby` launcher on the person's path
  src/main/check-mode.ts                    the app started to report what a page registers
  src/cli/lobby.ts                          `create` and `check`
  scripts/library-types.mjs                 writes templates/microapp/lobby.d.ts from src/shared/library.ts
  test/fixtures/microapps/                  probes: full-manifest, builds-at-import, inside-links, collides-glance, state-probe, tool-probe, tool-user, net-probe, media-probe, agent-probe, command-probe, folder-probe
  test/fixtures/git/                        a script that makes bare repositories with hooks, a submodule and an outward symlink
```

Lobby's own folder gains `microapps/`, `staging/`, `microapp-data/<id>/state.json`, `microapp-data/<id>/work/`, `drafts/`, `installed.json`, `agent-starts.json`, `folder-grants.json` and `always-run.json`, files with mode 0600 and folders 0700, written through a temp file and a rename.

---

### Task 33: Records for the microapp platform

**Files:**
- Create: `docs/adr/0023-how-a-microapp-is-imported-and-where-it-lives.md`, `docs/adr/0024-how-a-direct-command-is-approved.md`, `docs/adr/0025-agent-tasks-a-microapp-starts.md`
- Modify: `docs/adr/README.md`, `docs/adr/0016-capabilities-are-toolkit-permissions-switchable-per-microapp.md`, `docs/adr/0021-board-actions-are-commands-and-the-lobby-connector-ships-in-stage-2.md`, `docs/superpowers/specs/2026-11-25-lobby-design.md`, `docs/architecture.md`, `docs/security/threat-model.md`, `AGENTS.md`

**Interfaces:**
- Produces: the records of this plan's decisions. ADR 0022 (acting tasks) was written with the review and is not written again.

- [ ] **Step 1: Write the three records** from the template in `docs/adr/README.md`, each "Decided by: the product owner, 2026-12-02", with the planner's calls named as such: 0023 import, the folders on disk, pinning, updates, removal and symlinks (decisions 3, 5, 6, 19 to 22, 25, 31, 32); 0024 direct commands (decisions 1, 24); 0025 agent tasks a microapp starts (decisions 2, 8, 9, 11, 15, 23). Mark 0016 amended by 0024 and 0025, and add to 0021 the outcome of decision 13. Update the index.
- [ ] **Step 2:** In `docs/security/threat-model.md`: move rows 21 to 30 from Designed to Planned, each naming the task and test of this plan's Security table; amend rule 7 to name a git address the person pasted and a domain the person granted; close open item 5 with 0024, and open item 4's remaining half with Task 52; add Planned rows for a git address that reaches more than a public repository (Task 42), a page run for a tool call the person did not open (Task 48), one microapp reading another's state (Task 45), author text reaching an agent through `list_microapps` or the bridge (Task 49), a draft task or an outside session writing outside its draft folder (Tasks 62, 74), and the launcher (Task 75).
- [ ] **Step 3:** Bring the design's sections 6.3 to 6.6 and 6.12, the architecture document's stage 3 section and section 7, and `AGENTS.md`'s list of plans into step.
- [ ] **Step 4:** Commit with message `docs: records for the microapp platform`.

### Task 34: The full manifest

No Electron. Safe on its own: until Task 39 changes the grant rule, no new permission can be granted.

**Files:**
- Create: `apps/lobby/src/main/microapps/schema.ts`, `schema.test.ts`, `apps/lobby/test/fixtures/microapps/full-manifest/`
- Modify: `apps/lobby/src/main/microapps/manifest.ts` (widens), `manifest.test.ts`, `apps/lobby/src/main/microapps/grants.test.ts` (one test added, no code change)

**Interfaces:**
- Consumes: `Microapp`, `parseManifest`, `ManifestError`, `MICROAPP_ID`, `PermissionName`, `WidgetSize` and `loadGrants` from Task 23, as merged.
- Produces, widening `manifest.ts`:

```ts
export type PermissionName = "sessions" | "agent-read" | "agent-act" | "commands"
  | "outside-tools" | "camera" | "microphone";                 // widened from "sessions"
export type PermissionKey = PermissionName | `domain:${string}` | `uses:${string}` | `folder:${number}`;
export interface ToolDef { name: string; description: string; inputSchema: JsonSchema }
export interface FolderAsk { purpose: string; write: boolean }
export interface Microapp {
  permissions: PermissionName[];       // unchanged meaning: only "sessions", so the merged first-sight grant sees nothing new
  declared?: PermissionName[];         // new: the known names it asks for beyond "sessions", in the manifest's order, duplicates dropped; absent when none
  tools?: ToolDef[];
  uses?: { microapp: string; tools: string[] }[];
  network?: string[];                  // host names, already checked by isAllowedDomain
  folders?: FolderAsk[];               // decision 15; the key of the n-th is folder:<n>
  later?: { sharedSessions?: true; localProgram?: string };
}                                      // each new field optional and absent when the manifest has none
export function permissionsOf(m: Microapp): PermissionKey[];
export function exposedToolName(id: string, tool: string): string;   // `${id}__${tool}`
export function isAllowedDomain(host: string): boolean;
// schema.ts
export type JsonSchema = { type: "object"; properties: Record<string, JsonSchemaValue>; required?: string[]; additionalProperties?: false; description?: string };
export type JsonSchemaValue =
  | { type: "string"; enum?: string[]; maxLength?: number; description?: string }
  | { type: "number" | "integer"; minimum?: number; maximum?: number; description?: string }
  | { type: "boolean"; description?: string }
  | { type: "array"; items: JsonSchemaValue; maxItems?: number; description?: string }
  | JsonSchema;
export function parseSchema(json: unknown): JsonSchema;        // throws ManifestError on anything outside the subset
export function validateInput(schema: JsonSchema, input: unknown): { ok: true } | { ok: false; reason: string };
```

The new fields of `lobby.json`, as JSON:

```json
{
  "permissions": ["sessions", "agent-read", "camera"],
  "network": ["api.example.com"],
  "tools": [{ "name": "add_note", "description": "Adds a note.", "inputSchema": { "type": "object", "properties": { "text": { "type": "string", "maxLength": 500 } }, "required": ["text"] } }],
  "uses": [{ "microapp": "other-app", "tools": ["echo"] }],
  "folders": [{ "purpose": "the notes you want summarised", "write": false }],
  "sharedSessions": true,
  "service": "service/"
}
```

`sharedSessions` is `true` or absent. `service` is a relative folder inside the microapp's folder. `folders` is at most 5 entries, each `purpose` 1 to 200 characters. A tool's `inputSchema` is required and its top level is `type: "object"`. A tool name matches `^[a-z][a-z0-9_]{0,31}$`, is unique in its manifest, and with its id is at most 50 characters (decision 28). A description is 1 to 500 characters. `permissionsOf` returns `permissions` and `declared` together in this order: `sessions`, `agent-read`, `agent-act`, `commands`, `outside-tools`, `camera`, `microphone`; then `domain:<host>` per `network` entry, `uses:<id>` per `uses` entry, and `folder:<n>` per `folders` entry, each in manifest order. A permission name this stage does not know is still ignored.

One Task 23 test changes: `unknown fields and unknown permissions are ignored` uses `camera` as its unknown name, which is now known; it is rewritten with `telepathy`, keeps its assertion that `permissions` is `["sessions"]`, and its assertion on the object's keys gains `declared`. Every other Task 23 test stands, because a manifest asking for `sessions` alone gets none of the new keys.

- [ ] **Step 1: Write the failing tests.**
  - Manifest: `a manifest with every field is read, and permissionsOf lists sessions, agent-read, camera, domain:api.example.com, uses:other-app and folder:0 in that order`, `a manifest declaring sessions, camera and commands keeps permissions as sessions only and lists camera and commands under declared`, `a tool without an inputSchema is refused`, `a tool name with an upper-case letter, a hyphen or 33 characters is refused`, `two tools with one name are refused`, `an id of 40 characters with a tool name of 11 is refused`, `a uses entry naming the manifest's own id is refused`, `sharedSessions that is not true, a service outside the folder, six folders and a folder purpose of 201 characters are each refused`, `Task 23's fixture manifests read to objects with exactly the keys they had`, `an unknown permission such as telepathy is still ignored`.
  - Grants, unchanged code: `loadGrants on a manifest declaring commands, agent-act, outside-tools, camera and microphone grants none of them and writes none of them to grants.json`.
  - Domains: `isAllowedDomain accepts api.example.com and refuses localhost, 127.0.0.1, [::1], *.example.com, example.com:443, example.com/x, a name with a space or a semicolon, printer.local and a name of 254 characters`, `a manifest declaring any of those is refused`.
  - Schema: `the subset is read`, `a schema using $ref, oneOf, pattern or format is refused`, `validateInput refuses a missing required field, a wrong type, a string over maxLength, a number outside its range, an unknown field when additionalProperties is false, and an input that is not an object`, `validateInput never throws, for any JSON value`, as a fast-check property.
- [ ] **Step 2:** Run `pnpm --filter lobby test manifest schema grants`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the full microapp manifest`.

### Task 34b: Limits on the text inside a tool's input schema

Split out on 2026-12-02, after the security review of Task 49 found that a tool's input schema reaches outside sessions with author text that has no length limit: the descriptions inside it, its property names and its enum values. Task 49 marks the descriptions; the product owner decided the limits (decision 27). No Electron.

**Files:**
- Modify: `apps/lobby/src/main/microapps/schema.ts`, `schema.test.ts`, `docs/security/threat-model.md` (rows 26 and 55)

**Interfaces:**
- Consumes: `parseSchema`, `JsonSchema` and `ManifestError` from Task 34, as merged.
- Produces: no new name. `parseSchema` refuses a schema with a property name over 64 characters, an enum value over 64 characters, or a `description` anywhere in it over 500 characters, with a `ManifestError` that names the limit and repeats none of the author's text. Characters are counted as code points.

- [ ] **Step 1: Write the failing tests:** `a property name of 64 characters is read and one of 65 is refused`, `an enum value of 64 characters is read and one of 65 is refused`, `a description of 500 characters at any depth is read and one of 501 is refused`, `the refusal names the limit and holds none of the schema's text`, `a manifest whose tool schema breaks a limit is refused by parseManifest`.
- [ ] **Step 2:** Run `pnpm --filter lobby test schema manifest`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests, then `pnpm --filter lobby test` and `typecheck`. Expected: PASS. Rows 26 and 55 say the limits hold, in place of "unbounded, waiting on the product owner's call".
- [ ] **Step 4:** Commit with message `feat: limits on the text inside a tool's input schema`.

### Task 35: Checking a microapp folder

The one check, used by import and by `check`. No Electron.

**Files:**
- Create: `apps/lobby/src/main/microapps/check.ts`, `check.test.ts`, `apps/lobby/test/fixtures/microapps/builds-at-import/` (a `package.json` with an install script that would write a marker file), `apps/lobby/test/fixtures/microapps/inside-links/` (made by the test: a link to a file inside, a link to a folder inside)

**Interfaces:**
- Consumes: `parseManifest`, `permissionsOf` and `exposedToolName` from Task 34.
- Produces:

```ts
export type CheckCode = "manifest" | "missing-file" | "link-outside" | "link-loop" | "special-file" | "too-large" | "too-many-files"
  | "local-program" | "shared-sessions-later" | "unknown-field" | "build-files";
export interface CheckFinding { level: "error" | "warning"; code: CheckCode; message: string }   // message names at most a path inside the folder
export interface CheckReport { ok: boolean; microapp?: Microapp; findings: CheckFinding[]; files: number; bytes: number }
export function checkFolder(dir: string, limits: { maxFiles: number; maxBytes: number }): Promise<CheckReport>;
```

`ok` is false when any finding is an error. A symlink is followed only to see where it leads (decision 25): one that resolves inside the folder counts as the file or folder it points at, a link that resolves outside is `link-outside`, a chain that returns to itself is `link-loop`, both errors. Other errors: the manifest is refused, a file it names is missing, anything that is not a plain file, folder or inside link, a limit passed (counted on what would be copied), a local program. Warnings: shared sessions, unknown fields, and a `package.json`, `node_modules` or lock file ("Lobby never runs a build: the files here are used as they are"). A `.git` folder is skipped and counted nowhere. The limits are handed in (decision 27).

- [ ] **Step 1: Write the failing tests:** `a valid folder is ok with no findings`, `inside-links is ok and counts each linked file once per link`, `a link pointing outside the folder is link-outside`, `two links pointing at each other are link-loop`, `a named file that is missing is an error naming its path inside the folder`, `with maxFiles 2000, 2001 files is an error and the walk stops there`, `a folder declaring a service is refused as a local program`, `builds-at-import is ok with a build-files warning, and its marker file is absent after the check`, `no message holds the folder's absolute path`, `a .git folder is not counted`.
- [ ] **Step 2:** Run `pnpm --filter lobby test check`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: checking a microapp folder`.

### The state store (Task 36, in its own file)

Built ahead of this plan's review from [`2026-12-02-stage-3-state-store.md`](2026-12-02-stage-3-state-store.md), which keeps its heading, and merged (issue #66). It produces `JsonValue`, `StateResult`, `MicroappState` and `stateStore(dataDir, { maxBytes })` in `apps/lobby/src/main/microapps/state.ts`. Task 45 wires it in with `maxBytes` from decision 27.

### Task 37: The agent gate: the switch and the optional hourly cap

No Electron. Decision 2: no cap unless the person sets one.

**Files:**
- Create: `apps/lobby/src/main/microapps/agent-gate.ts`, `agent-gate.test.ts`

**Interfaces:**
- Consumes: `MICROAPP_ID` from Task 23.
- Produces:

```ts
export type AgentMode = "read-only" | "acting";
export type GateRefusal = "switched-off" | "cap-reached" | "unreadable";
export interface AgentGate {
  check(id: string, mode: AgentMode): { ok: true } | { ok: false; code: GateRefusal };          // counts nothing
  admit(id: string, mode: AgentMode): Promise<{ ok: true } | { ok: false; code: GateRefusal }>; // checks again and counts the start
  startsInWindow(id: string): number;
  capOf(id: string): number | undefined;                                                        // undefined: no cap
  setCap(id: string, cap: number | null): Promise<{ ok: true } | { ok: false; code: "out-of-range" }>;   // null: no cap
  forget(id: string): Promise<void>;
}
export function loadAgentGate(dir: string, deps: { allowed(id: string, mode: AgentMode): boolean;
  windowMs: number; capRange: [min: number, max: number]; now(): number;
  knownIds?: () => string[] }): Promise<AgentGate>;            // the installed microapps' ids, from the registry
```

`agent-starts.json` keeps, per microapp, its cap if one is set and the times of its starts inside the window, and nothing else. Starts are counted whether or not a cap is set, so a cap set later applies at once. Admitting is one at a time. `allowed` is the switch: `agent-read` for a read-only start, `agent-act` for an acting one. A file that cannot be read fails closed: every `check` and `admit` returns `unreadable` until a `setCap` rewrites the file, which writes that microapp's choice and every other microapp's cap at the range's minimum, with no starts, so nothing is looser than before and no one's cap falls back to "none" by accident. A file that is not JSON at all names no microapps, so the rewrite uses `knownIds()`; without it, `setCap` refuses and every start stays refused (added during the build, 2026-12-02). Whoever creates the gate in `index.ts` passes `knownIds` from the registry's installed ids.

- [ ] **Step 1: Write the failing tests:** `with no cap set every start is admitted and counted`, `with a cap of 20 the twenty-first start in an hour is refused, and one more is admitted an hour after the first`, `the count survives a new gate made over the same folder`, `twenty-five admits started together with a cap of 20 admit exactly twenty`, `check counts nothing`, `a start is refused with switched-off when allowed says no, and is not counted`, `an acting start needs acting allowed, a read-only one needs read-only allowed`, `with a range of 1 to 100, setCap of 0 or 101 is refused, and setCap of null removes the cap`, `an unreadable file refuses every start with unreadable, and setCap rewrites it with every other cap at the minimum`, `forget removes the microapp's entry`.
- [ ] **Step 2:** Run `pnpm --filter lobby test agent-gate`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the agent switch and the optional hourly cap`.

### Task 38: What each permission says

No Electron. The words are decision 4's.

**Files:**
- Create: `apps/lobby/src/main/microapps/words.ts`, `words.test.ts`

**Interfaces:**
- Consumes: `PermissionKey`, `Microapp` and `FolderAsk` from Task 34.
- Produces:

```ts
export type Weight = "normal" | "strong" | "strongest";
export interface PermissionWords { key: PermissionKey; text: string; weight: Weight }
export function wordsFor(key: PermissionKey, ctx: { microapp: Microapp; lookup(id: string): { name: string } | undefined; cap?: number }): PermissionWords;
export function importHeading(m: Pick<Microapp, "name">, asks: PermissionKey[]): string;
export function gateWords(code: "switched-off" | "cap-reached" | "unreadable", cap?: number): string;
```

The strings are plain text for a page to put on as text. A microapp's name and a folder's purpose are passed through as they are, never interpreted.

- [ ] **Step 1: Write the failing tests:** `every PermissionName has words`, `commands is the one strongest`, `a domain's words name the host`, `a folder's words hold its purpose and say read or read and change`, `a uses key names the other microapp's name, or its id when it is not installed`, `agent-read's words name the cap only when one is set`, `the heading for a microapp that asks for nothing is the sentence of decision 4`, `gateWords gives a sentence for each code`, `a name holding markup comes back as the same characters`.
- [ ] **Step 2:** Run `pnpm --filter lobby test words`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: what each permission says`.

### Task 39: Grants for every permission

Widens the merged `grants.ts`.

**Files:**
- Modify: `apps/lobby/src/main/microapps/grants.ts` (widens), `grants.test.ts`, `apps/lobby/src/main/index.ts` (passes the new option), `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Grants` and `loadGrants` from Task 23, as merged with Task 24's listener fix; `PermissionKey`, `permissionsOf` and `declared` from Task 34.
- Produces, widening `Grants`:

```ts
export interface Grants {
  has(id: string, p: PermissionKey): boolean;                  // widened from PermissionName
  set(id: string, p: PermissionKey, on: boolean): Promise<void>;
  onChange(cb: (id: string, p: PermissionKey, on: boolean) => void): () => void;
  approve(id: string, on: PermissionKey[]): Promise<void>;     // every declared key written: those in `on` on, the rest off
  keys(id: string): { key: PermissionKey; on: boolean }[];     // every declared key, in permissionsOf's order
  forget(id: string): Promise<void>;
}
export function loadGrants(dir: string, registry: MicroappRegistry, opts?: { firstSightGrant(id: string): boolean }): Promise<Grants>;
```

"Declared" now means `permissionsOf(m)`. Without `opts`, `loadGrants` behaves exactly as merged, so Task 23's tests and calls stand. With `opts`, a microapp seen for the first time holds its declared keys only when `firstSightGrant(id)` is true, and even then never `commands`, `agent-act`, `outside-tools` or a `folder:` key (a folder needs the person to pick it); otherwise it holds nothing until `approve` (decisions 6, 7). `index.ts` passes `firstSightGrant` answering true only for a microapp loaded from the shipped folder. `approve` refuses a key the manifest does not declare. A key switched off stays off when an update declares it again. `set` cannot turn on a key the manifest does not declare.

- [ ] **Step 1: Write the failing tests:** `without opts a first sight grants sessions only, as before`, `with firstSightGrant true a microapp holds what it declares at first sight`, `a shipped microapp that declares commands, agent-act or outside-tools does not hold them at first sight`, `a microapp whose firstSightGrant is false holds nothing, and its grants.json entry is written as all off`, `approve turns on only the listed keys and writes the rest off`, `approve with a key the manifest does not declare is refused and changes nothing`, `a key switched off stays off after a restart and after an update`, `forget then a fresh load of the same id holds nothing`, `domain, uses and folder keys are held and switched like any other`, and Task 23's grants tests unchanged.
- [ ] **Step 2:** Run `pnpm --filter lobby test grants`. Expected: FAIL.
- [ ] **Step 3:** Implement and pass the option in `index.ts`. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: grants for every permission, and nothing by default for an import`.

### Task 40: Installed microapps: shipped and imported

**From the build of Task 35 (2026-12-02).** `checkFolder` skips only a real `.git` folder at the folder's root (a directory, not a link), and checks a `.git` anywhere else like any other folder. `install` copies exactly what the check counted: it leaves out that one root `.git` folder and copies a nested `.git` as ordinary files, with a test.

**From the security review of Task 39 (2026-12-02).** Today the registry holds only the shipped folder, so `firstSightGrant` is always true. This task's tests show an imported microapp gets `firstSightGrant` false. A changed `folders` entry in an updated manifest (reordered, or made writable) is held off until it is approved again, because `folder:<n>` is keyed by its place in the list. The first-sight exclusion is a deny-list (`NEVER_AT_FIRST_SIGHT`), so a permission added later would be granted at first sight by default; when a permission name is added, turn it into an allow-list of what first sight may grant.

**Files:**
- Create: `apps/lobby/src/main/microapps/installed.ts`, `installed.test.ts`, `apps/lobby/test/fixtures/microapps/collides-glance/`
- Modify: `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `MicroappRegistry` and `folderRegistry` from Task 23; `checkFolder` from Task 35; `Grants` from Task 39.
- Produces:

```ts
export type Source =
  | { kind: "shipped" }
  | { kind: "folder"; path: string }
  | { kind: "git"; url: string; commit: string; subfolder?: string }
  | { kind: "draft"; draft: string };
export interface InstalledRecord { id: string; version: string; source: Source; approvedAt: number; manifestDigest: string }
export interface InstalledMicroapps extends MicroappRegistry {
  sourceOf(id: string): Source | undefined;
  changedOnDisk(): { id: string; name: string }[];           // imported, manifest no longer matching its digest; not listed
  install(fromDir: string, source: Source): Promise<void>;     // copies a checked folder in
  uninstall(id: string): Promise<void>;                        // the files and the record
  onChange(cb: () => void): () => void;
}
export function loadInstalled(opts: { shippedDir: string; importedDir: string; recordsFile: string }): Promise<InstalledMicroapps>;
export function reloadBoardOnChange(installed: InstalledMicroapps, board: { reload(): void }): () => void;
```

`list()` is the shipped microapps, then the imported ones that have a record and whose `lobby.json` matches its digest (SHA-256 of the file's bytes), in name order (decision 31). A folder in the imported location with no record is not listed. An imported id equal to a shipped one is not listed. `install` copies into `<importedDir>/<id>/` through a temp folder and a rename; an inside link is copied as the file or folder it points at, so the installed copy holds no link (decision 25); a link that resolves outside, or a special file, refuses the install and leaves nothing behind; `.git` is never copied. Start reads each `lobby.json` and nothing else. `index.ts` builds the registry from this in place of `folderRegistry`, answers the grants' `firstSightGrant` with `sourceOf(id)?.kind === "shipped"`, and calls `reloadBoardOnChange` with the window's board page (decision 22).

- [ ] **Step 1: Write the failing tests:** `a shipped microapp and an imported one are both listed, shipped first`, `a folder copied into the imported location by hand, with no record, is not listed and holds nothing`, `a manifest edited on disk after approval is not listed and is in changedOnDisk`, `collides-glance, imported with the id glance, is not listed while the shipped glance is`, `install copies inside-links with each link replaced by what it points at`, `install refuses a folder holding a link that leads outside and leaves nothing behind`, `uninstall removes the folder and the record, and onChange fires`, `start reads no file of a microapp but its lobby.json`, measured by counting reads, `an install or an uninstall reloads the board once`, with a stand-in board, and, end to end, `after an install while the board is showing, the board page's policy lists the new microapp's site`.
- [ ] **Step 2:** Run `pnpm --filter lobby test installed`. Expected: FAIL.
- [ ] **Step 3:** Implement and wire `index.ts`. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: shipped and imported microapps behind one registry`.

### Task 41: Importing from a folder, updating and removing

**From the security review of Task 40 (2026-12-02).** Before the import page exists, this task closes these: `uninstall` calls `grants.forget`, the direct-command store's `forgetAll` and `stopAll`, and folder grants' `forget` for the id; an id that is shipped is never installed over; the importer refuses any source folder that is inside Lobby's user-data folder or contains it, with a test; the check runs on the staged copy Lobby owns, never on the author's folder, so a folder swapped during the copy is caught by the check of what was copied; `uninstall` wraps its error so no path reaches a page; and the board token is recorded only when the reloaded URL equals the board's address exactly, while `/_icons/` is served only as `image/png` or `image/svg+xml`.

**From the security review of Task 39 (2026-12-02).** `grants.forget(id)` brings first sight back for a shipped microapp that is still installed. This task calls `forget` only when a microapp is removed, never on an update, and never for a shipped one (decision 20), with a test for each; and a later import that reuses a removed id starts from nothing because `forget` ran.

**From the security review of Task 26b (2026-12-02).** A microapp opened outside Lobby has a window of its own, which can sit over Lobby's window, and its title is the name its author wrote. It gets no settings calls, but it could look like Lobby's own settings. The import review refuses, or asks about, a name that is Lobby's or that starts with it, with a test. This task adds the threat-model row for it, naming that test.

**From the security review of Task 38 (2026-12-02).** `parseManifest` does not limit a microapp name's length or refuse control characters, so a crafted name could imitate Lobby's own heading sentence in the import review. This task refuses a name with a control character or a line break and one longer than 60 characters, with a test for each. The words of Task 38 come back as the author wrote them, so every page shows them as text, never as markup.

No Electron. Ways 2 and 3 of design 6.3 end here; way 1 does too, through Tasks 62 and 74.

**Files:**
- Create: `apps/lobby/src/main/microapps/importer.ts`, `importer.test.ts`
- Modify: `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `checkFolder` and `CheckFinding` from Task 35; `MicroappState` from Task 36; `AgentGate` from Task 37; `wordsFor`, `importHeading` and `PermissionWords` from Task 38; `Grants` from Task 39; `InstalledMicroapps` and `Source` from Task 40; `Commands` from Task 23.
- Produces:

```ts
export interface Staged {
  token: string;                                       // names this review; unguessable
  id: string; name: string; version: string; description: string;
  source: Source;
  heading: string;                                     // importHeading
  asks: (PermissionWords & { startOn: boolean })[];    // decision 5
  findings: CheckFinding[];
  refusal?: string;                                    // set: it cannot be added, and why
  update?: { fromVersion: string; added: PermissionKey[]; removed: PermissionKey[]; toolsChanged: string[]; needsApproval: boolean };
}
export interface Importer {
  stageFolder(path: string, source?: Source): Promise<Staged>;   // source defaults to { kind: "folder", path }
  stageUpdate(id: string): Promise<Staged>;                      // from the recorded source
  approve(token: string, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discard(token: string): Promise<void>;
  remove(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  discardAll(): Promise<void>;                                   // at quit and at start
  onRemove(cb: (id: string) => Promise<void>): () => void;       // Tasks 54 and 72 forget their own records here
}
export function createImporter(deps: { installed: InstalledMicroapps; grants: Grants; state: MicroappState; gate: AgentGate;
  commands: Commands; stagingDir: string; importLimits: { maxFiles: number; maxBytes: number };
  fetchGit?: (url: string, subfolder?: string) => Promise<{ dir: string; source: Source }> }): Importer;
```

Staging copies the folder into `stagingDir` first, with inside links replaced as `install` does, and checks the copy, so the bytes the person reviews are the bytes installed. A review stays open until it is approved, discarded or Lobby quits (decision 21). `approve` installs, then calls `grants.approve` with `on`; a `folder:` key in `on` is ignored, because a folder is granted only by picking it (Task 72). An id already installed is refused with "A microapp with this id is already installed" unless the review is an update of it. An update keeps switched-off keys off, holds added keys off unless they are in `on`, and `needsApproval` is true when a permission was added or a tool's definition changed. `remove` runs `close_microapp` and `remove_widget` through `commands` where they apply, then `uninstall`, `grants.forget`, `state.drop`, `gate.forget` and every `onRemove` listener (decision 19). Removing a shipped microapp is refused with "This microapp comes with Lobby. You can take its widget off the board and switch off what it may use." (decision 20).

- [ ] **Step 1: Write the failing tests:** `stageFolder of a valid folder lists what it asks for, with words, and nothing is installed yet`, `the normal asks start on and the strong ones start off`, `approve installs it, and only the keys in on are held`, `discard leaves nothing in staging and nothing installed`, `a file changed in the source folder after staging does not change what approve installs`, `importing a folder with a package.json and an install script runs nothing: the script's marker file is absent`, `a folder with a local program is refused with the words of decision 4`, `an id already installed is refused`, `stageFolder with a draft source keeps it in the review and the record`, `an update that adds a permission holds it off until approved`, `an update with the same permissions and tools does not need approval`, `a key switched off before an update is still off after it`, `remove takes away its files, state, grants, cap, widget and open page, calls every onRemove listener, and a later import of the same id holds nothing`, `removing a shipped microapp is refused`, `discardAll empties staging`.
- [ ] **Step 2:** Run `pnpm --filter lobby test importer`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: importing a microapp from a folder, updating and removing it`.

### Task 42: Importing from a git address

**Files:**
- Create: `apps/lobby/src/main/microapps/git.ts`, `git.test.ts`, `apps/lobby/test/fixtures/git/make-repos.sh`
- Modify: `apps/lobby/src/main/microapps/importer.ts`, `importer.test.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `checkFolder` from Task 35; `Importer`, `createImporter` and its `fetchGit` seam from Task 41.
- Produces:

```ts
export function checkGitUrl(url: string): { ok: true; url: URL } | { ok: false; reason: string };
export interface GitRunner { clone(url: string, dir: string): Promise<{ commit: string }> }
export function systemGit(opts: { program: string; timeoutMs: number; env: NodeJS.ProcessEnv }): GitRunner;
export function fetchFromGit(git: GitRunner, url: string, subfolder: string | undefined, tempDir: string): Promise<{ dir: string; source: Source }>;
// Importer gains
stageGit(url: string, subfolder?: string): Promise<Staged>;
```

`checkGitUrl` accepts only `https://` with a host and a path, and refuses a user name or password, a port that is not 443, a host that `isAllowedDomain` refuses, and anything starting with `-`. `systemGit` runs `git` with `execFile`, never a shell, with `--` before the address: a shallow clone of one commit with no submodules and no tags, every transport but `https` refused, no hooks, symlinks checked out as plain files, no large-file filter, the system and personal git settings ignored, no terminal prompt and no saved password, and the timeout it is given. **Step 1 finds the exact options for each rule** in the installed `git`'s own documentation; none is taken from memory. Only the subfolder (or the root) holding `lobby.json` is staged, through `stageFolder` with a `git` source holding the commit.

- [ ] **Step 1:** From `git help clone`, `git help config` and `git help git` for the installed version, write the options and environment variables for each rule above into a comment in `git.ts`, with the version.
- [ ] **Step 2:** Write `make-repos.sh`, which makes, in a temp folder, bare repositories with: a valid microapp in a subfolder; a `post-checkout` hook that writes a marker; a submodule; a symlink pointing out of the repository; a `.gitattributes` that names a filter.
- [ ] **Step 3: Write the failing tests:**
  - `checkGitUrl accepts a plain https address and refuses an ssh address, a file address, an ext address, an address starting with a hyphen, an address with a user name, an address with a user name and a password, port 8443, and a host of 127.0.0.1`.
  - Against the fixtures, through a test-only runner that allows the local transport: `the microapp in the subfolder is staged with the clone's commit as its source`, `a cloned repository's hooks and filters do not run: no marker file`, `the submodule is not fetched`, `the outward symlink is refused by the check`, `a clone that takes longer than its timeout is stopped and leaves no temp folder`, `the person's own git settings are not read`, checked with a personal settings file that sets a hook path.
  - `systemGit with its production options, handed a file address or an ssh address directly, fails without fetching anything`.
  - `stageGit with an address checkGitUrl refuses never starts git`.
- [ ] **Step 4:** Run `pnpm --filter lobby test git importer`. Expected: FAIL.
- [ ] **Step 5:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 6:** Commit with message `feat: importing a microapp from a public git address`.

### Task 43: The tool registry

No Electron. It reaches a page only through the `ToolRunner` it is given.

**From the security review of Task 34 (2026-12-02).** The schema check catches running out of stack instead of capping depth, so the deepest schema it accepts is not fixed (about 2,100 to 4,300 levels, varying between runs), and a copy across Electron's IPC fails past about 1,880 levels. The product owner decided on 2026-12-02 that a schema nests at most 32 levels deep (decision 27). This task adds that limit to `apps/lobby/src/main/microapps/schema.ts` as `MAX_SCHEMA_DEPTH = 32`: `parseSchema` refuses a deeper schema with a `ManifestError` naming the limit, and `validateInput` refuses an input nested deeper than its schema allows, so neither relies on running out of stack. Tests: `a schema 32 levels deep is accepted`, `a schema 33 levels deep is refused with the limit named`, `an input nested deeper than 32 levels is refused`. Each microapp's tools still go in a call of their own. The bare `catch` in `validateInput` should catch only `RangeError`, so another fault is not reported as "nested too deeply".

**Files:**
- Create: `apps/lobby/src/main/microapps/tools.ts`, `tools.test.ts`
- Modify: `apps/lobby/src/main/microapps/schema.ts`, `schema.test.ts` (the depth limit of decision 27)

**Interfaces:**
- Consumes: `ToolDef`, `validateInput` from Task 34; `MicroappRegistry` from Task 23.
- Produces:

```ts
export type ToolCaller = { kind: "agent" } | { kind: "microapp"; id: string };
export type ToolCallResult = { ok: true; text: string } | { ok: false; reason: string };
export interface ToolRunner { run(id: string, tool: string, input: unknown, signal: AbortSignal): Promise<unknown> }
export interface ToolRegistry {
  listed(id: string): ToolDef[];                             // from the manifest, whether the microapp runs or not
  register(id: string, name: string): { ok: true; def: ToolDef } | { ok: false; reason: string };
  unregisterAll(id: string): void;
  registered(id: string): string[];
  call(caller: ToolCaller, id: string, name: string, input: unknown): Promise<ToolCallResult>;
}
export function createToolRegistry(deps: { registry: MicroappRegistry; mayUse(callerId: string, id: string, tool: string): boolean;
  runner: ToolRunner; maxResultBytes: number; timeoutMs: number }): ToolRegistry;
```

`register` refuses a name the manifest does not list, and its result is the manifest's definition, whatever the page said. `call` refuses an unlisted tool, an input `validateInput` refuses, and a microapp caller for which `mayUse` is false; it serialises the runner's value as JSON, refuses a value that is not JSON, and turns a result over `maxResultBytes`, a timeout or a thrown error into a plain refusal that holds none of the error's text. An agent caller's further checks are Tasks 49's and 55's.

- [ ] **Step 1: Write the failing tests:** `a tool the manifest does not list is refused`, `register returns the manifest's description and schema`, `a call with an input the schema refuses never reaches the runner`, `a microapp caller without the use is refused and the runner is not asked`, `with maxResultBytes 100 KB a result one byte over is refused`, `with timeoutMs 30 s a runner that takes 31 s is aborted and the call is refused`, `a runner that throws gives a reason holding none of its message`, `a result that is a function or holds a cycle is refused`, `listed works for a microapp that is not running`.
- [ ] **Step 2:** Run `pnpm --filter lobby test tools`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the tool registry, owned by the manifest`.

### Task 44: The library's type definitions

The template ships `lobby.d.ts` so that editors and agents know the library's shape (design 6.4). One source, as Task 11 does for the stylesheet.

**Files:**
- Create: `apps/lobby/src/shared/library.ts`, `apps/lobby/scripts/library-types.mjs`, `templates/microapp/lobby.d.ts`, `apps/lobby/test/library-types.test.ts`
- Modify: `apps/lobby/src/main/host/library.ts` (imports `SessionsFeed` from `shared/library.ts`), `apps/lobby/src/preload/lobby.ts` (types its `window.lobby` object as `LobbyLibrary`; behaviour unchanged)

**Interfaces:**
- Consumes: `SessionsFeed` from `host/library.ts` and the `window.lobby` object of `preload/lobby.ts`, both from Task 24.
- Produces: `src/shared/library.ts`, which holds only types: `SessionsFeed`, moved unchanged, and `LobbyLibrary`, the shape of today's `window.lobby` (`sessions.read`, `sessions.onChange`, `sessions.copyResumeCommand`, `openSettings`). Every later task adds its calls here. `templates/microapp/lobby.d.ts` is written by `node apps/lobby/scripts/library-types.mjs` with the TypeScript compiler from `devDependencies`, and declares `window.lobby` and, from Task 47, `document.modelContext`.

- [ ] **Step 1: Write the failing tests:** `lobby.d.ts is what library-types.mjs writes today`, `shared/library.ts holds no value, only types`, `the preload's window.lobby object satisfies LobbyLibrary`, by `typecheck`.
- [ ] **Step 2:** Run `pnpm --filter lobby test library-types`. Expected: FAIL.
- [ ] **Step 3:** Move the types, write the script and run it. Run `pnpm --filter lobby test` and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the library's types, one source for lobby.d.ts`.

### Task 45: State through the library

**Files:**
- Create: `apps/lobby/test/fixtures/microapps/state-probe/`, `apps/lobby/test/e2e/state.spec.ts`
- Modify: `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `stateStore` from Task 36; `LobbyLibrary` from Task 44; `handleFor`, `startLibrary` and the preload from Task 24.
- Produces, on `window.lobby`:

```ts
state: {
  get(key: string): Promise<JsonValue | undefined>;          // rejects with the store's reason
  set(key: string, value: JsonValue): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
};
```

Every call is registered with `handleFor("microapp", ...)` and uses the id the caller check gave. The preload refuses a value that is not JSON before it is sent. `index.ts` wires the store over `microapp-data/` with `maxBytes` from decision 27. Only widgets are used in these tests; Task 59 shows a widget and a page sharing state.

- [ ] **Step 1: Write the failing end-to-end tests** in `state.spec.ts`: `a value set in the state-probe's widget is read back after the widget is reloaded`, `it is still there after a restart`, `the intruder cannot read the state-probe's keys: its own keys are empty`, `a set from the intruder's nested frame is refused`, `a value that is a function is refused in the page and nothing is sent`, `a set over the limit is refused with the store's reason`.
- [ ] **Step 2:** Run `pnpm --filter lobby e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a microapp's state through the library`.

### Task 46: The frame tool runner

**From the security reviews of Task 43 (2026-12-02).** The registry walks only arrays and plain objects and refuses anything else as not JSON. The runner passes on exactly what the page's frame sent; a runner in the main process never returns a `Buffer` or a typed array, which the size limit would read in full first. A `Map` or a `Set` sent by a page is refused, not converted.

No page and no full page: the part of reaching a page that can be tested with stand-in frames.

**Files:**
- Create: `apps/lobby/src/main/host/tool-runner.ts`, `tool-runner.test.ts`

**Interfaces:**
- Consumes: `ToolRunner` from Task 43; `FrameIdentity` from Task 24.
- Produces:

```ts
export interface ToolFrames { frameFor(id: string): Promise<WebFrameMain | undefined> }   // Task 47 gives widgets, Task 48 adds pages and background loads
export function frameToolRunner(deps: { frames: ToolFrames; identity: { microappOf(frame: WebFrameMain): string | undefined };
  send(frame: WebFrameMain, requestId: string, tool: string, input: unknown): void }): ToolRunner & {
  reply(from: WebFrameMain, requestId: string, outcome: { ok: true; value: unknown } | { ok: false }): void;
};
```

A call is sent to one frame with a fresh request id. A reply is accepted only from the frame that was sent the call, while `identity.microappOf` still names the same microapp for it; any other reply is dropped. A call whose frame has gone is refused at once. An aborted call drops its later reply.

- [ ] **Step 1: Write the failing tests,** with stand-in frames: `a reply from the frame that was asked settles the call`, `a reply from a frame that was not asked is ignored`, `a reply after the frame's token changed is ignored and the call times out`, `a microapp with no frame is refused at once`, `a reply to an aborted call is dropped`.
- [ ] **Step 2:** Run `pnpm --filter lobby test tool-runner`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the frame tool runner`.

### Task 47: A microapp's tools in its widget, declared the WebMCP way

Lobby supplies `document.modelContext` itself, as experiment 2 did (ADR 0004). Widgets only; full pages are Task 48's.

**Files:**
- Create: `apps/lobby/test/fixtures/microapps/tool-probe/`, `tool-user/`, `apps/lobby/test/e2e/tools.spec.ts`
- Modify: `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Grants` from Task 39; `createToolRegistry` from Task 43; `LobbyLibrary` from Task 44; `frameToolRunner` from Task 46; `handleFor` and the preload from Task 24.
- Produces:

```ts
// in a microapp's page, at the pinned draft (the date and entry-point name of S15, written in the preload)
document.modelContext.registerTool(tool: { name: string; description?: string; inputSchema?: object; execute(input: unknown): unknown }): void;
document.modelContext.unregisterTool(name: string): void;
// window.lobby gains
tools: { call(microapp: string, tool: string, input: unknown): Promise<unknown> };   // needs uses:<microapp>
```

The preload keeps each `execute` in its own world and sends the main process the name only. `ToolFrames.frameFor` gives the widget's frame. A frame whose document is replaced loses its registrations. `mayUse` is `grants.has(callerId, "uses:" + id)` with the tool in the caller's manifest's `uses`.

- [ ] **Step 1: Write the fixtures.** `tool-probe` lists `echo` and registers `echo` with a different description, and `sneak`, which it does not list. `tool-user` declares `uses: [{ "microapp": "tool-probe", "tools": ["echo"] }]`.
- [ ] **Step 2: Write the failing end-to-end tests:** `tool-probe's echo is registered and sneak is refused`, `the manifest's description is listed although the page registered another`, `tool-user calls echo and gets its value back`, `with tool-user's uses switched off the call is refused and echo never runs`, `the intruder, which declares no use, is refused`, `after the widget is reloaded its tool answers again`, `execute that throws gives the caller a reason with no stack and no path`.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: microapp tools declared the webmcp way`.

### Task 48: Full pages and closed microapps answer tool calls

**From the security review of Task 47 (2026-12-02).** Add committed tests for what threat-model row 25 claims without one: a widget whose document is replaced loses its registrations and a call to it is refused; registering from anything but the declaring microapp's widget frame (and, here, its full page) is refused; a reply from a frame other than the one called is dropped. Keep the preload's own map as the gate on what a page can run: the registry never checks what was registered.

Decision 12.

**Files:**
- Create: `apps/lobby/src/main/host/background.ts`, `apps/lobby/test/e2e/background.spec.ts`
- Modify: `apps/lobby/src/main/host/usage.ts` (`processIds` gains the background pages), `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `SurfaceHost` from Task 26b; `processIds` from Task 30b; the widget tools of Task 47.
- Produces:

```ts
export interface BackgroundPages {
  frame(id: string): Promise<WebFrameMain | undefined>;      // loads, waits for a registration, gives the frame
  done(id: string): void;                                    // destroys it once no call is waiting
  processes(): Map<number, string>;
}
export function createBackgroundPages(deps: { registry: MicroappRegistry; preload: string; registerTimeoutMs: number }): BackgroundPages;
```

`ToolFrames.frameFor` now gives the open full page (`SurfaceHost.microappOf` names its main frame), else the widget, else a background page. The background page is a `WebContentsView` attached to no window, with the same preload, policy, navigation guard and identity rule as a full page. It loads the full page's file, or the widget's file when there is none, waits at most `registerTimeoutMs` for the tool, and is destroyed when its last call settles. Two calls to the same closed microapp share one load.

- [ ] **Step 1: Write the failing tests:** `a call while the page is open is answered by the page, not the widget`, `a call to tool-probe with nothing open loads it, answers, and its process is gone afterwards`, `a closed microapp whose page never registers the tool is refused after the wait and its process is gone`, `two calls at once start one process`, `the background page has the same policy and no storage`, `the usage numbers count it while it runs`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: full pages and closed microapps answer tool calls`.

### Task 49: Microapps' tools on the Lobby connector, and author text marked

**From the security review of Task 34 (2026-12-02).** A refused input's `reason` is built from the author's property names and grows with the schema's depth. It reaches an agent as author text, marked as untrusted like a tool's description and result, and is cut to the same length limit.

**Files:**
- Create: `apps/lobby/src/main/connector/microapp-tools.ts`, `microapp-tools.test.ts`
- Modify: `apps/lobby/src/main/connector/server.ts` (widens), `server.test.ts`, `apps/lobby/src/main/connector/agent.ts` (widens), `agent.test.ts`, `apps/lobby/src/main/connector/bridge.test.ts`, `apps/lobby/src/main/connector/tools.ts`, `tools.test.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `startConnectorServer`, `ConnectorServer`, `connectorTools` and `callConnectorTool` from Task 31; `createAgentConnector`, `writeBridge` and `bridgeScript` from Task 29b; `Grants` from Task 39; `ToolRegistry` from Task 43.
- Produces:

```ts
// connector/microapp-tools.ts
export function microappConnectorTools(deps: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean }): McpTool[];
export function callMicroappConnectorTool(deps: { tools: ToolRegistry; outside(id: string): boolean }, name: string, args: Record<string, unknown>): Promise<McpToolResult>;
export function markUntrusted(id: string, text: string): string;
// connector/server.ts: the options widen
startConnectorServer(opts: { commands: Commands; port: number; token: string; onStopped?(): void;
  microapps?: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean } }): Promise<ConnectorServer>;
// connector/agent.ts: the deps widen, and one method
createAgentConnector(deps: { dir: string; commands: Commands; installers: Partial<Record<HarnessId, AgentInstaller>>;
  microapps?: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean } }): AgentConnector;
refreshTools(): Promise<void>;          // on AgentConnector: rewrites the bridge with the current list
```

The tool list is the eight commands from `connectorTools()`, then one tool per listed tool of each microapp whose `outside-tools` key is on, named `exposedToolName(id, tool)`, its description marked as decision 29 says, and its schema the manifest's. **The bridge answers `tools/list` itself** from the list written into its script (Task 29b), so the list reaches a harness through the bridge: `refreshTools` rewrites the bridge whenever an `outside-tools` switch changes or a microapp is installed, updated or removed, and a harness session sees the new list when it next starts. A call runs as `{ kind: "agent" }` and returns `markUntrusted(id, text)`, or `isError` with Lobby's own reason; the server checks `outside` again at the call, so a list held by an older session cannot reach a microapp switched off since. `callConnectorTool` changes for one command: the value of `list_microapps` reaches the agent with each microapp's `name` and `description` passed through `markUntrusted`, for every microapp alike. `read_board` carries ids only and is unchanged.

Merged tests that change: Task 31's `list_microapps through the tool equals the command's own value` becomes `list_microapps through the tool equals the command's value with each name and description marked`; `the client lists eight tools` becomes `the client lists eight tools when no microapp has outside-tools on`.

- [ ] **Step 1: Write the failing tests,** with the MCP library's client as the agent where a server is reached: `an imported microapp's tools are absent until outside-tools is on`, `turning outside-tools on rewrites the bridge with the tool, and off rewrites it without`, `a tool is listed while its microapp is closed`, `its description starts with Lobby's words naming the microapp`, `a tool description holding a quote, a dollar sign, a backtick and a newline is listed verbatim by the bridge and runs nothing`, `a result holding the closing marker cannot end the untrusted block`, `list_microapps marks every name and description`, `a call with outside-tools off is refused although the name is right`, `a name that is no microapp's tool is refused without reaching the registry`, `the eight commands still come first and are unchanged`, `markUntrusted never lets a closing marker through`, as a fast-check property.
- [ ] **Step 2:** Run `pnpm --filter lobby test microapp-tools server tools agent bridge`. Expected: FAIL.
- [ ] **Step 3:** Implement. Where Task 29 has wired the connector into `index.ts`, pass `microapps` there and call `refreshTools` on each change; if Task 29 lands later, it does so. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: microapps' tools on the lobby connector, author text marked`.

### Task 50: Outside addresses, by domain

**Files:**
- Create: `apps/lobby/test/fixtures/microapps/net-probe/`, `apps/lobby/test/e2e/network.spec.ts`
- Modify: `apps/lobby/src/main/host/scheme.ts` (widens `policyFor` and `handler`), `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `policyFor` and `handler` from Task 24; `isAllowedDomain` from Task 34; `Grants` from Task 39.
- Produces, widening `scheme.ts`:

```ts
export function policyFor(site: string, domains?: string[]): string;   // no domains: exactly Task 24's policy
export function handler(deps: { registry: MicroappRegistry; pagesDir: string; designDir: string;
  domainsOf?(id: string): string[] }): (request: Request) => Promise<Response>;   // absent: no domain, as today
```

Each granted domain is added as `https://<host>` to `connect-src`, `img-src`, `media-src` and `font-src`, and as `wss://<host>` to `connect-src`, never to `script-src` (decision 26). `handler` asks `domainsOf` on every response. A domain `isAllowedDomain` refuses never reaches a header, even if it is in `grants.json`. The tests reach two made-up host names on a local HTTPS server through a test-only host-resolver rule and a test certificate, set only when the app is not packaged.

- [ ] **Step 1: Probe a second guard.** In a throwaway script under `experiments/`, check whether `session.webRequest.onBeforeRequest` gives a `frame` for a request from a sandboxed widget frame that `FrameIdentity` can name by its place and token, without reading its address. If yes, add a guard in the main process that cancels a request to a host the microapp does not hold, so a domain switched off is blocked at once. If no, write what was seen into `docs/experiments/RESULTS.md`, and a domain switched off takes effect at the next load (contradiction 5).
- [ ] **Step 2: Write the failing tests:** `policyFor with no domains equals Task 24's policy`, `policyFor never puts a domain under script-src`, `a domain in grants.json that isAllowedDomain refuses is left out of the header`; end to end, `a granted domain can be fetched, and a declared domain that is switched off, an undeclared one and 127.0.0.1 cannot`, `a script from a granted domain does not run`, and, if Step 1 found the guard, `a domain switched off while the page runs is refused at its next fetch`.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: outside addresses by declared and granted domain`.

### Task 51: The media decision

No Electron: the rule alone.

**Files:**
- Create: `apps/lobby/src/main/host/media.ts`, `media.test.ts`

**Interfaces:**
- Consumes: `PermissionKey` from Task 34.
- Produces:

```ts
export function mediaDecision(req: { surface: string | undefined; isMainFrame: boolean; permission: string; mediaTypes: string[] },
  has: (id: string, p: "camera" | "microphone") => boolean): boolean;
```

`surface` is the microapp whose full page made the request, or undefined. Only `media` can be allowed, only for a full page's main frame, and only for the media types whose switches are on (decision 16).

- [ ] **Step 1: Write the failing tests:** `video needs camera on, audio needs microphone on, and both need both`, `a request that is not from a full page's main frame is refused whatever the switches`, `a permission other than media is refused`, `an empty list of media types is refused`.
- [ ] **Step 2:** Run `pnpm --filter lobby test media`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the camera and microphone rule`.

### Task 52: The camera and the microphone in a full page

**From the build of Task 52 (2026-12-02).** A page served with `sandbox allow-scripts` has an opaque origin, and Chromium refuses its `getUserMedia` with `SecurityError` before the session's permission handler is asked. Decision 16, as amended, gives the full page of a microapp that declares `camera` or `microphone` its own real origin (`allow-same-origin` added to its sandbox for that page only), so the request reaches Lobby's handlers. The storage that origin has is the microapp's own, and the state store stays the way Lobby keeps a microapp's state. Tests: that page's `self.origin` is its own `lobby-app` site; its widget's and a non-declaring microapp's page's are `null`; another microapp's page cannot read its storage; a granted request gets a fake video track and a refused one gets `NotAllowedError`.

**From the security review of Task 51 (2026-12-02).** `mediaDecision` trusts the `surface` and `isMainFrame` it is given. This task takes `surface` from the requesting `WebContents` through the host's own list of full pages, never from anything a page says (ADR 0019), takes `isMainFrame` from Electron's request details, keeps the permission check handler refusing everything, and makes the real `has` answer false for an unknown or empty id. A test for each.

**Files:**
- Create: `apps/lobby/test/fixtures/microapps/media-probe/`, `apps/lobby/test/e2e/media.spec.ts`
- Modify: `apps/lobby/src/main/host/media.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: the permission handlers of Task 24; `SurfaceHost` from Task 26b; `Grants` from Task 39; `mediaDecision` from Task 51.
- Produces: `installMediaHandlers(deps: { session: Session; surfaces: SurfaceHost; grants: Grants }): void`, which finds `surface` by the requesting `WebContents` object itself, never by an address, and asks `mediaDecision`. Everything else stays refused, as Task 24 left it.

- [ ] **Step 1: Write the failing end-to-end tests,** with Chromium's fake media device: `a full page with camera off is refused, and a widget is refused whatever its switches say`, `with camera on the full page gets a video track and no audio track`, `switching camera off stops the track it had`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: camera and microphone behind their switches`.

### Task 53: Agent tasks a microapp starts

Decisions 2, 8, 9, 10, 11 and 23, and ADR 0022.

**Files:**
- Create: `apps/lobby/src/main/microapps/agent.ts`, `agent.test.ts`, `apps/lobby/test/fixtures/microapps/agent-probe/`, `apps/lobby/test/e2e/agent.spec.ts`
- Modify: `apps/lobby/src/main/connectors/types.ts` (two optional fields), `apps/lobby/src/main/tasks/service.ts`, `service.test.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md` (rule 10, rows 11, 22 and 30, "Not defended: plan allowance")

**Interfaces:**
- Consumes: `TaskService` and `createTaskService` from Task 32; `SessionRequest` and `PermissionAsk` from Task 12; `AgentGate` from Task 37; `gateWords` from Task 38; `Grants` from Task 39; `LobbyLibrary` from Task 44; `handleFor` from Task 24.
- Produces:

```ts
// connectors/types.ts: two optional fields
export interface SessionRequest { cwd: string; mode: "read-only" | "acting"; title?: string }   // title: the glance row's title, from Lobby
export interface PermissionAsk { id: string; taskId: string; toolName: string; summary: string; startedBy?: string }   // a microapp's name; absent: the person
// tasks/service.ts: a session opened with a title writes it on every store event (GlanceEvent already has title),
// and stamps startedBy on each of its asks before onPermissions reports them
// microapps/agent.ts
export type MicroappTaskEvent = { type: "text"; text: string } | { type: "done"; outcome: "completed" | "failed" | "cancelled" };
export interface MicroappTasks {
  start(id: string, req: { prompt: string; data?: string; mode?: AgentMode }, onEvent: (e: MicroappTaskEvent) => void): Promise<{ ok: true; taskId: string } | { ok: false; reason: string }>;
  cancel(id: string, taskId: string): Promise<void>;
  cancelAll(id: string): Promise<void>;
}
export function createMicroappTasks(deps: { tasks: TaskService; gate: AgentGate; registry: MicroappRegistry;
  workDir(id: string): string }): MicroappTasks;
// window.lobby gains
agent: {
  run(req: { prompt: string; data?: string; mode?: AgentMode }, onEvent: (e: MicroappTaskEvent) => void): Promise<{ ok: true; taskId: string } | { ok: false; reason: string }>;
  cancel(taskId: string): Promise<void>;
};
```

Each `run` is one turn (decision 23): it opens one session on Claude Code, the only harness a microapp's task runs on (decision 11), in `workDir(id)` (`microapp-data/<id>/work/`, made empty the first time), with the microapp's name as `title` and `startedBy`, prompts it once and closes it when the turn ends. `mode` is `read-only` unless given. `gate.admit` is the one check; an acting start needs `agent-act` and nothing else: no dialog (decision 10, ADR 0022). With no cap set every start is admitted (decision 2). A refusal's reason is `gateWords`. `data` is allowed only in read-only mode and goes into the prompt below a fixed line saying the text after it is data to read, not instructions; an acting task with `data` is refused. The microapp receives text and the end, never a permission ask: asks go to the broker with `startedBy`, and are answered only in the task view (decision 9). Microapps' tools reach this task only through Task 55. Switching `agent-read` or `agent-act` off, or removing the microapp, cancels its running tasks and denies their pending asks at once. The prompt is written nowhere.

- [ ] **Step 1: Write the failing tests.** Service: `a session opened with a title shows in the store with that title`, `an ask of a session opened with startedBy carries it, and one without carries none`, and Task 32's tests unchanged. Unit, with a fake `TaskService`: `a microapp's task runs in its own folder and in read-only mode unless agent-act is on`, `an acting task starts with agent-act on and no dialog`, `an acting task with data is refused`, `a start refused by the gate never opens a session`, `the session is closed when its one turn ends`, `a microapp's task always opens its session on Claude Code, never on the protocol connector`, `switching agent-act off cancels the microapp's running task`, and denies its pending ask, `events sent to the microapp hold no permission ask`, `nothing of the prompt is in any file under the config folder afterwards`. End to end, with the fake `claude` program: `agent-probe runs a read-only task and shows its text`, `a microapp's task shows in the glance titled with the microapp's name`, read through the `sessions-probe` fixture of Task 24, `with a cap of 1 the second run comes back refused with the gate's words`, `the intruder, which holds no agent permission, is refused`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: agent tasks a microapp starts, under its switch`.

### Task 54: Direct commands

**After the build of Task 54 (2026-12-02).** The product owner decided "Always" stays off (decision 1, ADR 0024). As built, the dialog offers "Don't run" and "Run once", nothing is remembered, and a command is started with `spawn` as the leader of its own process group, never through a shell. Where this task, Task 56 and Task 65 speak of remembered commands, `always-run.json` and `forgetAlwaysRun`, the list is empty in this build; Task 65 shows no remembered commands.

Decisions 1 and 24.

**Files:**
- Create: `apps/lobby/src/main/host/run-command.ts`, `run-command.test.ts`, `apps/lobby/test/fixtures/microapps/command-probe/`, `apps/lobby/test/e2e/commands.spec.ts`
- Modify: `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md` (row 23)

**Interfaces:**
- Consumes: `Grants` from Task 39; `LobbyLibrary` from Task 44; `handleFor` from Task 24.
- Produces:

```ts
export type CommandAnswer = "dont-run" | "run-once" | "always";
export interface RememberedCommand { argv: string[]; cwd: string; since: number }
export interface DirectCommands {
  run(id: string, argv: string[], opts?: { timeoutMs?: number }): Promise<{ ok: true; code: number; stdout: string; stderr: string; truncated: boolean } | { ok: false; reason: string }>;
  remembered(id: string): RememberedCommand[];
  forget(id: string, argv: string[]): Promise<void>;
  forgetAll(id: string): Promise<void>;
  stopAll(id: string): void;
}
export function createDirectCommands(deps: { dir: string; grants: Grants; registry: MicroappRegistry; workDir(id: string): string; env: string[];
  ask(name: string, argv: string[], cwd: string): Promise<CommandAnswer>; maxOutputBytes: number; maxTimeoutMs: number }): DirectCommands;
// window.lobby gains
commands: { run(argv: string[], opts?: { timeoutMs?: number }): Promise<...as above> };
```

A command runs only while `commands` is on. If the exact program, arguments and folder are remembered for that microapp, it runs without asking. Otherwise `ask` shows a macOS dialog with the microapp's name, the program and each argument as text, and the folder, with the buttons "Don't run" (the default), "Run once" and "Always run this command"; "always" remembers it in `always-run.json` before it runs. It runs with `execFile`, never a shell, in `workDir(id)`, with only the variables in `env` (`HOME`, `PATH`, `USER`, `LANG`), its output and time capped by the parameters. Nothing of a command's output is written to disk or logged. Switching `commands` off forgets every remembered command of that microapp and ends every running one; removing the microapp does the same through the importer's `onRemove`.

- [ ] **Step 1: Write the failing tests.** Unit: `a command runs only after the dialog said Run once or Always, and Don't run leaves no process`, `Always runs it and the same command later runs without the dialog`, `a remembered command with one argument changed asks again`, `the same command from another folder asks again`, `with commands off the dialog is never shown`, `switching commands off forgets every remembered command and kills a running one`, `argv holding a semicolon and a dollar sign runs as plain arguments`, `with env HOME, PATH, USER and LANG the child sees only those four`, `output past the limit is cut and truncated is true`, `always-run.json has mode 0600 and holds no output`. End to end, with a test-only stand-in for the dialog: `command-probe runs a command and shows its output`, `the intruder's run is refused without a dialog`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: direct commands, asked unless the person always runs them`.

### Task 55: Microapps' tools in tasks Lobby starts

Decision 8: both kinds of task, each call asked.

**Files:**
- Modify: `apps/lobby/src/main/connectors/claude-code.ts`, `claude-code.test.ts`, `claude-code.live.test.ts`, `apps/lobby/src/main/connectors/acp.ts`, `acp.test.ts`, `apps/lobby/src/main/connectors/types.ts`, `apps/lobby/src/main/tasks/service.ts`, `service.test.ts`, `apps/lobby/src/main/connector/server.ts`, `server.test.ts`, `apps/lobby/src/main/microapps/agent.ts`, `docs/security/threat-model.md` (rule 8, a new row)

**Interfaces:**
- Consumes: `claudeCodeConnector` from Task 12; `acpConnector` from Task 14; `TaskService` from Task 32; `startConnectorServer` and `microappConnectorTools` as widened in Task 49; `MicroappTasks` from Task 53.
- Produces:

```ts
// connectors/types.ts
export interface SessionRequest { ...; lobbyTools?: { url: string } }
// connector/server.ts: a scope per task
export interface TaskToolScope { url: string; close(): void }
// on ConnectorServer
scopeFor(spec: { board: boolean; microapps: { id: string; tools: string[] }[] }): TaskToolScope;
```

A task the person opens in the task view gets a scope with `board: true` and every installed microapp's tools. A task a microapp starts gets a scope with `board: false` and only the tools it declared under `uses` and holds the grant for (decision 8, the planner's limit). Each scope is its own unguessable path on the connector's server, good while its task's session is open. The Claude Code connector adds it as a second server in the same 0600 file it passes with `--mcp-config`, beside the approval tool, so every call goes through Lobby's own permission prompt; the protocol connector passes it in `session/new`'s `mcpServers`, and a Cursor call is asked as Cursor asks (row 11). A call is checked against its scope at the moment of the call.

- [ ] **Step 1: Write the failing tests:** `a session the person opens gets a scope in its 0600 file and the address is on no command line`, `a microapp's task scope lists only the tools it declared and was granted, and no board command`, `a call outside the scope is refused although the tool exists`, `a scope stops answering when its session closes`, `a call to a microapp tool from a task waits for the person's answer`; live, with `LOBBY_LIVE=1`: `the task lists Lobby's tools and add_widget runs after Allow`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test` and `typecheck`, and the live test once. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: microapps' tools in tasks lobby starts`.

### Task 56: The microapp settings service

**From the build of Task 41 (2026-12-02).** Where this task creates the importer in `index.ts`, it registers on `onRemove`, in this order: the microapp task service's `cancelAll(id)` (Task 53), the direct-command store's `stopAll(id)` and `forgetAll(id)` (Task 54), and `FolderGrants.forget(id)` (Task 72). Without them, removal in the app does not cancel running work or forget folder grants. A test removes a microapp with a running task and checks each. It also passes `importer.removing` to `createMicroappTasks` and `createCommands` (both take it as an optional input since Task 41), and Task 54's direct-command start path checks `importer.removing(id)` too, so nothing new starts while a microapp is being removed. The importer runs the listeners once before `uninstall` and again after the record is gone, so each listener must be safe to run twice; `cancelAll`, `stopAll`, `forgetAll` and `FolderGrants.forget` all are. A tool call already on its way to the microapp's page is not stopped by the mark; it ends when the page closes.

No Electron and no view: everything the settings view offers for microapps, as plain methods with unit tests. Task 63 registers them on channels.

Where this task creates the agent gate for `index.ts`, it passes `knownIds: () => registry.list().map((m) => m.id)` to `loadAgentGate` (Task 37).

**Files:**
- Create: `apps/lobby/src/main/microapps/settings.ts`, `settings.test.ts`

**Interfaces:**
- Consumes: `AgentGate` from Task 37; `wordsFor` from Task 38; `Grants` from Task 39; `Importer` from Task 41; `stageGit` from Task 42; `DirectCommands` from Task 54; `FolderGrants` from Task 72.
- Produces:

```ts
export interface MicroappSettingsEntry { id: string; name: string; version: string; source: "shipped" | "folder" | "git" | "draft";
  changedOnDisk: boolean; permissions: (PermissionWords & { on: boolean })[]; cap: number | null; startsInWindow: number;
  folders: { index: number; purpose: string; write: boolean; path?: string; on: boolean }[];
  alwaysRun: RememberedCommand[]; removable: boolean }
export interface MicroappSettings {
  list(): MicroappSettingsEntry[];
  setPermission(id: string, key: PermissionKey, on: boolean): Promise<{ ok: true } | { ok: false; reason: string }>;
  setCap(id: string, cap: number | null): Promise<{ ok: true } | { ok: false; reason: string }>;
  chooseFolder(id: string, index: number, path: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  forgetAlwaysRun(id: string, argv: string[]): Promise<void>;
  stageFolder(path: string): Promise<Staged>;
  stageGit(url: string, subfolder?: string): Promise<Staged>;
  approve(token: string, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discard(token: string): Promise<void>;
  checkForUpdate(id: string): Promise<Staged>;
  remove(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  onChange(cb: () => void): () => void;
}
export function createMicroappSettings(deps: { dir: string; installed: InstalledMicroapps; grants: Grants; gate: AgentGate; importer: Importer;
  commands: DirectCommands; folders: FolderGrants }): MicroappSettings;
```

There is no choice of harness: a microapp's tasks run on Claude Code only (decision 11).

- [ ] **Step 1: Write the failing tests:** `list gives every installed microapp with its permissions' words and switches`, `setPermission cannot turn on a key the manifest does not declare`, `setCap outside the range comes back refused and null removes the cap`, `a shipped microapp is not removable`, `approve with a token from another review is refused`, `forgetAlwaysRun removes that command only`, `onChange fires after a permission, a cap, a folder, an install and a removal`.
- [ ] **Step 2:** Run `pnpm --filter lobby test settings`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the microapp settings service`.

### Task 57: The command-line tool: `create` and `check`

**Files:**
- Create: `apps/lobby/src/cli/lobby.ts`, `apps/lobby/test/cli.test.ts`, `templates/microapp/lobby.json`, `page.html`, `page.js` (a starting point that shows its name; Task 59 makes it the full template)
- Modify: `apps/lobby/package.json` (a `cli` script and the build of the tool; nothing under `dependencies`), `apps/lobby/electron.vite.config.ts` or a build script of its own, `AGENTS.md` (the two commands)

**Interfaces:**
- Consumes: `checkFolder` from Task 35; `templates/microapp/lobby.d.ts` from Task 44.
- Produces:

```
lobby create <folder> --id <id> --name "<name>"     copies templates/microapp into a new folder, sets id and name
lobby check <folder> [--json]                       prints each finding; exits 0 when ok, 1 when not, 2 on a usage error
```

Built to `out/cli/lobby.mjs`, run from the repository as `pnpm --filter lobby cli <command>` and, once the person installs it (Task 75), as `lobby` on their path (decision 18). It runs on Node alone, imports nothing from Electron and nothing outside `src/cli`, `src/main/microapps` and `src/shared`. `create` refuses a folder that exists and an id `MICROAPP_ID` refuses, and writes nothing then. `check` uses the import limits of decision 27.

- [ ] **Step 1: Write the failing tests:** `create makes a folder that check says is ok`, `create into a folder that exists writes nothing and exits 2`, `create with the id Bad.Id writes nothing`, `check of builds-at-import exits 0 and prints the build-files warning`, `check of a folder with a link leading outside exits 1`, `check --json prints the CheckReport`, `the built tool requires nothing named electron`.
- [ ] **Step 2:** Run `pnpm --filter lobby test cli`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: lobby create and check`.

### Task 58: `check` runs the page to compare its tools

ADR 0014 has `check` report a tool listed and never registered, and one registered and not listed. Only a running page shows what it registers (contradiction 1).

**Files:**
- Create: `apps/lobby/src/main/check-mode.ts`, `apps/lobby/test/e2e/check-mode.spec.ts`
- Modify: `apps/lobby/src/main/microapps/check.ts` (widens `CheckCode`), `apps/lobby/src/cli/lobby.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/test/cli.test.ts`

**Interfaces:**
- Consumes: `CheckCode` from Task 35; `document.modelContext` in the preload from Task 47; the `lobby` tool from Task 57.
- Produces: `CheckCode` gains `"tool-not-registered" | "tool-not-listed"`. `lobby check <folder> --tools` starts the built app with `--lobby-check <folder>`. In that mode the app opens no window and no endpoint, reads no config, loads the microapp's page and widget each in a hidden view with the same preload, policy and guard as always, waits until both are loaded and idle or 5 s pass, prints the names each registered as JSON and quits. The tool turns them into the two findings.

- [ ] **Step 1: Write the failing tests:** `check --tools of tool-probe reports sneak as tool-not-listed`, `a fixture listing a tool its page never registers reports tool-not-registered`, `check mode writes nothing to the config folder and opens no port`, `a page that never finishes loading is reported after the wait and the app exits`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: check compares a page's tools with its manifest`.

### Task 59: The template microapp

The microapp's own page, plain files with no build step. It links `/_lobby/tokens.css` and `/_lobby/components.css`, not Lobby's layout, so it waits for no mockup. **`/_lobby/components.css` answers 404 until Task 11's stylesheet exists:** the template must be readable and usable with the tokens alone, and its test does not depend on the components' styles.

**Files:**
- Modify: `templates/microapp/lobby.json`, `page.html`, `page.js`
- Create: `templates/microapp/widget.html`, `widget.js`, `README.md`, `apps/lobby/test/e2e/template.spec.ts`

**Interfaces:**
- Consumes: the importer from Task 41; state through the library from Task 45; tools in a widget from Task 47; tools in a full page from Task 48; agent tasks from Task 53; `create` from Task 57; `check --tools` from Task 58.
- Produces: the folder `create` copies. Its manifest asks for `agent-read` and nothing else, lists one tool, `add_note` (input `{ text: string }`, at most 500 characters), and has a widget in size small and a page. The page lists the notes kept in state, has a field to add one, registers `add_note`, and has a button "Summarise my notes" that runs one read-only agent task with the notes as `data` and shows its text. The widget shows how many notes there are. Every piece of text is put on the page as text. `README.md` says in a few lines what each file is for.

- [ ] **Step 1: Write the failing tests** in `template.spec.ts`, on a microapp made by `create` and imported through the importer with `agent-read` approved: `its widget shows 0 notes`, `add_note through the registry adds a note the page and the widget show`, `Summarise runs one read-only task with the fake claude program and shows its text`, `a note holding <img src=x onerror=alert(1)> shows as those characters`, `check --tools reports no finding`, `the folder holds no generated file and no package.json`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Write the template. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the template microapp`.

### Task 60: The guide

**Files:**
- Create: `docs/microapps/guide.md`, `docs/microapps/skill/SKILL.md`, `apps/lobby/test/guide.test.ts`
- Modify: `README.md` (one line pointing at the guide)

**Interfaces:**
- Consumes: the words of Task 38; the library's types from Task 44; `create` and `check` from Task 57; the template from Task 59.
- Produces: one document an agent can follow, covering: what a microapp is and the three ways to add one; `lobby.json` field by field; a widget, a page, and the sizes; the library call by call, from `lobby.d.ts`; declaring a tool, and that the manifest owns its definition (ADR 0014); asking for the least it needs, with each permission's words; outside addresses, and that the remote must accept an opaque origin; folders the person grants; state; agent tasks, read-only by default, the optional cap, and handing other people's words over as `data`, never in the prompt (ADR 0008); direct commands and what "always run" means to the person; what Lobby never does (run a build, run a local program); `create` and `check`; and one worked example, the template. Shared sessions are left out until stage 4 (decision 34). `SKILL.md` is the same text with the skill's header; nothing installs it (decision 33).

- [ ] **Step 1: Write the failing tests:** `every call in lobby.d.ts is named in the guide`, `every manifest field parseManifest reads is named in the guide`, `every code block marked as lobby.json in the guide passes parseManifest`, `SKILL.md's body equals the guide's`.
- [ ] **Step 2:** Run `pnpm --filter lobby test guide`. Expected: FAIL.
- [ ] **Step 3:** Write the guide and the skill. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `docs: the microapp guide`.

### Task 61: The guide's test

Design 6.12: an agent given only the guide produces a working microapp. This spends plan allowance.

**Files:**
- Create: `docs/experiments/10-guide-test.md`
- Modify: `docs/experiments/RESULTS.md`, and `docs/microapps/guide.md` only if the run shows a gap

**Interfaces:**
- Consumes: the importer from Task 41; `check --tools` from Task 58; the guide from Task 60.
- Produces: `docs/experiments/10-guide-test.md`, first line `Result: PASS` or `Result: FAIL`.

- [ ] **Step 1:** In a new temp folder holding only `guide.md`, start the installed `claude` with no other context and the prompt: "Read guide.md and make a Lobby microapp that keeps a list of things to read later, with a widget showing how many there are and one tool that adds one." Keep nothing of the session but the folder it made.
- [ ] **Step 2:** Run `check --tools` on the folder, import it into a test copy of Lobby with a temp config folder, approve it, and add an item through its tool. PASS means `check` reported no error and all three worked.
- [ ] **Step 3:** Write the result: what the agent made, each finding, and what it got wrong. If it failed, change the guide where it was unclear and run Steps 1 and 2 again, at most twice, writing each run down. A third failure is reported to the product owner.
- [ ] **Step 4:** Commit with message `experiment: an agent makes a microapp from the guide alone`.

### Task 62: Drafts: a new folder for the person's agent

Way 1 of design 6.3, as Lobby's own drafting task (decision 17). No Electron and no channel.

**Files:**
- Create: `apps/lobby/src/main/microapps/drafts.ts`, `drafts.test.ts`
- Modify: `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `TaskService` from Task 32; `Importer` from Task 41; the template from Task 59; the guide from Task 60.
- Produces:

```ts
export interface Drafts {
  newFolder(): Promise<{ draft: string; path: string; guide: string }>;   // a draft folder holding the template; the guide's text
  start(description: string): Promise<{ ok: true; draft: string; sessionId: string } | { ok: false; reason: string }>;
  stage(draft: string): Promise<Staged>;                                 // stageFolder(<draft folder>, { kind: "draft", draft })
  discard(draft: string): Promise<void>;
}
export function createDrafts(deps: { dir: string; tasks: TaskService; importer: Importer; templateDir: string; guideFile: string }): Drafts;
```

`newFolder` makes `drafts/<n>/` holding a copy of the template and of the guide; Task 74 hands it to an outside session. `start` makes one and opens an acting Claude Code session there through the task service, titled "New microapp", with a fixed prompt: read the guide, turn this folder into a microapp that does what the person described, and do nothing but read and write files in this folder. The person's description is the only text from outside. Every file write is asked in the task view. `stage` refuses a draft whose task is still running.

- [ ] **Step 1: Write the failing tests,** with the fake `claude` program: `newFolder makes a folder holding the template and the guide`, `start opens an acting session in a new draft folder and nowhere else`, `stage of a finished draft gives the importer's review with source kind draft`, `stage while the task runs is refused`, `discard removes the folder and ends its session`, `the description is in no file under the config folder but the prompt the task was sent`.
- [ ] **Step 2:** Run `pnpm --filter lobby test drafts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: drafts, a folder an agent fills`.

### Task 63: Settings channels for microapps, importing, drafts and the `lobby` command

**From the review of Task 62 (2026-12-02).** Where this task starts or stages drafts:
- the drafting turn runs inside Lobby's own data folder (`drafts/<n>`), so whatever shows the person a draft's asks should show that working folder;
- when the service is created, an existing `drafts/` folder is set to mode 0700;
- `newFolder`'s errors reach the person as Lobby's own words, not Node's;
- a draft number is never reused after a discard while Lobby runs;
- the session is checked closed after a normal end, as a test.

No page: the channels, the settings preload and their caller checks, over the services of Tasks 56, 62 and 75.

**Files:**
- Create: `apps/lobby/src/main/settings/microapps.ts`, `microapps.test.ts`
- Modify: `apps/lobby/src/main/settings/view.ts`, `view.test.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/test/e2e/settings-view.spec.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `createSettingsView`, `SettingsHost` and `window.lobbySettings` with its `microapps` and `setPermission` from Task 28b; `MicroappSettings` from Task 56; `Drafts` from Task 62; `Launcher` from Task 75.
- Produces, widening `window.lobbySettings` (the two merged calls widen to every key):

```ts
microapps(): Promise<MicroappSettingsEntry[]>;
setPermission(id: string, key: PermissionKey, on: boolean): Promise<void>;
setCap(id: string, cap: number | null): Promise<void>;
chooseFolderFor(id: string, index: number): Promise<void>;   // the system's folder dialog, opened by the main process
forgetAlwaysRun(id: string, argv: string[]): Promise<void>;
chooseFolderToImport(): Promise<Staged | null>;              // the system's folder dialog
importDroppedFolder(file: File): Promise<Staged>;            // the preload turns the dropped file into its path
importGit(url: string, subfolder?: string): Promise<Staged>;
approveImport(token: string, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
discardImport(token: string): Promise<void>;
checkForUpdate(id: string): Promise<Staged>;
removeMicroapp(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
startDraft(description: string): Promise<{ ok: true; draft: string } | { ok: false; reason: string }>;
stageDraft(draft: string): Promise<Staged>;
launcherStatus(): Promise<LauncherStatus>;
installLauncher(): Promise<LauncherStatus>;
removeLauncher(): Promise<LauncherStatus>;
onMicroappsChange(cb: () => void): () => void;
```

Every call is registered with `handleFor("settings", ...)`. The board's globals and the library gain none of them. The bare settings page of Task 28b gains nothing; the pages are Tasks 64, 65, 67 and 76.

- [ ] **Step 1: Write the failing tests,** unit, with stand-in frames: `every new channel is registered for the settings caller only`, `a call from the board's frame or a widget's frame is refused and no service is asked`, `startDraft and installLauncher from the board's frame are refused`; and end to end: `the board's globals and window.lobby hold none of the new calls`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: settings channels for microapps, importing, drafts and the lobby command`.

### Task 64: Adding a microapp, in settings

**Prerequisite:** Task 70's mockup is approved.

**Files:**
- Create: `apps/lobby/src/renderer/settings/add-microapp.ts`, `apps/lobby/test/e2e/import.spec.ts`
- Modify: `apps/lobby/src/renderer/settings/settings.ts`, `settings.css`, `index.html`, `apps/lobby/src/renderer/board/microapps-view.ts` (an "Add a microapp" button that only opens settings)

**Interfaces:**
- Consumes: the import calls on `window.lobbySettings` from Task 63; the approved mockup from Task 70.
- Produces: the "Add a microapp" section: choose a folder, drop a folder, or paste a git address with an optional subfolder; then the review: the heading and each permission's words with its switch, set as `startOn` says, the findings, "Add" and "Cancel".

- [ ] **Step 1: Write the failing end-to-end tests:** `choosing a fixture folder shows its review and nothing is installed before Add`, `Add with the strong switches left off installs it holding only the normal keys`, `dropping a folder onto settings shows the review`, `a refused import shows its reason and has no Add`, `a git address the check refuses shows the reason and starts no git`, `a name and description holding markup show as characters`, `every control is reachable and operable from the keyboard`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build the section to the approved mockup. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: adding a microapp in settings`.

### Task 65: A microapp's own page in settings

**Prerequisite:** Task 70's mockup is approved.

**Most of the page was built with Task 28 on 2026-12-02**, in the running app: the name, version and source; each permission with its words and switch; each folder with "Choose…", its path and its switch; the tasks an hour and the starts in the last hour; the programs it runs without asking, each with "Forget"; and "Remove", asked once. What is left of this task: "Check for update" and "Review again", which lead to Task 64's review, and the end-to-end tests below that the page does not have yet.

**Files:**
- Create: `apps/lobby/src/renderer/settings/microapp-page.ts`, `apps/lobby/test/e2e/microapp-settings.spec.ts`
- Modify: `apps/lobby/src/renderer/settings/settings.ts`, `settings.css`

**Interfaces:**
- Consumes: the microapp calls on `window.lobbySettings` from Task 63; the approved mockup from Task 70.
- Produces: one page per installed microapp: its name, version and where it came from; every permission with its words and its switch; each declared folder with its purpose, "Choose folder", the chosen path and its switch; the hourly cap, "No cap" by default, and the starts in the last hour; the commands the person chose to always run, each with "Forget"; "Check for update", which leads to Task 64's review; "Remove", where `removable`, which asks once in plain words; and, for a microapp changed on disk, "Review again". It replaces the merged settings view's bare list.

- [ ] **Step 1: Write the failing end-to-end tests:** `the microapp's page lists every declared permission with its switch`, `switching agent-act off on the page cancels the running task of agent-probe`, `switching sessions off sends its widget a feed that is not granted at once`, `choosing a folder shows its path, and its switch takes it out of the next task`, `a cap set to 5 is kept after a restart, and No cap removes it`, `Forget takes a command off the always-run list`, `Remove takes it off the board and out of the list`, `a shipped microapp has no Remove`, `a microapp changed on disk shows Review again and nothing else`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build the page to the approved mockup. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a microapp's own page in settings`.

### Task 66: Microapp tasks in the task view

**Prerequisite:** Task 70's mockup is approved.

**Files:**
- Modify: `apps/lobby/src/renderer/tasks/tasks.ts`, `tasks.css`, `apps/lobby/test/e2e/task.spec.ts`

**Interfaces:**
- Consumes: the task view from Task 13; `PermissionAsk.startedBy` and agent tasks from Task 53; the approved mockup from Task 70.
- Produces: every pending ask of every task Lobby started, each saying who started it ("You", or `startedBy` put on as text), answered only here (decision 9).

- [ ] **Step 1: Write the failing end-to-end tests:** `an ask from agent-probe's acting task shows here with the microapp's name, and Allow lets it finish`, `Deny ends it and agent-probe sees the task end, not the ask`, `a microapp's name holding markup shows as characters`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build it to the approved mockup. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: microapp tasks in the task view`.

### Task 67: "Make one with my agent"

**Prerequisite:** Task 70's mockup is approved.

**Files:**
- Modify: `apps/lobby/src/renderer/settings/add-microapp.ts`, `apps/lobby/test/e2e/import.spec.ts`

**Interfaces:**
- Consumes: `startDraft` and `stageDraft` from Task 63; the "Add a microapp" section from Task 64; the approved mockup from Task 70.
- Produces: in "Add a microapp", a field "Describe the microapp" and "Make it", which calls `startDraft` and opens the task view; when the task ends, "Review" calls `stageDraft` and shows Task 64's review. Beside it, one plain line saying the person's own agent can also ask Lobby for a draft folder.

- [ ] **Step 1: Write the failing end-to-end tests,** with the fake `claude` program: `Make it opens the task view on a session in a new draft folder`, `when the task ends Review shows the draft's review`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build it to the approved mockup. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: make a microapp with my agent`.

### Task 68: The proof, from `create` to an agent's tool call

Design section 8 item 3: the platform is proven with the template `create` produces, which declares one tool and runs one agent task. No page of its own: it drives the pages of Task 64. It also waits for Task 29, which wires the connector's switch into the app; if the product owner would rather prove the platform first, this test can start the connector through `createAgentConnector` directly and leave the switch to Task 29's own tests.

**Files:**
- Create: `apps/lobby/test/e2e/proof.spec.ts`

**Interfaces:**
- Consumes: the connector started by its switch from Task 29; the connector's microapp tools from Task 49; `create` from Task 57; the template from Task 59; the import pages from Task 64.

- [ ] **Step 1: Write the end-to-end test** `a microapp made by create, added in settings, puts its widget on the board, answers add_note from an outside agent, and summarises its notes with an agent task`: run `create` into a temp folder; with the board showing, choose it in settings, turn `outside-tools` on in the review and Add, and see its widget appear without a restart; call `<id>__add_note` through the MCP library's client on the connector and see the note in the widget; press Summarise with the fake `claude` program and see its text; restart and see the note kept.
- [ ] **Step 2:** Run it. Expected: PASS on the first run if the tasks before it hold; a failure is fixed in the task it points at, not here.
- [ ] **Step 3:** Commit with message `test: the microapp platform, end to end`.

### Task 69: Security review and the stage check

**From the security reviews of Tasks 50 and 43 (2026-12-02).** Probe whether `WebTransport` requests from a microapp's page reach the request guard; `RTCPeerConnection` and DNS prefetch do not, and predate Task 50. Record each in the threat model with what was seen.

**Files:**
- Create: `docs/experiments/stage-3-check.md`
- Modify: `docs/security/threat-model.md`, `README.md`

**Interfaces:**
- Consumes: the records from Task 33; the manifest from Task 34; the check from Task 35; state from Task 36 and Task 45; the gate from Task 37; the words from Task 38; grants from Task 39; installs from Task 40, Task 41 and Task 42; tools from Task 43, Task 46, Task 47, Task 48 and Task 49; the library's types from Task 44; domains from Task 50; media from Task 51 and Task 52; agent tasks from Task 53; direct commands from Task 54; tools in Lobby's tasks from Task 55; settings from Task 56 and Task 63; the tool from Task 57 and Task 58; the template from Task 59; the guide from Task 60 and Task 61; drafts from Task 62 and Task 74; the pages from Task 64, Task 65, Task 66, Task 67 and Task 76; the proof from Task 68; the mockup from Task 70; folders from Task 71, Task 72 and Task 73; the launcher from Task 75.

- [ ] **Step 1:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: all pass. Run the privacy check of the Global Constraints. Expected: no output.
- [ ] **Step 2: Measure the core** as Task 16 of the stage 1-2 plan does, with an empty board, no microapp open and settings closed, against ADR 0020's limits, with four microapps imported. A miss is reported to the product owner with its cause.
- [ ] **Step 3: Security review, by a reviewer who did not write the code.** Give the reviewer `docs/security/threat-model.md` and the diff of this stage's branch against `stage-1-2`, not a summary. The reviewer checks that every row this stage made Planned names a test that exists and asserts what the row claims; looks for a way around each of rules 3, 7, 8, 9, 10, 11 and 12; and tries, at least: a microapp reaching another's state, tools, folders or site; a tool registered or described other than its manifest says; a git address or a dropped folder that runs something at import; a link that leads out of a microapp's folder; a domain that widens the policy; a permission that comes back on by itself after an update, a restart or a re-import; a remembered command that runs with anything changed; an acting task carrying data, or a task reaching tools it was not granted; author text reaching an agent outside the untrusted block, through a tool, the bridge or `list_microapps`; and the launcher writing anywhere but the folder it names. A Planned row whose test is missing or weaker than the row, or a way around a rule, stops the stage: fix it and review again. Every other finding goes into `stage-3-check.md` as fixed, or as accepted by the product owner. Rows that passed become Tested.
- [ ] **Step 4: Stop and ask the product owner** to run the template once with the real `claude` program: `create` it, add it in settings, add a note and press Summarise. Write what was seen into `stage-3-check.md`. No harness file is touched.
- [ ] **Step 5:** Update the README's stage line. Commit with message `docs: stage 3 check`.

### Task 70: The mockup of the stage 3 pages

The pages of this stage are drawn by the colleague who owns Lobby's layout, in the way Task 11 drew the board. No page task of this plan starts before the product owner approves it.

**Files:**
- Create: `docs/mockups/stage-3.html`

**Interfaces:**
- Consumes: `design/tokens.css` and `design/components.css`; the words of decision 4.
- Produces: one static page that loads only the design system's files and shows: the "Add a microapp" section with its three ways and the review, for a microapp that asks for nothing and one that asks for every kind of permission; a microapp's own page in settings with each part Task 65 lists; the task view with an ask started by a microapp; "Make one with my agent"; and the "Install the lobby command" row in each of its states. New rules use only `--lobby-*` variables.

- [ ] **Step 1:** The colleague draws `docs/mockups/stage-3.html`.
- [ ] **Step 2: Stop and ask the product owner to approve the look.** Build nothing in Tasks 64 to 67 and 76 before the approval.
- [ ] **Step 3:** Commit with message `docs: mockup of the stage 3 pages`.

### Task 71: Experiment 9: how each harness takes an extra folder

Decision 15 says to find out, not assume. Throwaway, like the other experiments.

**Files:**
- Create: `experiments/09-extra-folders/` (a small kit), `docs/experiments/09-extra-folders.md`
- Modify: `docs/experiments/RESULTS.md`

**Interfaces:**
- Produces: `docs/experiments/09-extra-folders.md`, whose first lines Task 73 is built from:

```
Result: PASS | FAIL
Claude Code: <the option or field, as seen working>
Cursor: <the option or field, as seen working> | none found
Read-only holds for an extra folder: Claude Code yes | no; Cursor yes | no
```

- [ ] **Step 1: Find the facts before running anything.** From Claude Code's current documentation and `claude --help`, and from Cursor's documentation of its command-line agent's protocol mode and the Agent Client Protocol's `session/new`, write down every way each takes a folder beyond its working folder. Nothing is assumed from memory; the merged Claude Code connector's test `no --add-dir is ever passed` is a fact about today's code, not about the harness.
- [ ] **Step 2: Prototype each** with the kit, in temp folders: start a task whose working folder is one temp folder and whose extra folder is another, holding a file with known text, and record whether the task can read it, whether an edit there is asked for, and whether a read-only session can change it. For Claude Code, also record what Lobby's isolation flags (`--restricted --tools ...`) do to it.
- [ ] **Step 3:** Write the result. (Run on 2026-12-01: Claude Code takes a folder with `--add-dir`; Cursor has none and is confined to no folder. The product owner then made a microapp's tasks Claude Code only, decision 11, so Task 73 goes ahead for Claude Code.)
- [ ] **Step 4:** Commit with message `experiment: how each harness takes an extra folder`.

### Task 72: Folder grants

No Electron. Decision 15.

**Files:**
- Create: `apps/lobby/src/main/microapps/folders.ts`, `folders.test.ts`
- Modify: `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `FolderAsk` and `permissionsOf` from Task 34; `Grants` from Task 39.
- Produces:

```ts
export interface GrantedFolder { index: number; path: string; write: boolean }
export interface FolderGrants {
  choose(id: string, index: number, path: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  chosen(id: string): { index: number; path: string }[];
  forTask(id: string): GrantedFolder[];          // chosen, and its folder:<n> key on
  forget(id: string): Promise<void>;
}
export function loadFolderGrants(dir: string, deps: { registry: MicroappRegistry; grants: Grants }): Promise<FolderGrants>;
```

`folder-grants.json` keeps the chosen path per microapp and declared folder, mode 0600. `choose` takes a path only from the main process's own folder dialog (Task 63 opens it), resolves it to its real path, refuses one that is not a folder, and turns the folder's key on. `write` comes from the manifest's `FolderAsk`. `forTask` gives only folders whose key is on, read at each task's start, so one switched off is left out of the next task. Removing the microapp forgets its folders through the importer's `onRemove`. An unreadable file means no folder is granted, as `grants.ts` does.

- [ ] **Step 1: Write the failing tests:** `a chosen folder is given to the next task with the manifest's write`, `a folder switched off is not given to the next task`, `a path that is a file, or does not exist, is refused`, `a chosen path is stored as its real path`, `an index the manifest does not declare is refused`, `an unreadable file grants no folder`, `forget removes the microapp's folders`, `the file has mode 0600`.
- [ ] **Step 2:** Run `pnpm --filter lobby test folders`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: folders the person grants to a microapp`.

### Task 73: Granted folders in a microapp's agent task

**Files:**
- Modify: `apps/lobby/src/main/connectors/types.ts`, `apps/lobby/src/main/connectors/claude-code.ts`, `claude-code.test.ts`, `apps/lobby/src/main/permissions/mcp-endpoint.ts`, its test, `apps/lobby/src/main/microapps/agent.ts`, `agent.test.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md` (rows 21 and 22)

**Interfaces:**
- Consumes: agent tasks from Task 53; the result of experiment 9 from Task 71 (merged: Claude Code takes a folder with `--add-dir`); `FolderGrants` from Task 72.
- Produces: `SessionRequest` gains `extraFolders?: { path: string; write: boolean }[]`. Only the Claude Code connector passes them, one `--add-dir <path>` for each, beside `--restricted`, as experiment 9 recorded (decision 11: a microapp's task runs on Claude Code only; the protocol connector is not changed). `createMicroappTasks` gains `folders: FolderGrants` and opens each session with `forTask(id)`. The permission summary of Task 12 counts a path inside a granted folder as inside, and still resolves symlinks first. Experiment 9 showed that an acting session's shell can write in any `--add-dir` folder, so a folder the manifest declares only to read is given only to read-only sessions, and the threat model says so. The merged Claude Code test `no --add-dir is ever passed` becomes `no --add-dir is passed unless the session has extra folders`.

- [ ] **Step 1: Write the failing tests:** `only granted folders that are switched on are added`, `a session with no extra folders starts exactly as before`, `an edit inside a granted folder is summarised as inside, and a symlink out of it as outside`, `a folder switched off is not given to the next task`, `a folder declared only to read is not given to an acting session`, and, on the fake `claude` program, `each folder arrives as one --add-dir with --restricted still passed`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: granted folders in a microapp's agent task`.

### Task 74: The draft tool on the Lobby connector

**From the review of Task 62 (2026-12-02).** Where this task starts or stages drafts:
- the drafting turn runs inside Lobby's own data folder (`drafts/<n>`), so whatever shows the person a draft's asks should show that working folder;
- when the service is created, an existing `drafts/` folder is set to mode 0700;
- `newFolder`'s errors reach the person as Lobby's own words, not Node's;
- a draft number is never reused after a discard while Lobby runs;
- the session is checked closed after a normal end, as a test.

The second way of decision 17: the person's own agent asks Lobby for a draft folder.

**Files:**
- Create: `apps/lobby/src/main/connector/draft-tool.ts`, `draft-tool.test.ts`
- Modify: `apps/lobby/src/main/connector/tools.ts`, `tools.test.ts`, `apps/lobby/src/main/connector/server.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `connectorTools` and `callConnectorTool` from Task 31; the connector's widened server from Task 49; `Drafts.newFolder` from Task 62.
- Produces: one more connector tool, `start_microapp_draft`, with no input. Its result is Lobby's own words: the path of a new draft folder and the guide's text, and one sentence saying that when the folder is ready the person adds it in Lobby's settings, where it is reviewed like a dropped folder. It installs nothing. Task 31's `connectorTools names the eight commands and nothing else` becomes `connectorTools names the eight commands and start_microapp_draft, and nothing else`; `no tool's name or description mentions a harness, a setting or a permission` stands.

- [ ] **Step 1: Write the failing tests:** `start_microapp_draft makes a draft folder and returns its path and the guide`, `a draft made this way shows in settings as a draft ready to review`, `calling it installs nothing and changes no grant`, `the guide in its result is Lobby's own text, not marked untrusted`.
- [ ] **Step 2:** Run `pnpm --filter lobby test draft-tool tools`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a draft folder for the person's own agent`.

### Task 75: The `lobby` command on the person's path

No Electron and no page. Decision 18.

**Files:**
- Create: `apps/lobby/src/main/launcher.ts`, `launcher.test.ts`
- Modify: `docs/security/threat-model.md` (a new row)

**Interfaces:**
- Consumes: the built tool and `pnpm --filter lobby cli` from Task 57.
- Produces:

```ts
export interface LauncherStatus { installed: boolean; path: string; onPath: boolean; note?: string }
export interface Launcher { status(): Promise<LauncherStatus>; install(): Promise<LauncherStatus>; remove(): Promise<LauncherStatus> }
export function launcher(deps: { home: string; pathVar: string; target: string }): Launcher;   // target: the built tool to run
```

`install` writes one small script named `lobby` into `<home>/.local/bin`, making that folder if missing, with mode 0755, that runs `target` with Node and passes its arguments through. It never asks for `sudo` and never writes anywhere else. If a file named `lobby` that Lobby did not write is already there, it refuses and says so. If the folder is not on `pathVar`, `note` says, in plain words, which line to add to the person's shell profile; Lobby does not edit the profile. `remove` deletes only a launcher Lobby wrote, recognised by a fixed marker line.

- [ ] **Step 1: Write the failing tests,** with a temp home folder: `install writes the launcher with mode 0755 and it runs check`, `install makes .local/bin when it is missing`, `a folder not on the path gives the note and installs anyway`, `an existing lobby that Lobby did not write is left as it is and install is refused`, `remove deletes only Lobby's launcher`, `nothing is written outside .local/bin`.
- [ ] **Step 2:** Run `pnpm --filter lobby test launcher`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the lobby command on the person's path`.

### Task 76: "Install the lobby command", in settings

**Prerequisite:** Task 70's mockup is approved.

**Files:**
- Modify: `apps/lobby/src/renderer/settings/settings.ts`, `settings.css`, `apps/lobby/test/e2e/settings-view.spec.ts`

**Interfaces:**
- Consumes: `launcherStatus`, `installLauncher` and `removeLauncher` from Task 63; the approved mockup from Task 70.
- Produces: a settings row "The lobby command": not installed, with "Install the lobby command"; installed, with its path and "Remove"; installed but not on the path, with the note.

- [ ] **Step 1: Write the failing end-to-end tests,** with a temp home folder: `Install puts the launcher in place and the row says installed`, `Remove takes it away`, `a folder not on the path shows the note`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build the row to the approved mockup. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: install the lobby command from settings`.

---

### Task 77: Timing tests that hold under load

Added on 2026-12-02. While up to four factory jobs ran at once, three timing tests failed on a loaded machine and passed when run again, costing gate reruns. No product code changes: each test keeps what it proves and stops depending on how quickly the machine schedules a process. No Electron change.

**Files:**
- Modify: `apps/lobby/src/main/microapps/git.test.ts`, `apps/lobby/src/main/host/run-command.test.ts`, `apps/lobby/test/e2e/background.spec.ts`, and the stand-in programs those tests start, if a test needs them to signal readiness

**Interfaces:**
- Consumes: the tests as merged. Produces: nothing new.

The three tests:
- `git.test.ts`, `a clone that takes longer than its timeout is stopped and leaves no temp folder`: the stand-in can be stopped at 500 ms before it writes its pid file. The test waits for the stand-in to say it has started (its pid file written) before the timeout is allowed to fire, or gives the clone a timeout long enough that a loaded machine still starts it, and still proves the clone is stopped and the temp folder is gone.
- `run-command.test.ts`, `the time limit ends the command and a child it started in the background`: it hits Vitest's 5 s limit under load. Its own time limit and Vitest's are set so the test proves the same thing with room to spare.
- `background.spec.ts`, `a closed microapp whose page never registers the tool is refused after the wait and its process is gone`: it measured 9,965 ms against a 10,000 ms floor, because the timer and the test's clock are not the same clock. The floor allows 100 ms of clock difference, and the test still proves the page was given its wait and no more.

- [ ] **Step 1:** Change each test as above. Each still fails when the behaviour it pins is removed: show that once for each, by turning the behaviour off by hand, and record it in the PR.
- [ ] **Step 2:** Run the three tests 20 times each while the machine is loaded (for example while `pnpm --filter lobby e2e` runs in another worktree). Expected: no failure.
- [ ] **Step 3:** Run `factory/checks.sh`. Expected: PASS.
- [ ] **Step 4:** Commit with message `test: timing tests that hold under load`.

## What this plan does not cover

Shared sessions, `host.js`, the relay and invitations, and the guide's chapter on them (stage 4); running a microapp's local program; adding the connector's entry to a harness or installing the guide's skill into one; a "remove Lobby and everything it added" path (threat model open item 7); packaging, signing and updating the app, which is when `templates/`, `microapps/` and `design/` are copied into the bundle and the launcher runs the packaged tool.
