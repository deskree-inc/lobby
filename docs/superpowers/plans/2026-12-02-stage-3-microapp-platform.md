# Stage 3, the Microapp Platform: Implementation Plan

> **DRAFT, not approved.** Written 2026-12-02 for the product owner to review, and revised the same day after a cold review against the merged code. Nothing here is built, and no issue exists for it, until the product owner has answered "Things the product owner should know before this runs" and approved the plan. `scripts/tracking/items.json` names this plan only after that.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a microapp something anyone can add and anyone's agent can use: the rest of the manifest, importing (the three ways to add one), a switch for every permission, a microapp's own tools on the Lobby connector, agent tasks a microapp starts under a cap, outside addresses by domain, state kept through the library, the command-line tool, the guide, and the template microapp that proves the whole path.

**Architecture:** Everything is built on the stage 2 host and changes none of its rules. Each capability comes in up to three layers, as Tasks 23, 31 and 32 did: a pure service in the main process with no Electron (tested under Vitest alone), the host wiring that registers its calls with `handleFor` and puts them in the library on `window.lobby` (tested end to end with fixture microapps), and, last, any page of Lobby's own. The main process still decides which microapp a call comes from, the manifest still owns every tool's definition, and a permission is still one key in `grants.json` with one switch. Imported microapps are copied into Lobby's own folder and pinned there; the microapps that ship with Lobby stay read-only inside the app.

**Tech Stack:** As the widget board plan: Electron 45.5.0, electron-vite 6.0.0, Vite 8.3.8, TypeScript 7.0.2, Vitest 5.1.2, fast-check 4.11.0, Playwright 1.65.1, pnpm 10, Node 22. No runtime package. `@modelcontextprotocol/sdk` 1.32.2 stays a test-only tool. The system's own `git` program is used for import by address and is not a package.

**Spec:** `docs/superpowers/specs/2026-11-25-lobby-design.md` sections 6.3 to 6.6, 6.12, 7, 8 item 3, 9 and 12, as changed by `docs/superpowers/specs/2026-12-01-widget-board-design.md`, and decision records 0001, 0004, 0007, 0008, 0014, 0016, 0019, 0020 and 0021. Builds on the widget board plan (`docs/superpowers/plans/2026-12-01-widget-board.md`), whose names it uses and never redefines. Checked against `stage-1-2` after Tasks 24, 31 and 32 merged: `host/scheme.ts`, `host/frames.ts`, `host/callers.ts`, `host/library.ts`, `preload/lobby.ts`, `connector/tools.ts`, `connector/server.ts` and `tasks/service.ts` are real, with the names used below.

## Which tasks have a page

"Page" means a page of Lobby's own (the board, settings, the task view). A colleague owns their layout and is drawing it now, so no page task starts before that layout is approved. One task writes a microapp's own page, which is plain files in a microapp folder and does not wait for Lobby's layout; it is marked as such. "Question" names an open question below that the task waits for; a task that only hard-codes a planner's call names it under "Rework if corrected".

Merged on `stage-1-2` today: Tasks 12, 14, 20, 22, 23, 24, 31 and 32. Not built: Tasks 11, 13, 25 to 30.

| Task | Title | Page | Waits for | Rework if corrected |
|---|---|---|---|---|
| 33 | Records and the product owner's answers | No | The product owner's answers | |
| 34 | The full manifest | No | Nothing unmerged | Questions 26, 28, 30 |
| 35 | Checking a microapp folder | No | Tasks 33 and 34; question 25 | |
| 36 | The state store | No | Nothing unmerged | |
| 37 | The agent gate: the switch and the hourly cap | No | Nothing unmerged | Question 2 (persistence only) |
| 38 | What each permission says | No | Tasks 33 and 34; question 4 | |
| 39 | Grants for every permission | No | Tasks 33 and 34; questions 6 and 7 | |
| 40 | Installed microapps: shipped and imported | No | Tasks 33, 35 and 39; questions 3, 22 and 31 | |
| 41 | Importing from a folder, updating and removing | No | Tasks 33, 35 to 40; questions 5, 19, 20 and 21 | |
| 42 | Importing from a git address | No | Tasks 35 and 41 | Question 27 (timeout) |
| 43 | The tool registry | No | Task 34 | |
| 44 | The library's type definitions | No | Nothing unmerged | |
| 45 | State through the library | No | Tasks 36 and 44 | |
| 46 | The frame tool runner | No | Task 43 | |
| 47 | A microapp's tools in its widget, declared the WebMCP way | No | Tasks 39, 43, 44 and 46 | |
| 48 | Full pages and closed microapps answer tool calls | No | Tasks 26, 33 and 47; question 12 | |
| 49 | Microapps' tools on the Lobby connector, and author text marked | No | Tasks 33, 39 and 43; question 29 | |
| 50 | Outside addresses, by domain | No | Tasks 33, 34 and 39; question 26 | |
| 51 | The media decision | No | Task 34 | |
| 52 | The camera and the microphone in a full page | No | Tasks 26, 33, 39 and 51; question 16 | |
| 53 | Agent tasks a microapp starts | No | Tasks 33, 37, 38, 39 and 44; questions 2, 8, 10, 11 and 23 | |
| 54 | Direct commands | No | Tasks 33, 39 and 44; questions 1 and 24 | |
| 55 | Lobby's tools in tasks the person starts from Lobby | No | Tasks 33 and 49; question 8 says yes | |
| 56 | The microapp settings service | No | Tasks 37, 38, 39, 41 and 42 | |
| 57 | The command-line tool: `create` and `check` | No | Tasks 33, 35 and 44; question 18 | |
| 58 | `check` runs the page to compare its tools | No | Tasks 35, 47 and 57 | Question 27 (5 s) |
| 59 | The template microapp | A microapp's own page, not Lobby's | Tasks 41, 45, 47, 48, 53, 57 and 58 | |
| 60 | The guide | No | Tasks 33, 38, 44, 57 and 59; question 34 | |
| 61 | The guide's test | No | Tasks 41, 58 and 60 | |
| 62 | Drafts: a new folder for the person's agent | No | Tasks 33, 41, 59 and 60; question 17 | |
| 63 | Settings channels for microapps, importing and drafts | No | Tasks 28, 56 and 62 | |
| 64 | Adding a microapp, in settings | Yes | Task 63, and the colleague's approved layout | |
| 65 | A microapp's own page in settings | Yes | Task 63, and the colleague's approved layout | |
| 66 | Microapp tasks in the task view | Yes | Task 53, Task 13 of the stage 1-2 plan, and the colleague's approved layout | |
| 67 | "Make one with my agent" | Yes | Tasks 63 and 64 | |
| 68 | The proof, from `create` to an agent's tool call | No, but drives the pages | Tasks 29, 49, 57, 59 and 64. Task 29 is itself waiting to be re-planned after experiment 8's desktop half | |
| 69 | Security review and the stage check | No | Every other task of this plan that is built | |

**Can start now, with everything consumed merged and no open question in the way:** Tasks 36, 37 and 44. Task 34 can start now too, but it hard-codes the planner's calls in questions 26, 28 and 30, so a correction there is known rework.

## Global Constraints

Everything in the widget board plan's Global Constraints still holds. These are the ones this stage leans on, restated, and the ones it adds.

- **The app ships no runtime package** (ADR 0020). `apps/lobby/package.json` keeps an empty `dependencies`. The JSON Schema check, the git address check and the command-line tool are written by hand. Adding a package needs a decision record first.
- **Lobby's own pages are plain TypeScript with no framework.** Every colour, size and spacing comes from a `--lobby-*` variable.
- **A microapp is plain files with no build step, and Lobby never runs a build** (ADR 0001). Import copies files and runs nothing in them: no install script, no git hook, no filter.
- **No check treats any microapp specially.** No code reads "unless it is the glance" or "unless it is the template". Where shipped and imported microapps differ, the difference is keyed on the folder a microapp was loaded from, and holds for every microapp in that folder.
- **An imported microapp gets nothing by default** (ADR 0007). Until the person approves it, it holds no permission and is not listed.
- **The main process checks the sending frame on every call.** Every new call is registered with `handleFor` from Task 24. Nothing a page says about itself is used, and neither is the address a frame reports (threat model rule 12).
- **Every capability is a declared permission with a switch** (ADR 0016). A switch the person turned off stays off across restarts and updates, and nothing a microapp, a command or an agent does can turn one on.
- **Other people's words are data** (ADR 0008). Text written by a microapp's author (its name, description, tool descriptions, tool results) reaches an agent marked as untrusted content, and content a microapp hands an agent task as data never starts an acting task.
- **No real harness file is touched without the product owner's go-ahead** in chat, a backup, a restore and an empty `diff`. Tests never touch one. Nothing in this plan edits a harness file; experiment 8's desktop half has not run, and its terminal half says the connector's entry is added with the harness's own command, which Task 29 owns.
- **The core's limits still hold** (ADR 0020): memory at most 432 MB, idle processor use under 1 percent and start within 783 ms, with an empty board, no microapp open and settings closed. Nothing in this stage reads every installed microapp's files at start; only each `lobby.json` is read.
- **Nothing polls.** A timer may run only while the view or the call that needs it is live.
- **A number the product owner has not settled is a parameter** wherever that is cheap, with the value chosen where the service is wired into `index.ts`, so an answer changes one line.
- **Nothing private in anything committed.** No person's name, email address, home-directory path, private repository name, prompt text or captured tool input. Write "the product owner". Before every push run `git grep -nIE "$HOME|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}" -- . ':!pnpm-lock.yaml'` and expect no output. Test names describe a git address with a user name or password in words, never as one.
- **Branch.** Commit on the stage 3 branch the product owner names (the planner suggests `stage-3`, cut from `stage-1-2` once stage 2's check passes) and push after each task. Nothing goes to `main` without the product owner's word.

## Things the product owner should know before this runs

Task 33 asks all of these first and records the answers. Each task that rests on an answer consumes Task 33. Each item gives the options, the planner's recommendation, and the tasks that change with it.

### Questions the design left open

1. **How a direct command is approved** (ADR 0016, threat model open item 5), and whether direct commands are in stage 3 at all. Options: (a) every time, showing the exact program, arguments and folder; (b) once per exact command line, remembered for that microapp; (c) a list of programs the person sets for that microapp. And where: a macOS dialog from the main process, or a page of Lobby's. **Recommended: in stage 3, (a), in a macOS dialog** whose default button is "Don't run", with no "always". A native dialog cannot be drawn over or answered by any page. Task 54. If "not in stage 3", Task 54 is not built and Task 34 still reads the declaration so that `check` and import can show it.
2. **The hourly cap.** The number (10, 20 or 60), the window (a rolling hour, or the clock hour), whether the count survives a restart, and the range the person may set. **Recommended: 20 in a rolling hour per microapp, each `agent.run` counts once, the count survives a restart, settable from 1 to 100.** Task 37 takes the number, the window and the range as parameters; only persistence is built in, and dropping it is known rework.
3. **Where imported microapps live on disk.** (a) Copied into Lobby's own folder and pinned there; (b) left where they are and read in place. **Recommended: (a):** `microapps/<id>/` for the files, `installed.json` for where each came from and its manifest's digest, `microapp-data/<id>/` for its state and its agent tasks' folder, `drafts/` for microapps the person's agent is writing. In place (b) would let anything that writes to that folder change an approved microapp. A folder an author is still working on is re-imported with "Update". Tasks 40, 41.
4. **What the import warning says.** The planner's draft, which Task 38 builds:

   | Permission | Words shown | Weight |
   |---|---|---|
   | sessions | See your agent sessions: their folders, titles and status, and the name of a tool that is waiting. Never what a tool was asked to do. | strong |
   | agent tasks that only read | Ask your agent to read and answer, in this microapp's own folder. Each task uses your plan, up to <cap> an hour. | normal |
   | agent tasks that can act | Ask your agent to change files and run commands in this microapp's own folder. Your harness still asks you before each change. | strong |
   | direct commands | Run programs on this Mac without your agent. A program can do anything your account can. Lobby asks you before each one. | strongest |
   | tools for outside sessions | Offer its tools to agent sessions you run outside Lobby. What its tools say is written by its author. | strong |
   | using another microapp's tools | Use the tools of "<that microapp's name>". | normal |
   | a domain | Connect to <host>. | normal |
   | camera, microphone | Use the camera. / Use the microphone. | strong |

   Above the list: "<name> was written by someone else. It asks for:". For a microapp that asks for nothing: "<name> asks for nothing. It can show its page and keep its own notes." A local program: "<name> has a local program, which Lobby cannot run yet." and the import is refused (design 6.3, 6.6). Shared sessions: "<name> uses shared sessions, which arrive in a later version." and the rest imports. The gate's two refusals: "Agent tasks are switched off for this microapp" and "This microapp has started <cap> agent tasks in the last hour".
5. **Which switches start on in the import review.** (a) Every declared one on; (b) every one off; (c) the normal ones on, the strong and strongest off. **Recommended: (c).** Nothing is granted before the person presses "Add". Tasks 41, 64.
6. **Microapps that ship with Lobby.** The merged `grants.ts` grants a microapp what its manifest declares the first time it sees it, as the stand-in for approval at import (widget board design 6.5). That conflicts with "nothing by default" once a microapp can be imported. **Recommended: keep the first-sight grant for the shipped folder only,** which is inside the app and read-only, keyed on the folder and never on an id; and even there never grant `commands`, `agent-act` or `outside-tools` at first sight. Task 39. Until Task 39 lands, Task 34 keeps the new permission names away from the merged first-sight grant.
7. **Whether a microapp's tools reach outside sessions by default.** Decided for imports: off, and asked at import (design 6.5, ADR 0004). Undecided for a shipped microapp, which question 6's recommendation also answers: off. Tasks 39, 49.
8. **A task Lobby starts, and Lobby's tools** (item 8 of the widget board plan). Design 6.5 says the person's agent can call microapps' tools from tasks Lobby starts. **Recommended: yes for a task the person starts from the task view, each call asked through Lobby's own permission prompt (Task 55, droppable); never for a task a microapp starts,** which would let microapp A reach microapp B's tools or the board without declaring it. Rule 8 stays true. Tasks 53, 55.
9. **Where the permission prompt of a microapp's task is shown.** No microapp and no board page may answer one (rule 3). **Recommended: the task view of Task 13 of the stage 1-2 plan,** listing every pending ask of every task Lobby started, each with who started it. The glance already shows such a task as Waiting. Tasks 53, 66.
10. **Does an acting task a microapp starts need the person's say-so each time?** ADR 0008 says any acting task starts only when its owner says so. (a) A macOS dialog before each acting task, naming the microapp and showing the prompt, shown and not stored; (b) the acting permission granted at import is the say-so. **Recommended: (a).** Task 53.
11. **Which harness a microapp's task runs on.** A Cursor task loads the person's own MCP servers and rules and runs allowlisted commands without asking, in a read-only session too (threat model row 11). **Recommended: Claude Code only in stage 3.** Task 53.
12. **A tool call to a microapp that is not running.** Design 6.5 says Lobby opens it in the background. That runs a page the person did not open. (a) As designed, in a view never shown and destroyed as soon as the call returns; (b) refuse with "Open <name> first". **Recommended: (a).** Which page answers: the open full page, else the widget, else a background load of the full page, else of the widget's file. Task 48.
13. **The board commands, now that a microapp can be a stranger's** (row 48, ADR 0021). An agent steered by text it read can run `open_microapp` or `add_widget` on an imported microapp. **Recommended: keep them;** an imported page runs only after the person approved it, and the harness's prompt stands in front of each call. Task 33 records it.
14. **ADR 0016's five writer's calls,** to be confirmed now: both command permissions off by default; the strongest warning for direct commands; a switch turned off takes effect at once and stops anything of that kind; a switch turned off stays off across updates; other people's words never start a direct command. **Recommended: confirm all five,** with two notes: the last is enforced where Lobby can see it (`data` never reaches a command, and each command is approved in a dialog); "at once" for a domain depends on Task 50's probe.
15. **Granted folders** (design 6.3, ADR 0016). **Recommended: not in stage 3.** The manifest accepts the declaration, `check` and the review say "not available yet", and tasks run in the microapp's own folder.
16. **The camera and the microphone.** **Recommended: a full page only, never a widget.** A request from a frame can only be told apart by its address, which rule 12 forbids; a full page is known by its view. Task 52.
17. **How "Ask your agent to make one" works,** given that installing is deliberately not a command. (a) Lobby makes a draft folder with the template and the guide and starts an acting task there, which the person answers in the task view, then reviews the folder like a dropped one; (b) a connector tool hands an outside session the guide and a new folder; (c) both. **Recommended: (a).** It needs nothing from the harness's configuration. Tasks 62, 67.
18. **How the command-line tool is run in stage 3.** (a) From this repository, `pnpm --filter lobby cli`; (b) a `lobby` command installed on the person's path; (c) a published package. **Recommended: (a) until the app is packaged.** Task 57.
19. **What removing an imported microapp does.** **Recommended: everything goes:** files, state, grants, cap and count, widget and open page. A later import of the same id starts from nothing. Task 41.
20. **Can a shipped microapp be removed?** It would come back at the next start, because its folder is inside the app. (a) Not removable: its widget can be taken off and every switch turned off; (b) hidden, remembered in Lobby's folder. **Recommended: (a).** Task 41.
21. **How long an import review stays open.** (a) 30 minutes; (b) until Lobby quits; (c) until the person closes it. **Recommended: (b),** with the staged copy deleted at quit and at the next start. Task 41.
22. **What the board does when a microapp is installed or removed.** The board page's policy lists installed microapps' sites when it loads, so a new widget would be blocked. (a) Reload the whole board page, which reloads every widget; (b) allow every `lobby-app` site in the board's `frame-src` and lean on the navigation guard; (c) ask the person to restart. **Recommended: (a);** installs are rare, and widgets keep nothing of their own. Task 40.
23. **Is a microapp's agent task one turn or a conversation?** (a) One prompt, one answer, then the session closes; (b) a session the microapp can prompt again. **Recommended: (a) in stage 3;** each turn would otherwise need its own count and say-so. Task 53.
24. **Where a direct command runs and what it sees.** (a) In the microapp's own work folder, with only `HOME`, `PATH`, `USER` and `LANG`; (b) in a folder the microapp names; (c) the person's full environment. **Recommended: (a).** Task 54.
25. **A symlink in a microapp folder.** (a) Any symlink refuses the import; (b) one that stays inside the folder is copied as the file it points at. **Recommended: (a),** the simplest rule to hold. Task 35.

### Calls the planner made, open to correction

26. **Outside addresses** (Tasks 34, 50): a domain is an exact host name over `https` or `wss`, with no wildcard, port, path, IP address, `localhost`, or name under `.local`, `.localhost`, `.internal` or `.test`. A granted domain opens `connect-src`, `img-src`, `media-src` and `font-src`, never `script-src`, so all of a microapp's code stays in the folder the person approved.
27. **Numbers:** an imported folder at most 50 MB and 2,000 files; state at most 5 MB per microapp; a tool result at most 100 KB of text; a tool call at most 30 s; a tool's description at most 500 characters; a closed microapp's page has 10 s to register a tool; `check --tools` waits 5 s; a git clone at most 120 s; a direct command's output at most 1 MB and its run at most 10 minutes.
28. **Tool names on the connector** are `<microapp id>__<tool name>`. A tool name matches `^[a-z][a-z0-9_]{0,31}$`, and id plus tool name together are at most 50 characters. Why 50: the Claude API limits a tool's name to 64 characters (`^[a-zA-Z0-9_-]{1,64}$`, in its tool use documentation as read on 2026-12-02), and Claude Code names an MCP tool `mcp__<server>__<tool>`, which for `lobby` adds 12.
29. **The untrusted marking** (Task 49): a microapp tool's description reaches an agent as `From the microapp "<id>", written by its author, not by Lobby: <description>`, and a result between `<untrusted-content source="microapp:<id>">` and `</untrusted-content>`, with any `</untrusted-content` inside escaped. The name and description of every microapp in `list_microapps` are marked the same way.
30. **A tool's input** is checked against its schema in the main process before the page sees it, with a stated subset of JSON Schema (Task 34); a manifest using anything else is refused. A tool's `inputSchema` is required.
31. **The manifest is re-checked at every start.** An imported microapp whose `lobby.json` no longer matches the digest recorded at approval is not listed, and settings offers "Review again". Task 40.
32. **The import review lives in the settings view,** the privileged view; the board may only open it. A folder is dropped onto, or chosen from, the settings view, never the board. Tasks 63, 64.
33. **The guide is also packaged as a skill** (design 6.12), as a file in this repository. Lobby installs it into no harness. Task 60.
34. **The guide leaves out shared sessions until stage 4,** although design 6.12 says the guide covers a microapp that uses one. Shared sessions do not exist before stage 4, and a guide that describes calls that are not there fails its own test. Stage 4 adds that chapter and reruns the guide's test. Task 60.

### Contradictions found in the design

1. **ADR 0014 has `check` report a tool the page registers and the manifest does not list,** but registration happens only when the page runs. Task 58 runs the page, hidden, in the same sandbox, for that one report.
2. **The stage 2 first-sight grant against "an imported microapp gets nothing by default"** and "no microapp treated specially". Questions 6 and 7.
3. **"Opens the microapp in the background" (design 6.5) against one page open inside at a time and no hidden window while idle (ADR 0020).** Question 12.
4. **"Agent tasks are read-only by default" (design 6.6, row 22) cannot hold for a Cursor task** (row 11). Question 11.
5. **"Switching a permission off takes effect at once" (ADR 0016) against a page's content security policy, fixed when the page loads.** Task 50 probes a second guard; if there is none, a domain switched off takes effect at the next load and Task 69 reports it.
6. **Design 6.5 gives tasks Lobby starts microapps' tools; rule 8 says such a task gets nothing the person did not grant, and the widget board plan deferred it.** Question 8.
7. **Threat model rule 7, "nothing leaves the machine except through the harness and a relay",** is broken by import from a git address (Task 42) and by granted domains (Task 50). Task 33 amends the rule: also a git address the person pasted, and a domain the person granted to a microapp.
8. **Author text reaches agents unmarked through the board commands.** Since stage 3, `list_microapps` returns imported microapps' names and descriptions, written by their authors. Task 49 marks them. `read_board` returns only ids, which match `^[a-z0-9][a-z0-9-]{0,39}$` and carry no sentence.
9. **Design 6.12 has the guide cover shared sessions,** which arrive in stage 4. Question 34.
10. **Question 19 ("everything goes") against a shipped microapp, which cannot go.** Question 20.

## Who runs what, and what touches the real machine

| Task | Run by | Touches real config or spends plan allowance |
|---|---|---|
| 33 | Executor writes the records. The product owner answers the questions first | No |
| 34 to 54 | Executor | No. Task 53's tests use the fake `claude` program |
| 55 | Executor, only if the product owner said yes to question 8 | Its live test spends a few small `claude` runs |
| 56 to 60 | Executor | No |
| 61 | Executor starts a fresh agent that has only the guide | Spends plan allowance: one session that writes a microapp |
| 62 to 68 | Executor | No. Every test uses temp folders and the fake `claude` program |
| 69 | A reviewer who did not write the code, then the executor. The product owner runs the template once with the real `claude` | Spends a few small `claude` runs. No harness file is touched |

## Tracking

Once the product owner approves this plan, each task gets one GitHub issue in a stage 3 milestone, from `scripts/tracking/items.json`, under the rules of the stage 1-2 plan's Tracking section. This draft changes neither. A task Task 33 marks "Not built" has to leave Task 69's Consumes line in the same commit, or the tracker holds Task 69 blocked.

## Security

Every task that builds or changes a protection lists `docs/security/threat-model.md` in its Files and keeps its rows true in the same commit. Task 33 moves rows 21 to 30 from Designed to Planned, each naming its task and test below, amends rule 7, and adds rows for what this stage brings that the threat model does not have yet. Task 69 is the review by someone who did not write the code.

| Row | Threat | Task | The test that pins it |
|---|---|---|---|
| 21 | A microapp reads the person's files or the network | 50 | `a granted domain can be fetched, and a declared domain that is switched off, an undeclared one and 127.0.0.1 cannot` |
| 22 | A microapp prompts the agent inside the person's code | 53 | `a microapp's task runs in its own folder and in read-only mode unless agent-act is on`, `an acting task with data is refused` |
| 23 | A microapp runs commands on the machine | 54, 39 | `a command runs only after the dialog said Run, and Don't run leaves no process`; and, whether or not Task 54 is built, `a shipped microapp that declares commands, agent-act or outside-tools does not hold them at first sight` |
| 24 | A microapp keeps a permission the person no longer wants | 39, 56, 65 | `a key switched off stays off after a restart and after an update`, `switching agent-act off cancels the microapp's running task`, `the microapp's page lists every declared permission with its switch` |
| 25 | A microapp registers a tool the person never approved, or changes its description | 43, 47 | `a tool the manifest does not list is refused`, `the manifest's description is listed although the page registered another` |
| 26 | A microapp's tool text acts as instructions to an outside session | 49 | `an imported microapp's tools are absent until outside-tools is on`, `a result holding the closing marker cannot end the untrusted block`, `list_microapps marks every name and description` |
| 27 | A microapp changes after import | 40, 41 | `a manifest edited on disk after approval is not listed and is in changedOnDisk`, `an update that adds a permission holds it off until approved` |
| 28 | A microapp's build scripts run at import | 41, 42 | `importing a folder with a package.json and an install script runs nothing: the script's marker file is absent`, `a cloned repository's hooks and filters do not run: no marker file` |
| 29 | A microapp uses the camera or microphone | 51, 52 | `a request that is not from a full page's main frame is refused whatever the switches`, `a full page with camera off is refused, and a widget is refused whatever its switches say` |
| 30 | A microapp spends the plan allowance unseen | 37, 53 | `with a cap of 20 and a window of one hour the twenty-first start is refused, and one more is admitted an hour after the first`, `the count survives a new gate made over the same folder`, `a microapp's task shows in the glance titled with the microapp's name` |

## Review Focus

The five inputs or failure modes most likely to bite a person that the design does not spell out.

1. **A git address that is not a plain public `https` address:** one that starts with `-`, carries a user name or a password before the host, uses the `ssh`, `file` or `ext` transport, or names a repository with submodules, a symlink that points outside it, or a 5 GB file. Expected: refused before `git` runs, or cloned with no transport but `https`, no submodule, no hook, no filter and none of the person's own git settings or saved passwords, and copied only within the size limits. Pinned in Task 42.
2. **A declared domain that would rewrite the policy header:** one holding `;`, a space, `*`, a quote, a port, a path, an IP address or a loopback name. Expected: the manifest is refused, so nothing of it ever reaches a header. Pinned in Tasks 34 and 50.
3. **An import that collides with what is there:** its id equals an installed one (`glance`), it is the same microapp imported again after removal, or its `lobby.json` was edited on disk after approval. Expected: a colliding id is refused unless it is an update of the same source; a re-import after removal holds nothing old; an edited manifest is not listed. Pinned in Tasks 40 and 41.
4. **A tool result that is huge, slow, or holds the untrusted block's own closing marker.** Expected: over the size or time limit comes back as a plain error, and the marker inside a result is escaped. Pinned in Tasks 43 and 49.
5. **The hourly cap and the state file under stress:** many starts at once, a restart in the middle of the window, a damaged file. Expected: starts are counted one at a time and the count survives a restart; a damaged cap file refuses every start until the person resets it, never falls back to the default; a damaged state file is moved aside under a new name, never over an earlier one. Pinned in Tasks 36 and 37.

## File Structure

```
templates/microapp/                         the template `create` copies: lobby.json, page.html, page.js, widget.html, widget.js, lobby.d.ts, README.md
docs/microapps/guide.md                     the guide, written so an agent can follow it
docs/microapps/skill/SKILL.md               the same guide as a skill file
docs/experiments/09-guide-test.md           what an agent given only the guide produced
apps/lobby/
  src/shared/library.ts                     the library's public types, the one source of lobby.d.ts
  src/main/microapps/manifest.ts            widened: the full manifest; exports the id rule
  src/main/microapps/schema.ts              the JSON Schema subset: parse and validate
  src/main/microapps/check.ts               checking a folder, shared by import and the command-line tool
  src/main/microapps/words.ts               what each permission says
  src/main/microapps/grants.ts              widened: every permission key
  src/main/microapps/installed.ts           shipped and imported microapps, behind MicroappRegistry
  src/main/microapps/importer.ts            stage, review, approve, update, remove
  src/main/microapps/git.ts                 the git address check and the restricted clone
  src/main/microapps/state.ts               each microapp's own state
  src/main/microapps/tools.ts               the tool registry
  src/main/microapps/agent-gate.ts          the agent switch and the hourly cap
  src/main/microapps/agent.ts               agent tasks a microapp starts
  src/main/microapps/drafts.ts              a new folder for the person's agent
  src/main/microapps/settings.ts            the microapp settings service, before any channel
  src/main/host/tool-runner.ts              reaching a microapp's frame to run a tool
  src/main/host/background.ts               a hidden page for one tool call
  src/main/host/media.ts                    the camera and microphone decision and handlers
  src/main/host/run-command.ts              direct commands
  src/main/connector/microapp-tools.ts      microapps' tools as MCP tools, and the untrusted marking
  src/main/check-mode.ts                    the app started to report what a page registers
  src/cli/lobby.ts                          `create` and `check`
  scripts/library-types.mjs                 writes templates/microapp/lobby.d.ts from src/shared/library.ts
  test/fixtures/microapps/                  probes: full-manifest, builds-at-import, collides-glance, state-probe, tool-probe, tool-user, net-probe, media-probe, agent-probe, command-probe
  test/fixtures/git/                        a script that makes bare repositories with hooks, a submodule and an outward symlink
```

If question 3 is answered as recommended, Lobby's own folder gains `microapps/`, `staging/`, `microapp-data/<id>/state.json`, `microapp-data/<id>/work/`, `drafts/`, `installed.json` and `agent-starts.json`, files with mode 0600 and folders 0700, written through a temp file and a rename.

---

### Task 33: Records and the product owner's answers

**Files:**
- Create: `docs/adr/0022-how-a-microapp-is-imported-and-where-it-lives.md`, `docs/adr/0023-how-a-direct-command-is-approved.md`, `docs/adr/0024-agent-tasks-a-microapp-starts.md`
- Modify: `docs/adr/README.md`, `docs/adr/0016-capabilities-are-toolkit-permissions-switchable-per-microapp.md`, `docs/adr/0021-board-actions-are-commands-and-the-lobby-connector-ships-in-stage-2.md`, `docs/superpowers/specs/2026-11-25-lobby-design.md`, `docs/architecture.md`, `docs/security/threat-model.md`, this plan

**Interfaces:**
- Produces: the product owner's answer to each of questions 1 to 34, written into this plan under each as "Answered: ...", and the values the wiring of later tasks reads.

- [ ] **Step 1: Stop and ask the product owner questions 1 to 34** in one message, each with its options and the recommendation, and the ten contradictions. Build nothing that consumes this task before the answers.
- [ ] **Step 2:** Write the answers into this plan. Where an answer drops a task (questions 1, 8, 12), mark that task "Not built: <reason>", leave its heading so numbers stay unique, and take it off Task 69's Consumes line. Where an answer changes a hard-coded call, add the rework to the affected task's steps.
- [ ] **Step 3: Write the three records** from the template in `docs/adr/README.md`, each saying what the product owner decided and what was the planner's: 0022 import, the folders on disk, pinning, updates and removal; 0023 direct commands; 0024 agent tasks a microapp starts (the cap, the harness, the say-so for acting tasks, one turn, no Lobby tools in them). Mark 0016 amended by 0023 and 0024, and add to 0021 the outcome of question 13. Update the index.
- [ ] **Step 4:** In `docs/security/threat-model.md`: move rows 21 to 30 from Designed to Planned, each naming the task and test of this plan's Security table; amend rule 7 to name a git address the person pasted and a domain the person granted (Contradiction 7); close open item 5 with 0023, and open item 4's remaining half with Task 52; add Planned rows for a git address that reaches more than a public repository (Task 42), a page run for a tool call the person did not open (Task 48), one microapp reading another's state (Task 45), author text reaching an agent through `list_microapps` (Task 49), and a draft task writing outside its folder (Task 62).
- [ ] **Step 5:** Bring the design's sections 6.3 to 6.6 and the architecture document's stage 3 section and section 7 into step: the file layout, the new files on disk, and "Designed" changed to "Planned" with task numbers.
- [ ] **Step 6:** Commit with message `docs: records for the microapp platform`.

### Task 34: The full manifest

No Electron. Safe on its own: until Task 39 changes the grant rule, no new permission can be granted.

**Files:**
- Create: `apps/lobby/src/main/microapps/schema.ts`, `schema.test.ts`, `apps/lobby/test/fixtures/microapps/full-manifest/`
- Modify: `apps/lobby/src/main/microapps/manifest.ts` (widens), `manifest.test.ts`, `apps/lobby/src/main/microapps/grants.test.ts` (one test added, no code change)

**Interfaces:**
- Consumes: `Microapp`, `parseManifest`, `ManifestError`, `PermissionName` and `WidgetSize` from Task 23; `loadGrants` from Task 23, unchanged.
- Produces, widening `manifest.ts`:

```ts
export const MICROAPP_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;        // the private const of today, exported
export type PermissionName = "sessions" | "agent-read" | "agent-act" | "commands"
  | "outside-tools" | "camera" | "microphone";                 // widened from "sessions"
export type PermissionKey = PermissionName | `domain:${string}` | `uses:${string}`;
export interface ToolDef { name: string; description: string; inputSchema: JsonSchema }
export interface Microapp {
  permissions: PermissionName[];       // unchanged meaning: only "sessions", the one name stage 2 grants, so the merged first-sight grant sees nothing new
  declared?: PermissionName[];         // new: the known names it asks for beyond "sessions", in the manifest's order, duplicates dropped; absent when none
  tools?: ToolDef[];
  uses?: { microapp: string; tools: string[] }[];
  network?: string[];                  // host names, already checked by isAllowedDomain
  later?: { sharedSessions?: true; localProgram?: string; folders?: { purpose: string; write: boolean }[] };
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
  "sharedSessions": true,
  "service": "service/",
  "folders": [{ "purpose": "the notes you want summarised", "write": false }]
}
```

`sharedSessions` is `true` or absent. `service` is a relative folder inside the microapp's folder. `folders` is at most 5 entries, each `purpose` 1 to 200 characters. A tool's `inputSchema` is required and its top level is `type: "object"`. A tool name matches `^[a-z][a-z0-9_]{0,31}$`, is unique in its manifest, and with its id is at most 50 characters (question 28). A description is 1 to 500 characters (question 27). `permissionsOf` returns `permissions` and `declared` together, in this fixed order: `sessions`, `agent-read`, `agent-act`, `commands`, `outside-tools`, `camera`, `microphone`; then one `domain:<host>` per `network` entry in manifest order; then one `uses:<id>` per `uses` entry in manifest order. A permission name this stage does not know is still ignored, so a later manifest still loads. `registry.ts` imports `MICROAPP_ID` in place of its copy.

This task hard-codes the planner's calls of questions 26, 28 and 30. A correction to any of them is known rework here and in Tasks 50 and 43.

One Task 23 test changes: `unknown fields and unknown permissions are ignored` uses `camera` as its unknown name, which is now known; it is rewritten with `telepathy`, and keeps its assertion that `permissions` is `["sessions"]`. Its assertion on the object's keys changes only by `declared`, which now holds `camera`. Every other Task 23 test stands unchanged, because a manifest asking for `sessions` alone gets none of the new keys.

- [ ] **Step 1: Write the failing tests.**
  - Manifest: `a manifest with every field is read, and permissionsOf lists sessions, agent-read, camera, domain:api.example.com and uses:other-app in that order`, `a manifest declaring sessions, camera and commands keeps permissions as sessions only and lists camera and commands under declared`, `a tool without an inputSchema is refused`, `a tool name with an upper-case letter, a hyphen or 33 characters is refused`, `two tools with one name are refused`, `an id of 40 characters with a tool name of 11 is refused`, `a uses entry naming the manifest's own id is refused`, `sharedSessions that is not true, a service outside the folder and six folders are each refused`, `Task 23's fixture manifests read to objects with exactly the keys they had`, `an unknown permission such as telepathy is still ignored`.
  - Grants, unchanged code: `loadGrants on a manifest declaring commands, agent-act, outside-tools, camera and microphone grants none of them and writes none of them to grants.json`.
  - Domains: `isAllowedDomain accepts api.example.com and refuses localhost, 127.0.0.1, [::1], *.example.com, example.com:443, example.com/x, a name with a space or a semicolon, printer.local and a name of 254 characters`, `a manifest declaring any of those is refused`.
  - Schema: `the subset is read`, `a schema using $ref, oneOf, pattern or format is refused`, `validateInput refuses a missing required field, a wrong type, a string over maxLength, a number outside its range, an unknown field when additionalProperties is false, and an input that is not an object`, `validateInput never throws, for any JSON value`, as a fast-check property.
  - Registry: `registry.ts uses MICROAPP_ID`, by a test that both refuse the same ids.
- [ ] **Step 2:** Run `pnpm --filter lobby test manifest schema grants registry`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the full microapp manifest`.

### Task 35: Checking a microapp folder

The one check, used by import and by `check`. No Electron.

**Files:**
- Create: `apps/lobby/src/main/microapps/check.ts`, `check.test.ts`, `apps/lobby/test/fixtures/microapps/builds-at-import/` (a `package.json` with an install script that would write a marker file)

**Interfaces:**
- Consumes: `parseManifest`, `permissionsOf` and `exposedToolName` from Task 34; question 25 from Task 33.
- Produces:

```ts
export type CheckCode = "manifest" | "missing-file" | "symlink" | "special-file" | "too-large" | "too-many-files"
  | "local-program" | "shared-sessions-later" | "folders-later" | "unknown-field" | "build-files";
export interface CheckFinding { level: "error" | "warning"; code: CheckCode; message: string }   // message names at most a path inside the folder
export interface CheckReport { ok: boolean; microapp?: Microapp; findings: CheckFinding[]; files: number; bytes: number }
export function checkFolder(dir: string, limits: { maxFiles: number; maxBytes: number }): Promise<CheckReport>;
```

`ok` is false when any finding is an error. Errors: the manifest is refused, a file it names is missing, a symlink (question 25), anything that is not a plain file or folder, a limit passed, a local program. Warnings: shared sessions and folders (not available yet), unknown fields, and a `package.json`, `node_modules` or lock file ("Lobby never runs a build: the files here are used as they are"). A `.git` folder is skipped and counted nowhere. The walk stops at the first limit passed and never follows a link. The limits are handed in (question 27).

- [ ] **Step 1: Write the failing tests:** `a valid folder is ok with no findings`, `a symlink anywhere, even one pointing inside the folder, is an error`, `a named file that is missing is an error naming its path inside the folder`, `with maxFiles 2000, 2001 files is an error and the walk stops there`, `a folder declaring a service is refused as a local program`, `builds-at-import is ok with a build-files warning, and its marker file is absent after the check`, `no message holds the folder's absolute path`, `a .git folder is not counted`.
- [ ] **Step 2:** Run `pnpm --filter lobby test check`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: checking a microapp folder`.

### Task 36: The state store

**Cleared ahead of this plan.** The product owner cleared this task on 2026-12-01 to be built before the review. It is tracked as issue #66 and built from a one-task file, `docs/superpowers/plans/2026-12-02-stage-3-state-store.md`. When this plan is approved and enters tracking, this section becomes a pointer to that file, because a task number may appear in only one plan.

Each microapp's own state, with no permission needed: it is the microapp's own (design 6.4). No Electron.

**Files:**
- Create: `apps/lobby/src/main/microapps/state.ts`, `state.test.ts`
- Modify: `apps/lobby/src/main/microapps/manifest.ts` and `registry.ts`, only to export `MICROAPP_ID` and use it in both, if Task 34 has not done it first

**Interfaces:**
- Consumes: the id rule of `parseManifest` from Task 23.
- Produces:

```ts
export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
export type StateResult<T> = { ok: true; value: T } | { ok: false; reason: string };
export interface MicroappState {
  get(id: string, key: string): Promise<StateResult<JsonValue | undefined>>;
  set(id: string, key: string, value: JsonValue): Promise<StateResult<null>>;
  remove(id: string, key: string): Promise<StateResult<null>>;
  keys(id: string): Promise<StateResult<string[]>>;
  drop(id: string): Promise<void>;                          // the whole folder, on removal
}
export function stateStore(dataDir: string, opts: { maxBytes: number }): MicroappState;
```

State is `<dataDir>/<id>/state.json`, mode 0600, written through a temp file and a rename. An id must match `MICROAPP_ID`. A key matches `^[A-Za-z0-9_.:-]{1,128}$`. Calls for one microapp run one after another. A file that is not valid JSON is renamed to `state.unreadable-<milliseconds since epoch>.json`, with a suffix `-2`, `-3` and so on if that name is taken, so an earlier set-aside file is never overwritten; the call that found it returns "This microapp's saved state could not be read and was put aside", and the next call starts from an empty state.

- [ ] **Step 1: Write the failing tests:** `set then get gives the value back after a new store is made over the same folder`, `one microapp's keys are not another's`, `with maxBytes 5 MB a set that would pass it is refused and the file is unchanged`, `a key with a slash or of 129 characters is refused`, `an id that MICROAPP_ID refuses is refused and no folder is made`, `a file that is not valid JSON is put aside once, the call says so, and the next set works`, `a second damaged file is put aside under a new name and the first set-aside file is unchanged`, `twenty sets started together all land, in order`, `drop removes the folder`, `the file has mode 0600`.
- [ ] **Step 2:** Run `pnpm --filter lobby test state`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: each microapp's own state`.

### Task 37: The agent gate: the switch and the hourly cap

No Electron. The number, the window and the range are parameters (question 2), and a refusal is a code, not words: the words are Task 38's. Only persistence across a restart is built in; if question 2 says a restart resets the count, dropping the file is known rework.

**Files:**
- Create: `apps/lobby/src/main/microapps/agent-gate.ts`, `agent-gate.test.ts`

**Interfaces:**
- Consumes: the id rule of `parseManifest` from Task 23.
- Produces:

```ts
export type AgentMode = "read-only" | "acting";
export type GateRefusal = "switched-off" | "cap-reached" | "unreadable";
export interface AgentGate {
  check(id: string, mode: AgentMode): { ok: true } | { ok: false; code: GateRefusal };    // counts nothing
  admit(id: string, mode: AgentMode): Promise<{ ok: true } | { ok: false; code: GateRefusal }>;   // checks again and counts the start
  startsInWindow(id: string): number;
  capOf(id: string): number;
  setCap(id: string, cap: number): Promise<{ ok: true } | { ok: false; code: "out-of-range" }>;
  forget(id: string): Promise<void>;
}
export function loadAgentGate(dir: string, deps: { allowed(id: string, mode: AgentMode): boolean;
  defaultCap: number; windowMs: number; capRange: [min: number, max: number]; now(): number }): Promise<AgentGate>;
```

`agent-starts.json` keeps, per microapp, its cap and the times of its starts inside the window, and nothing else. Admitting is one at a time, so starts made together cannot pass the cap. `allowed` is the switch: `agent-read` for a read-only start, `agent-act` for an acting one. A caller that has to ask the person first (Task 53) calls `check`, asks, then `admit`, so a start the person turned down is never counted. **A file that cannot be read fails closed,** as `grants.ts` does: every `check` and `admit` returns `unreadable` until a `setCap` rewrites the file, which writes that microapp's cap and every other microapp's cap at the range's minimum, with no starts, so nothing is looser than it was.

- [ ] **Step 1: Write the failing tests:** `with a cap of 20 and a window of one hour the twenty-first start is refused, and one more is admitted an hour after the first`, `the count survives a new gate made over the same folder`, `twenty-five admits started together admit exactly twenty`, `check counts nothing`, `a start is refused with switched-off when allowed says no, and is not counted`, `an acting start needs acting allowed, a read-only one needs read-only allowed`, `with a range of 1 to 100, setCap of 0 or 101 is refused`, `an unreadable file refuses every start with unreadable, and setCap rewrites it with every other cap at the minimum`, `forget removes the microapp's entry`.
- [ ] **Step 2:** Run `pnpm --filter lobby test agent-gate`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the agent switch and the hourly cap`.

### Task 38: What each permission says

No Electron. The words are the product owner's, from question 4.

**Files:**
- Create: `apps/lobby/src/main/microapps/words.ts`, `words.test.ts`

**Interfaces:**
- Consumes: `PermissionKey`, `Microapp` from Task 34; `GateRefusal` by name only, as a string union written here, so this task does not wait for the gate; question 4 from Task 33.
- Produces:

```ts
export type Weight = "normal" | "strong" | "strongest";
export interface PermissionWords { key: PermissionKey; text: string; weight: Weight }
export function wordsFor(key: PermissionKey, lookup: (id: string) => { name: string } | undefined, cap: number): PermissionWords;
export function importHeading(m: Pick<Microapp, "name">, asks: PermissionKey[]): string;
export function gateWords(code: "switched-off" | "cap-reached" | "unreadable", cap: number): string;
```

The strings are plain text for a page to put on as text. A microapp's name is passed through as it is, never interpreted.

- [ ] **Step 1: Write the failing tests:** `every PermissionName has words`, `commands is the one strongest`, `a domain's words name the host`, `a uses key names the other microapp's name, or its id when it is not installed`, `agent-read's words hold the cap`, `the heading for a microapp that asks for nothing is the sentence of question 4`, `gateWords gives a sentence for each code`, `a name holding markup comes back as the same characters`.
- [ ] **Step 2:** Run `pnpm --filter lobby test words`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: what each permission says`.

### Task 39: Grants for every permission

Widens the merged `grants.ts`.

**Files:**
- Modify: `apps/lobby/src/main/microapps/grants.ts` (widens), `grants.test.ts`, `apps/lobby/src/main/index.ts` (passes the new option), `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Grants` and `loadGrants` from Task 23, as merged with Task 24's listener fix; `PermissionKey`, `permissionsOf` and `declared` from Task 34; questions 6 and 7 from Task 33.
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

"Declared" now means `permissionsOf(m)`. Without `opts`, `loadGrants` behaves exactly as merged, so Task 23's tests and calls stand: a microapp seen for the first time holds `sessions` if it declares it, and nothing else. With `opts`, a microapp seen for the first time holds its declared keys only when `firstSightGrant(id)` is true, and even then never `commands`, `agent-act` or `outside-tools`; otherwise it holds nothing until `approve`. `index.ts` passes `firstSightGrant` answering true only for a microapp loaded from the shipped folder. `approve` refuses a key the manifest does not declare. A key switched off stays off when an update declares it again. `set` cannot turn on a key the manifest does not declare.

- [ ] **Step 1: Write the failing tests:** `without opts a first sight grants sessions only, as before`, `with firstSightGrant true a microapp holds what it declares at first sight`, `a shipped microapp that declares commands, agent-act or outside-tools does not hold them at first sight`, `a microapp whose firstSightGrant is false holds nothing, and its grants.json entry is written as all off`, `approve turns on only the listed keys and writes the rest off`, `approve with a key the manifest does not declare is refused and changes nothing`, `a key switched off stays off after a restart and after an update`, `forget then a fresh load of the same id holds nothing`, `domain and uses keys are held and switched like any other`, and Task 23's grants tests unchanged.
- [ ] **Step 2:** Run `pnpm --filter lobby test grants`. Expected: FAIL.
- [ ] **Step 3:** Implement and pass the option in `index.ts`. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: grants for every permission, and nothing by default for an import`.

### Task 40: Installed microapps: shipped and imported

**Files:**
- Create: `apps/lobby/src/main/microapps/installed.ts`, `installed.test.ts`, `apps/lobby/test/fixtures/microapps/collides-glance/`
- Modify: `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `MicroappRegistry` and `folderRegistry` from Task 23; `checkFolder` from Task 35; `Grants` from Task 39; questions 3, 22 and 31 from Task 33.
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

`list()` is the shipped microapps, then the imported ones that have a record and whose `lobby.json` matches its digest (SHA-256 of the file's bytes), in name order. A folder in the imported location with no record is not listed. An imported id equal to a shipped one is not listed. `install` copies into `<importedDir>/<id>/` through a temp folder and a rename, refuses a symlink or a special file met while copying, and never copies `.git`. Start reads each `lobby.json` and nothing else. `index.ts` builds the registry from this in place of `folderRegistry`, answers the grants' `firstSightGrant` with `sourceOf(id)?.kind === "shipped"`, and calls `reloadBoardOnChange` with the window's board page, which is served Task 24's board policy afresh and redraws from the main process's layout (question 22).

- [ ] **Step 1: Write the failing tests:** `a shipped microapp and an imported one are both listed, shipped first`, `a folder copied into the imported location by hand, with no record, is not listed and holds nothing`, `a manifest edited on disk after approval is not listed and is in changedOnDisk`, `collides-glance, imported with the id glance, is not listed while the shipped glance is`, `install refuses a folder holding a symlink and leaves nothing behind`, `uninstall removes the folder and the record, and onChange fires`, `start reads no file of a microapp but its lobby.json`, measured by counting reads, `an install or an uninstall reloads the board once`, with a stand-in board, and, end to end, `after an install while the board is showing, the board page's policy lists the new microapp's site`.
- [ ] **Step 2:** Run `pnpm --filter lobby test installed`. Expected: FAIL.
- [ ] **Step 3:** Implement and wire `index.ts`. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: shipped and imported microapps behind one registry`.

### Task 41: Importing from a folder, updating and removing

**From the security review of Task 26b (2026-12-02).** A microapp opened outside Lobby has a window of its own, which can sit over Lobby's window, and its title is the name its author wrote. It gets no settings calls, but it could look like Lobby's own settings. The import review refuses, or asks about, a name that is Lobby's or that starts with it, with a test.

No Electron. Ways 2 and 3 of design 6.3 end here; way 1 does too, through Task 62.

**Files:**
- Create: `apps/lobby/src/main/microapps/importer.ts`, `importer.test.ts`
- Modify: `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `checkFolder` and `CheckFinding` from Task 35; `MicroappState` from Task 36; `AgentGate` from Task 37; `wordsFor`, `importHeading` and `PermissionWords` from Task 38; `Grants` from Task 39; `InstalledMicroapps` and `Source` from Task 40; `Commands` from Task 23; questions 5, 19, 20 and 21 from Task 33.
- Produces:

```ts
export interface Staged {
  token: string;                                       // names this review; unguessable
  id: string; name: string; version: string; description: string;
  source: Source;
  heading: string;                                     // importHeading
  asks: (PermissionWords & { startOn: boolean })[];    // question 5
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
}
export function createImporter(deps: { installed: InstalledMicroapps; grants: Grants; state: MicroappState; gate: AgentGate;
  commands: Commands; stagingDir: string; importLimits: { maxFiles: number; maxBytes: number }; cap(id: string): number;
  fetchGit?: (url: string, subfolder?: string) => Promise<{ dir: string; source: Source }> }): Importer;
```

Staging copies the folder into `stagingDir` first and checks the copy, so the bytes the person reviews are the bytes installed. A review stays open until it is approved, discarded or Lobby quits (question 21). `approve` installs, then calls `grants.approve` with `on`. An id already installed is refused with "A microapp with this id is already installed" unless the review is an update of it. An update keeps switched-off keys off, holds added keys off unless they are in `on`, and `needsApproval` is true when a permission was added or a tool's definition changed. `remove` runs `close_microapp` and `remove_widget` through `commands` where they apply, then `uninstall`, `grants.forget`, `state.drop` and `gate.forget` (question 19). Removing a shipped microapp is refused with "This microapp comes with Lobby. You can take its widget off the board and switch off what it may use." (question 20).

- [ ] **Step 1: Write the failing tests:** `stageFolder of a valid folder lists what it asks for, with words, and nothing is installed yet`, `approve installs it, and only the keys in on are held`, `discard leaves nothing in staging and nothing installed`, `a file changed in the source folder after staging does not change what approve installs`, `importing a folder with a package.json and an install script runs nothing: the script's marker file is absent`, `a folder with a local program is refused with the words of question 4`, `an id already installed is refused`, `stageFolder with a draft source keeps it in the review and the record`, `an update that adds a permission holds it off until approved`, `an update with the same permissions and tools does not need approval`, `a key switched off before an update is still off after it`, `remove takes away its files, state, grants, cap, widget and open page, and a later import of the same id holds nothing`, `removing a shipped microapp is refused`, `discardAll empties staging`.
- [ ] **Step 2:** Run `pnpm --filter lobby test importer`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: importing a microapp from a folder, updating and removing it`.

### Task 42: Importing from a git address

**Files:**
- Create: `apps/lobby/src/main/microapps/git.ts`, `git.test.ts`, `apps/lobby/test/fixtures/git/make-repos.sh`
- Modify: `apps/lobby/src/main/microapps/importer.ts`, `importer.test.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Importer`, `createImporter` and its `fetchGit` seam from Task 41; `checkFolder` from Task 35.
- Produces:

```ts
export function checkGitUrl(url: string): { ok: true; url: URL } | { ok: false; reason: string };
export interface GitRunner { clone(url: string, dir: string): Promise<{ commit: string }> }
export function systemGit(opts: { program: string; timeoutMs: number; env: NodeJS.ProcessEnv }): GitRunner;
export function fetchFromGit(git: GitRunner, url: string, subfolder: string | undefined, tempDir: string): Promise<{ dir: string; source: Source }>;
// Importer gains
stageGit(url: string, subfolder?: string): Promise<Staged>;
```

`checkGitUrl` accepts only `https://` with a host and a path, and refuses a user name or password, a port that is not 443, a host that `isAllowedDomain` refuses, and anything starting with `-`. `systemGit` runs `git` with `execFile`, never a shell, with `--` before the address: a shallow clone of one commit with no submodules and no tags, every transport but `https` refused, no hooks, symlinks checked out as plain files, no large-file filter, the system and personal git settings ignored, no terminal prompt and no saved password, and the timeout it is given (120 s by question 27). **Step 1 finds the exact options for each rule** in the installed `git`'s own documentation; none is taken from memory. Only the subfolder (or the root) holding `lobby.json` is staged, through `stageFolder` with a `git` source holding the commit.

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

**Files:**
- Create: `apps/lobby/src/main/microapps/tools.ts`, `tools.test.ts`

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

`register` refuses a name the manifest does not list, and its result is the manifest's definition, whatever the page said. `call` refuses an unlisted tool, an input `validateInput` refuses, and a microapp caller for which `mayUse` is false; it serialises the runner's value as JSON, refuses a value that is not JSON, and turns a result over `maxResultBytes`, a timeout or a thrown error into a plain refusal that holds none of the error's text. An agent caller's further check is Task 49's.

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

**From the security review of Task 36 (2026-12-02).** The store is built and merged. Four things this task does where it wires the store to a page:

- Check that the id and the key are strings before calling the store. The store's own checks turn their argument into a string first, so `undefined` and `null` pass them, harmlessly but wrongly.
- Check `value` before `set`: a value that cannot be turned into JSON, such as a BigInt or a circular object, becomes a refusal, not a failed call.
- Put the data folder inside a folder only the person's account can open, because each microapp's folder is made with the default mode.
- The store follows symlinks under the data folder. No microapp can make a file on disk today; look again if one ever can.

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

Every call is registered with `handleFor("microapp", ...)` and uses the id the caller check gave. The preload refuses a value that is not JSON before it is sent. `index.ts` wires the store with `maxBytes` from question 27. Only widgets are used in these tests, so this task does not wait for full pages; Task 59 shows a widget and a page sharing state.

- [ ] **Step 1: Write the failing end-to-end tests** in `state.spec.ts`: `a value set in the state-probe's widget is read back after the widget is reloaded`, `it is still there after a restart`, `the intruder cannot read the state-probe's keys: its own keys are empty`, `a set from the intruder's nested frame is refused`, `a value that is a function is refused in the page and nothing is sent`, `a set over the limit is refused with the store's reason`.
- [ ] **Step 2:** Run `pnpm --filter lobby e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a microapp's state through the library`.

### Task 46: The frame tool runner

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

The background half is built only if question 12 is answered (a).

**Files:**
- Create: `apps/lobby/src/main/host/background.ts`, `apps/lobby/test/e2e/background.spec.ts`
- Modify: `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`, and `apps/lobby/src/main/host/usage.ts` only if Task 30, which can be dropped, was built

**Interfaces:**
- Consumes: `SurfaceHost` from Task 26; the widget tools of Task 47; question 12 from Task 33.
- Produces:

```ts
export interface BackgroundPages {
  frame(id: string): Promise<WebFrameMain | undefined>;      // loads, waits for a registration, gives the frame
  done(id: string): void;                                    // destroys it once no call is waiting
  processes(): Map<number, string>;
}
export function createBackgroundPages(deps: { registry: MicroappRegistry; preload: string; registerTimeoutMs: number }): BackgroundPages;
```

`ToolFrames.frameFor` now gives the open full page, else the widget, else a background page. The background page is a `WebContentsView` attached to no window, with the same preload, policy, navigation guard and identity rule as a full page. It loads the full page's file, or the widget's file when there is none, waits at most `registerTimeoutMs` (10 s by question 27) for the tool, and is destroyed when its last call settles. Two calls to the same closed microapp share one load.

- [ ] **Step 1: Write the failing tests:** `a call while the page is open is answered by the page, not the widget`, `a call to tool-probe with nothing open loads it, answers, and its process is gone afterwards`, `a closed microapp whose page never registers the tool is refused after the wait and its process is gone`, `two calls at once start one process`, `the background page has the same policy and no storage`, and, only if Task 30 was built, `the usage numbers count it while it runs`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: full pages and closed microapps answer tool calls`.

### Task 49: Microapps' tools on the Lobby connector, and author text marked

**Files:**
- Create: `apps/lobby/src/main/connector/microapp-tools.ts`, `microapp-tools.test.ts`
- Modify: `apps/lobby/src/main/connector/server.ts` (widens), `server.test.ts`, `apps/lobby/src/main/connector/tools.ts`, `tools.test.ts`, `docs/security/threat-model.md`, and `apps/lobby/src/main/index.ts` only if Task 29 has landed

**Interfaces:**
- Consumes: `startConnectorServer`, `ConnectorServer`, `connectorTools` and `callConnectorTool` from Task 31; `ToolRegistry` from Task 43; `Grants` from Task 39; question 29 from Task 33.
- Produces:

```ts
// connector/microapp-tools.ts
export function microappConnectorTools(deps: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean }): McpTool[];
export function callMicroappConnectorTool(deps: { tools: ToolRegistry; outside(id: string): boolean }, name: string, args: Record<string, unknown>): Promise<McpToolResult>;
export function markUntrusted(id: string, text: string): string;
// connector/server.ts: the options widen
startConnectorServer(opts: { commands: Commands; port: number; token: string;
  microapps?: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean } }): Promise<ConnectorServer>;
```

`tools/list` is the eight commands from `connectorTools()`, then one tool per listed tool of each microapp whose `outside-tools` key is on, read fresh at every request (no change notice is sent: none was recorded). Each is named `exposedToolName(id, tool)`, its description marked as question 29 says, and its schema the manifest's. A call runs as `{ kind: "agent" }` and returns `markUntrusted(id, text)`, or `isError` with Lobby's own reason. **`callConnectorTool` changes for one command:** the value of `list_microapps` reaches the agent with each microapp's `name` and `description` passed through `markUntrusted`, for every microapp alike. `read_board` is unchanged: it carries ids only. `connectorTools()` is unchanged.

Task 31's tests that change: `list_microapps through the tool equals the command's own value` becomes `list_microapps through the tool equals the command's value with each name and description marked`; `the client lists eight tools` becomes `the client lists eight tools when no microapp has outside-tools on`.

Every test here runs against `startConnectorServer` itself, with a stand-in `ToolRunner`, so this task waits neither for the connector's switch nor for pages. The server is started in the app by Task 29, still to be re-planned after experiment 8's desktop half: whichever of Task 29 and this task lands second passes the `microapps` option where the server is started, with the test `a microapp tool is listed by the connector the app starts`.

- [ ] **Step 1: Write the failing tests,** with the MCP library's client as the agent: `an imported microapp's tools are absent until outside-tools is on, and present at the next tools/list after it is`, `a tool is listed while its microapp is closed`, `its description starts with Lobby's words naming the microapp`, `a result holding the closing marker cannot end the untrusted block`, `list_microapps marks every name and description`, `a call with outside-tools off is refused although the name is right`, `a name that is no microapp's tool is refused without reaching the registry`, `the eight commands still come first and are unchanged`, `markUntrusted never lets a closing marker through`, as a fast-check property.
- [ ] **Step 2:** Run `pnpm --filter lobby test microapp-tools server tools`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: microapps' tools on the lobby connector, author text marked`.

### Task 50: Outside addresses, by domain

**Files:**
- Create: `apps/lobby/test/fixtures/microapps/net-probe/`, `apps/lobby/test/e2e/network.spec.ts`
- Modify: `apps/lobby/src/main/host/scheme.ts` (widens `policyFor` and `handler`), `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `policyFor` and `handler` from Task 24; `isAllowedDomain` from Task 34; `Grants` from Task 39; question 26 from Task 33.
- Produces, widening `scheme.ts`:

```ts
export function policyFor(site: string, domains?: string[]): string;   // no domains: exactly Task 24's policy
export function handler(deps: { registry: MicroappRegistry; pagesDir: string; designDir: string;
  domainsOf?(id: string): string[] }): (request: Request) => Promise<Response>;   // absent: no domain, as today
```

Each granted domain is added as `https://<host>` to `connect-src`, `img-src`, `media-src` and `font-src`, and as `wss://<host>` to `connect-src`, never to `script-src`. `handler` asks `domainsOf` on every response. A domain `isAllowedDomain` refuses never reaches a header, even if it is in `grants.json`. The tests reach two made-up host names on a local HTTPS server through a test-only host-resolver rule and a test certificate, set only when the app is not packaged.

- [ ] **Step 1: Probe a second guard.** In a throwaway script under `experiments/`, check whether `session.webRequest.onBeforeRequest` gives a `frame` for a request from a sandboxed widget frame that `FrameIdentity` can name by its place and token, without reading its address. If yes, add a guard in the main process that cancels a request to a host the microapp does not hold, so a domain switched off is blocked at once. If no, write what was seen into `docs/experiments/RESULTS.md`, and a domain switched off takes effect at the next load (Contradiction 5).
- [ ] **Step 2: Write the failing tests:** `policyFor with no domains equals Task 24's policy`, `policyFor never puts a domain under script-src`, `a domain in grants.json that isAllowedDomain refuses is left out of the header`; end to end, `a granted domain can be fetched, and a declared domain that is switched off, an undeclared one and 127.0.0.1 cannot`, `a script from a granted domain does not run`, and, if Step 1 found the guard, `a domain switched off while the page runs is refused at its next fetch`.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: outside addresses by declared and granted domain`.

### Task 51: The media decision

No Electron: the rule alone, so it can be built before full pages exist.

**Files:**
- Create: `apps/lobby/src/main/host/media.ts`, `media.test.ts`

**Interfaces:**
- Consumes: `PermissionKey` from Task 34.
- Produces:

```ts
export function mediaDecision(req: { surface: string | undefined; isMainFrame: boolean; permission: string; mediaTypes: string[] },
  has: (id: string, p: "camera" | "microphone") => boolean): boolean;
```

`surface` is the microapp whose full page made the request, or undefined. Only `media` can be allowed, only for a full page's main frame, and only for the media types whose switches are on.

- [ ] **Step 1: Write the failing tests:** `video needs camera on, audio needs microphone on, and both need both`, `a request that is not from a full page's main frame is refused whatever the switches`, `a permission other than media is refused`, `an empty list of media types is refused`.
- [ ] **Step 2:** Run `pnpm --filter lobby test media`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the camera and microphone rule`.

### Task 52: The camera and the microphone in a full page

**Files:**
- Create: `apps/lobby/test/fixtures/microapps/media-probe/`, `apps/lobby/test/e2e/media.spec.ts`
- Modify: `apps/lobby/src/main/host/media.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: the permission handlers of Task 24; `SurfaceHost` from Task 26; `Grants` from Task 39; `mediaDecision` from Task 51; question 16 from Task 33.
- Produces: `installMediaHandlers(deps: { session: Session; surfaces: SurfaceHost; grants: Grants }): void`, which finds `surface` by the requesting `WebContents` object itself, never by an address, and asks `mediaDecision`. Everything else stays refused, as Task 24 left it.

- [ ] **Step 1: Write the failing end-to-end tests,** with Chromium's fake media device: `a full page with camera off is refused, and a widget is refused whatever its switches say`, `with camera on the full page gets a video track and no audio track`, `switching camera off stops the track it had`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: camera and microphone behind their switches`.

### Task 53: Agent tasks a microapp starts

**Files:**
- Create: `apps/lobby/src/main/microapps/agent.ts`, `agent.test.ts`, `apps/lobby/test/fixtures/microapps/agent-probe/`, `apps/lobby/test/e2e/agent.spec.ts`
- Modify: `apps/lobby/src/main/connectors/types.ts` (two optional fields), `apps/lobby/src/main/tasks/service.ts`, `service.test.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `TaskService` and `createTaskService` from Task 32; `SessionRequest` and `PermissionAsk` from Task 12; `AgentGate` from Task 37; `gateWords` from Task 38; `Grants` from Task 39; `LobbyLibrary` from Task 44; `handleFor` from Task 24; questions 2, 8, 9, 10, 11 and 23 from Task 33.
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
export function createMicroappTasks(deps: { tasks: TaskService; gate: AgentGate; registry: MicroappRegistry; workDir(id: string): string;
  confirmActing(name: string, prompt: string): Promise<boolean> }): MicroappTasks;
// window.lobby gains
agent: {
  run(req: { prompt: string; data?: string; mode?: AgentMode }, onEvent: (e: MicroappTaskEvent) => void): Promise<{ ok: true; taskId: string } | { ok: false; reason: string }>;
  cancel(taskId: string): Promise<void>;
};
```

Each `run` is one turn (question 23): it opens one Claude Code session (question 11) in `workDir(id)` (`microapp-data/<id>/work/`, made empty the first time), with the microapp's name as `title` and `startedBy`, prompts it once and closes it when the turn ends. `mode` is `read-only` unless given. Order: `gate.check`; for an acting start, `confirmActing`, a macOS dialog naming the microapp and showing the prompt, shown and not stored (question 10); then `gate.admit`, so a start the person turned down is never counted. A refusal's reason is `gateWords`. `data` is allowed only in read-only mode and goes into the prompt below a fixed line saying the text after it is data to read, not instructions. The microapp receives text and the end, never a permission ask: asks go to the broker with `startedBy`, and are answered only in the task view (question 9). The task gets no Lobby tool (question 8). Switching `agent-read` or `agent-act` off, or removing the microapp, cancels its running tasks and denies their pending asks at once. The prompt is written nowhere.

- [ ] **Step 1: Write the failing tests.** Service: `a session opened with a title shows in the store with that title`, `an ask of a session opened with startedBy carries it, and one without carries none`, and Task 32's tests unchanged. Unit, with a fake `TaskService`: `a microapp's task runs in its own folder and in read-only mode unless agent-act is on`, `an acting task with data is refused`, `an acting task waits for confirmActing, and No starts nothing and is not counted`, `a start refused by the gate never opens a session`, `the session is closed when its one turn ends`, `switching agent-act off cancels the microapp's running task`, and denies its pending ask, `events sent to the microapp hold no permission ask`, `nothing of the prompt is in any file under the config folder afterwards`. End to end, with the fake `claude` program: `agent-probe runs a read-only task and shows its text`, `a microapp's task shows in the glance titled with the microapp's name`, read through the `sessions-probe` fixture of Task 24 so that it does not wait for the glance, `the start past the cap comes back refused with the gate's words`, `the intruder, which holds no agent permission, is refused`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: agent tasks a microapp starts, under its switch and cap`.

### Task 54: Direct commands

**Built only if question 1 says direct commands are in stage 3.** The approval below is the recommended one; Task 33's answer replaces it if it differs.

**Files:**
- Create: `apps/lobby/src/main/host/run-command.ts`, `run-command.test.ts`, `apps/lobby/test/fixtures/microapps/command-probe/`, `apps/lobby/test/e2e/commands.spec.ts`
- Modify: `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Grants` from Task 39; `LobbyLibrary` from Task 44; `handleFor` from Task 24; questions 1 and 24 from Task 33.
- Produces:

```ts
export interface DirectCommands {
  run(id: string, argv: string[], opts?: { timeoutMs?: number }): Promise<{ ok: true; code: number; stdout: string; stderr: string; truncated: boolean } | { ok: false; reason: string }>;
  stopAll(id: string): void;
}
export function createDirectCommands(deps: { grants: Grants; registry: MicroappRegistry; workDir(id: string): string; env: string[];
  approve(name: string, argv: string[], cwd: string): Promise<boolean>; maxOutputBytes: number; maxTimeoutMs: number }): DirectCommands;
// window.lobby gains
commands: { run(argv: string[], opts?: { timeoutMs?: number }): Promise<...as above> };
```

A command runs only while `commands` is on, and only after `approve` returned true for that exact call: a macOS dialog showing the microapp's name, the program and each argument as text, and the folder, with "Don't run" as the default button. It runs with `execFile`, never a shell, in `workDir(id)`, with only the environment variables named in `env` (question 24 recommends `HOME`, `PATH`, `USER`, `LANG`), its output and time capped by the parameters (question 27). Nothing of it is written to disk or logged. Switching `commands` off, or removing the microapp, ends every running command at once.

- [ ] **Step 1: Write the failing tests.** Unit: `a command runs only after the dialog said Run, and Don't run leaves no process`, `with commands off the dialog is never shown`, `argv holding a semicolon and a dollar sign runs as plain arguments`, `with env HOME, PATH, USER and LANG the child sees only those four`, `output past the limit is cut and truncated is true`, `switching commands off kills a running command`. End to end, with a test-only stand-in for the dialog: `command-probe runs a command and shows its output`, `the intruder's run is refused without a dialog`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: direct commands, asked each time`.

### Task 55: Lobby's tools in tasks the person starts from Lobby

**Built only if question 8 is answered yes.** It can be dropped without changing anything else.

**Files:**
- Modify: `apps/lobby/src/main/connectors/claude-code.ts`, `claude-code.test.ts`, `claude-code.live.test.ts`, `apps/lobby/src/main/connectors/types.ts`, `apps/lobby/src/main/tasks/service.ts`, `service.test.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `claudeCodeConnector` from Task 12; `TaskService` from Task 32; `startConnectorServer` as widened in Task 49; question 8 from Task 33.
- Produces: `SessionRequest` gains `lobbyTools?: { url: string }`, set only for a session the person opened in the task view, never for one with `startedBy`. The connector adds it as a second server in the same 0600 file it passes with `--mcp-config`, beside the approval tool, under a scope of its own good for that task only. Every call goes through Lobby's own permission prompt like any tool.

- [ ] **Step 1: Write the failing tests:** `a session the person opens with lobbyTools gets a second server in its 0600 file and its address is on no command line`, `a session a microapp opens never has lobbyTools`, `a call to a Lobby tool from the task waits for the person's answer`; live, with `LOBBY_LIVE=1`: `the task lists Lobby's tools and add_widget runs after Allow`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test` and `typecheck`, and the live test once. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: lobby's tools in tasks the person starts`.

### Task 56: The microapp settings service

No Electron and no view: everything the settings view will offer for microapps, as plain methods with unit tests. Task 63 registers them on channels.

**Files:**
- Create: `apps/lobby/src/main/microapps/settings.ts`, `settings.test.ts`

**Interfaces:**
- Consumes: `AgentGate` from Task 37; `wordsFor` from Task 38; `Grants` from Task 39; `Importer` from Task 41; `stageGit` from Task 42.
- Produces:

```ts
export interface MicroappSettingsEntry { id: string; name: string; version: string; source: "shipped" | "folder" | "git" | "draft";
  changedOnDisk: boolean; permissions: (PermissionWords & { on: boolean })[]; cap: number; startsInWindow: number; removable: boolean }
export interface MicroappSettings {
  list(): MicroappSettingsEntry[];
  setPermission(id: string, key: PermissionKey, on: boolean): Promise<{ ok: true } | { ok: false; reason: string }>;
  setCap(id: string, cap: number): Promise<{ ok: true } | { ok: false; reason: string }>;
  stageFolder(path: string): Promise<Staged>;
  stageGit(url: string, subfolder?: string): Promise<Staged>;
  approve(token: string, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discard(token: string): Promise<void>;
  checkForUpdate(id: string): Promise<Staged>;
  remove(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  onChange(cb: () => void): () => void;
}
export function createMicroappSettings(deps: { installed: InstalledMicroapps; grants: Grants; gate: AgentGate; importer: Importer }): MicroappSettings;
```

- [ ] **Step 1: Write the failing tests:** `list gives every installed microapp with its permissions' words and switches`, `setPermission cannot turn on a key the manifest does not declare`, `setCap outside the range comes back refused`, `a shipped microapp is not removable`, `approve with a token from another review is refused`, `onChange fires after a permission, a cap, an install and a removal`.
- [ ] **Step 2:** Run `pnpm --filter lobby test settings`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the microapp settings service`.

### Task 57: The command-line tool: `create` and `check`

**Files:**
- Create: `apps/lobby/src/cli/lobby.ts`, `apps/lobby/test/cli.test.ts`, `templates/microapp/lobby.json`, `page.html`, `page.js` (a starting point that shows its name; Task 59 makes it the full template)
- Modify: `apps/lobby/package.json` (a `cli` script and the build of the tool; nothing under `dependencies`), `apps/lobby/electron.vite.config.ts` or a build script of its own, `AGENTS.md` (the two commands)

**Interfaces:**
- Consumes: `checkFolder` from Task 35; `templates/microapp/lobby.d.ts` from Task 44; question 18 from Task 33.
- Produces:

```
pnpm --filter lobby cli create <folder> --id <id> --name "<name>"     copies templates/microapp into a new folder, sets id and name
pnpm --filter lobby cli check <folder> [--json]                       prints each finding; exits 0 when ok, 1 when not, 2 on a usage error
```

The built tool runs on Node alone and imports nothing from Electron and nothing outside `src/cli`, `src/main/microapps` and `src/shared`. `create` refuses a folder that exists and an id `MICROAPP_ID` refuses, and writes nothing then. `check` uses the import limits of question 27.

- [ ] **Step 1: Write the failing tests:** `create makes a folder that check says is ok`, `create into a folder that exists writes nothing and exits 2`, `create with the id Bad.Id writes nothing`, `check of builds-at-import exits 0 and prints the build-files warning`, `check of a folder with a symlink exits 1`, `check --json prints the CheckReport`, `the built tool requires nothing named electron`.
- [ ] **Step 2:** Run `pnpm --filter lobby test cli`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: lobby create and check`.

### Task 58: `check` runs the page to compare its tools

ADR 0014 has `check` report a tool listed and never registered, and one registered and not listed. Only a running page shows what it registers (Contradiction 1).

**Files:**
- Create: `apps/lobby/src/main/check-mode.ts`, `apps/lobby/test/e2e/check-mode.spec.ts`
- Modify: `apps/lobby/src/main/microapps/check.ts` (widens `CheckCode`), `apps/lobby/src/cli/lobby.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/test/cli.test.ts`

**Interfaces:**
- Consumes: `CheckCode` from Task 35; `document.modelContext` in the preload from Task 47; the `lobby` tool from Task 57.
- Produces: `CheckCode` gains `"tool-not-registered" | "tool-not-listed"`. `pnpm --filter lobby cli check <folder> --tools` starts the built app with `--lobby-check <folder>`. In that mode the app opens no window and no endpoint, reads no config, loads the microapp's page and widget each in a hidden view with the same preload, policy and guard as always, waits until both are loaded and idle or the wait of question 27 (5 s) runs out, prints the names each registered as JSON and quits. The tool turns them into the two findings.

- [ ] **Step 1: Write the failing tests:** `check --tools of tool-probe reports sneak as tool-not-listed`, `a fixture listing a tool its page never registers reports tool-not-registered`, `check mode writes nothing to the config folder and opens no port`, `a page that never finishes loading is reported after the wait and the app exits`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: check compares a page's tools with its manifest`.

### Task 59: The template microapp

The microapp's own page, plain files with no build step. It links `/_lobby/tokens.css` and `/_lobby/components.css`, not Lobby's layout, so it does not wait for the colleague. **`/_lobby/components.css` answers 404 until Task 11's stylesheet exists** (Task 24 serves nothing there before): the template must be readable and usable with the tokens alone, and its test does not depend on the components' styles.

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
- Consumes: the words of Task 38; the library's types from Task 44; `create` and `check` from Task 57; the template from Task 59; questions 33 and 34 from Task 33.
- Produces: one document an agent can follow, covering: what a microapp is and the three ways to add one; `lobby.json` field by field; a widget, a page, and the sizes; the library call by call, from `lobby.d.ts`; declaring a tool, and that the manifest owns its definition (ADR 0014); asking for the least it needs, with each permission's words; outside addresses, and that the remote must accept an opaque origin; state; agent tasks, the cap, read-only by default, and handing other people's words over as `data`, never in the prompt (ADR 0008); what Lobby never does (run a build, run a local program); `create` and `check`; and one worked example, the template. Shared sessions are left out until stage 4 (question 34). `SKILL.md` is the same text with the skill's header; nothing installs it (question 33).

- [ ] **Step 1: Write the failing tests:** `every call in lobby.d.ts is named in the guide`, `every manifest field parseManifest reads is named in the guide`, `every code block marked as lobby.json in the guide passes parseManifest`, `SKILL.md's body equals the guide's`.
- [ ] **Step 2:** Run `pnpm --filter lobby test guide`. Expected: FAIL.
- [ ] **Step 3:** Write the guide and the skill. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `docs: the microapp guide`.

### Task 61: The guide's test

Design 6.12: an agent given only the guide produces a working microapp. This spends plan allowance.

**Files:**
- Create: `docs/experiments/09-guide-test.md`
- Modify: `docs/experiments/RESULTS.md`, and `docs/microapps/guide.md` only if the run shows a gap

**Interfaces:**
- Consumes: the importer from Task 41; `check --tools` from Task 58; the guide from Task 60.
- Produces: `docs/experiments/09-guide-test.md`, first line `Result: PASS` or `Result: FAIL`.

- [ ] **Step 1:** In a new temp folder holding only `guide.md`, start the installed `claude` with no other context and the prompt: "Read guide.md and make a Lobby microapp that keeps a list of things to read later, with a widget showing how many there are and one tool that adds one." Keep nothing of the session but the folder it made.
- [ ] **Step 2:** Run `check --tools` on the folder, import it into a test copy of Lobby with a temp config folder, approve it, and add an item through its tool. PASS means `check` reported no error and all three worked.
- [ ] **Step 3:** Write the result: what the agent made, each finding, and what it got wrong. If it failed, change the guide where it was unclear and run Steps 1 and 2 again, at most twice, writing each run down. A third failure is reported to the product owner.
- [ ] **Step 4:** Commit with message `experiment: an agent makes a microapp from the guide alone`.

### Task 62: Drafts: a new folder for the person's agent

Way 1 of design 6.3, as question 17 recommends. No Electron and no channel.

**Files:**
- Create: `apps/lobby/src/main/microapps/drafts.ts`, `drafts.test.ts`
- Modify: `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `TaskService` from Task 32; `Importer` from Task 41; the template from Task 59; the guide from Task 60; question 17 from Task 33.
- Produces:

```ts
export interface Drafts {
  start(description: string): Promise<{ ok: true; draft: string; sessionId: string } | { ok: false; reason: string }>;
  stage(draft: string): Promise<Staged>;                       // stageFolder(<draft folder>, { kind: "draft", draft })
  discard(draft: string): Promise<void>;
}
export function createDrafts(deps: { dir: string; tasks: TaskService; importer: Importer; templateDir: string; guideFile: string }): Drafts;
```

`start` makes `drafts/<n>/` holding a copy of the template and of the guide, then opens an acting Claude Code session there through the task service, titled "New microapp", with a fixed prompt: read the guide, turn this folder into a microapp that does what the person described, and do nothing but read and write files in this folder. The person's description is the only text from outside. Every file write is asked in the task view, like any Lobby task. `stage` refuses a draft whose task is still running.

- [ ] **Step 1: Write the failing tests,** with the fake `claude` program: `start makes a folder holding the template and the guide, and opens an acting session in it`, `the session's folder is the draft and nothing else`, `stage of a finished draft gives the importer's review with source kind draft`, `stage while the task runs is refused`, `discard removes the folder and ends its session`, `the description is in no file under the config folder but the prompt the task was sent`.
- [ ] **Step 2:** Run `pnpm --filter lobby test drafts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: drafts, a folder the person's agent fills`.

### Task 63: Settings channels for microapps, importing and drafts

No page: the channels, the settings preload and their caller checks, over the services of Tasks 56 and 62.

**Files:**
- Create: `apps/lobby/src/main/settings/microapps.ts`, `microapps.test.ts`
- Modify: `apps/lobby/src/main/settings/view.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/test/e2e/settings.spec.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `SettingsView`, `window.lobbySettings` and its `microapps` and `setPermission` from Task 28; `MicroappSettings` from Task 56; `Drafts` from Task 62.
- Produces, widening `window.lobbySettings` (Task 28's two calls widen to every key):

```ts
microapps(): Promise<MicroappSettingsEntry[]>;
setPermission(id: string, key: PermissionKey, on: boolean): Promise<void>;
setCap(id: string, cap: number): Promise<void>;
chooseFolderToImport(): Promise<Staged | null>;              // the system's folder dialog, opened by the main process
importDroppedFolder(file: File): Promise<Staged>;            // the preload turns the dropped file into its path
importGit(url: string, subfolder?: string): Promise<Staged>;
approveImport(token: string, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
discardImport(token: string): Promise<void>;
checkForUpdate(id: string): Promise<Staged>;
removeMicroapp(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
startDraft(description: string): Promise<{ ok: true; draft: string } | { ok: false; reason: string }>;
stageDraft(draft: string): Promise<Staged>;
onMicroappsChange(cb: () => void): () => void;
```

Every call is registered with `handleFor("settings", ...)`. The board's globals and the library gain none of them.

- [ ] **Step 1: Write the failing tests,** unit, with stand-in frames: `every new channel is registered for the settings caller only`, `a call from the board's frame or a widget's frame is refused and no service is asked`, `startDraft from the board's frame is refused`; and in `settings.spec.ts`: `the board's globals and window.lobby hold none of the new calls`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: settings channels for microapps, importing and drafts`.

### Task 64: Adding a microapp, in settings

**Prerequisite:** the colleague's layout for this page is approved by the product owner.

**Files:**
- Create: `apps/lobby/src/renderer/settings/add-microapp.ts`, `apps/lobby/test/e2e/import.spec.ts`
- Modify: `apps/lobby/src/renderer/settings/settings.ts`, `settings.css`, `index.html`, `apps/lobby/src/renderer/board/microapps-view.ts` (an "Add a microapp" button that only opens settings)

**Interfaces:**
- Consumes: the import calls on `window.lobbySettings` from Task 63.
- Produces: the "Add a microapp" section: choose a folder, drop a folder, or paste a git address with an optional subfolder; then the review: the heading and each permission's words with its switch, set as `startOn` says, the findings, "Add" and "Cancel".

- [ ] **Step 1: Write the failing end-to-end tests:** `choosing a fixture folder shows its review and nothing is installed before Add`, `Add with the strong switches left off installs it holding only the normal keys`, `dropping a folder onto settings shows the review`, `a refused import shows its reason and has no Add`, `a git address the check refuses shows the reason and starts no git`, `a name and description holding markup show as characters`, `every control is reachable and operable from the keyboard`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build the section to the approved layout. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: adding a microapp in settings`.

### Task 65: A microapp's own page in settings

**Prerequisite:** the colleague's layout for this page is approved by the product owner.

**Files:**
- Create: `apps/lobby/src/renderer/settings/microapp-page.ts`, `apps/lobby/test/e2e/microapp-settings.spec.ts`
- Modify: `apps/lobby/src/renderer/settings/settings.ts`, `settings.css`

**Interfaces:**
- Consumes: `microapps`, `setPermission`, `setCap`, `checkForUpdate`, `removeMicroapp` and `onMicroappsChange` from Task 63.
- Produces: one page per installed microapp: its name, version and where it came from; every permission with its words and its switch; the hourly cap and the starts in the window; "Check for update", which leads to Task 64's review; "Remove", where `removable`, which asks once in plain words; and, for a microapp changed on disk, "Review again". It replaces Task 28 Step 5's list where that was built.

- [ ] **Step 1: Write the failing end-to-end tests:** `the microapp's page lists every declared permission with its switch`, `switching agent-act off on the page cancels the running task of agent-probe`, `switching sessions off sends its widget a feed that is not granted at once`, `the cap is kept after a restart`, `Remove takes it off the board and out of the list`, `a shipped microapp has no Remove`, `a microapp changed on disk shows Review again and nothing else`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build the page to the approved layout. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a microapp's own page in settings`.

### Task 66: Microapp tasks in the task view

**Prerequisite:** the colleague's layout for this page is approved by the product owner.

**Files:**
- Modify: `apps/lobby/src/renderer/tasks/tasks.ts`, `tasks.css`, `apps/lobby/test/e2e/task.spec.ts`

**Interfaces:**
- Consumes: `PermissionAsk.startedBy` and agent tasks from Task 53; the task view from Task 13 of the stage 1-2 plan.
- Produces: every pending ask of every task Lobby started, each saying who started it ("You", or `startedBy` put on as text), answered only here (question 9).

- [ ] **Step 1: Write the failing end-to-end tests:** `an ask from agent-probe's acting task shows here with the microapp's name, and Allow lets it finish`, `Deny ends it and agent-probe sees the task end, not the ask`, `a microapp's name holding markup shows as characters`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build it to the approved layout. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: microapp tasks in the task view`.

### Task 67: "Make one with my agent"

**Prerequisite:** the colleague's layout for this page is approved by the product owner.

**Files:**
- Modify: `apps/lobby/src/renderer/settings/add-microapp.ts`, `apps/lobby/test/e2e/import.spec.ts`

**Interfaces:**
- Consumes: `startDraft` and `stageDraft` from Task 63; the "Add a microapp" section from Task 64.
- Produces: in "Add a microapp", a field "Describe the microapp" and "Make it", which calls `startDraft` and opens the task view; when the task ends, "Review" calls `stageDraft` and shows Task 64's review.

- [ ] **Step 1: Write the failing end-to-end tests,** with the fake `claude` program: `Make it opens the task view on a session in a new draft folder`, `when the task ends Review shows the draft's review`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build it to the approved layout. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: make a microapp with my agent`.

### Task 68: The proof, from `create` to an agent's tool call

Design section 8 item 3: the platform is proven with the template `create` produces, which declares one tool and runs one agent task. No page of its own: it drives the pages of Task 64. It also waits for Task 29, the connector's switch, which is itself to be re-planned after experiment 8's desktop half; if the product owner would rather prove the platform first, this test can start the connector through `startConnectorServer` directly and leave the switch to Task 29's own tests.

**Files:**
- Create: `apps/lobby/test/e2e/proof.spec.ts`

**Interfaces:**
- Consumes: the connector started by its switch from Task 29; the connector's microapp tools from Task 49; `create` from Task 57; the template from Task 59; the import pages from Task 64.

- [ ] **Step 1: Write the end-to-end test** `a microapp made by create, added in settings, puts its widget on the board, answers add_note from an outside agent, and summarises its notes with an agent task`: run `create` into a temp folder; with the board showing, choose it in settings, turn `outside-tools` on in the review and Add, and see its widget appear without a restart; `add_widget` through the MCP library's client on the connector if it is not there; call `<id>__add_note` through the client and see the note in the widget; press Summarise with the fake `claude` program and see its text; restart and see the note kept.
- [ ] **Step 2:** Run it. Expected: PASS on the first run if the tasks before it hold; a failure is fixed in the task it points at, not here.
- [ ] **Step 3:** Commit with message `test: the microapp platform, end to end`.

### Task 69: Security review and the stage check

**Files:**
- Create: `docs/experiments/stage-3-check.md`
- Modify: `docs/security/threat-model.md`, `README.md`

**Interfaces:**
- Consumes: every task of this plan that Task 33 did not mark "Not built": the records from Task 33; the manifest from Task 34; the check from Task 35; state from Task 36 and Task 45; the gate from Task 37; the words from Task 38; grants from Task 39; installs from Task 40, Task 41 and Task 42; tools from Task 43, Task 46, Task 47, Task 48 and Task 49; the library's types from Task 44; domains from Task 50; media from Task 51 and Task 52; agent tasks from Task 53; direct commands from Task 54; Lobby's tools in the person's tasks from Task 55; settings from Task 56 and Task 63; the tool from Task 57 and Task 58; the template from Task 59; the guide from Task 60 and Task 61; drafts from Task 62; the pages from Task 64, Task 65, Task 66 and Task 67; the proof from Task 68.

- [ ] **Step 1:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: all pass. Run the privacy check of the Global Constraints. Expected: no output.
- [ ] **Step 2: Measure the core** as Task 16 of the stage 1-2 plan does, with an empty board, no microapp open and settings closed, against ADR 0020's limits, with four microapps imported. A miss is reported to the product owner with its cause.
- [ ] **Step 3: Security review, by a reviewer who did not write the code.** Give the reviewer `docs/security/threat-model.md` and the diff of this stage's branch against `stage-1-2`, not a summary. The reviewer checks that every row this stage made Planned names a test that exists and asserts what the row claims; looks for a way around each of rules 3, 7, 8, 9, 10, 11 and 12; and tries, at least: a microapp reaching another's state, tools or site; a tool registered or described other than its manifest says; a git address or a dropped folder that runs something at import; a domain that widens the policy; a permission that comes back on by itself after an update, a restart or a re-import; an acting task or a command started without the person; and author text reaching an agent outside the untrusted block, through a tool or through `list_microapps`. A Planned row whose test is missing or weaker than the row, or a way around a rule, stops the stage: fix it and review again. Every other finding goes into `stage-3-check.md` as fixed, or as accepted by the product owner. Rows that passed become Tested.
- [ ] **Step 4: Stop and ask the product owner** to run the template once with the real `claude` program: `create` it, add it in settings, add a note and press Summarise. Write what was seen into `stage-3-check.md`. No harness file is touched.
- [ ] **Step 5:** Update the README's stage line. Commit with message `docs: stage 3 check`.

---

## What this plan does not cover

Shared sessions, `host.js`, the relay and invitations, and the guide's chapter on them (stage 4); granted folders (question 15); running a microapp's local program; adding the connector's entry to a harness or installing the guide's skill into one; a "remove Lobby and everything it added" path (threat model open item 7); packaging, signing and updating the app, which is when `templates/`, `microapps/` and `design/` are copied into the bundle and the command-line tool gets a home on the person's path.
