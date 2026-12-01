# Stage 3, the Microapp Platform: Implementation Plan

> **DRAFT, not approved.** Written 2026-12-02 for the product owner to review. Nothing here is built, and no issue exists for it, until the product owner has answered "Things the product owner should know before this runs" and approved the plan. `scripts/tracking/items.json` names this plan only after that.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a microapp something anyone can add and anyone's agent can use: the rest of the manifest, importing (the three ways to add one), a switch for every permission, a microapp's own tools on the Lobby connector, agent tasks a microapp starts under a cap, outside addresses by domain, state kept through the library, the command-line tool, the guide, and the template microapp that proves the whole path.

**Architecture:** Everything is built on the stage 2 host and changes none of its rules. Each capability comes in up to three layers, as Tasks 23, 31 and 32 did: a pure service in the main process with no Electron (tested under Vitest alone), the host wiring that registers its calls with `handleFor` and puts them in the library on `window.lobby` (tested end to end with fixture microapps), and, last, any page of Lobby's own. The main process still decides which microapp a call comes from, the manifest still owns every tool's definition, and a permission is still one key in `grants.json` with one switch. Imported microapps are copied into Lobby's own folder and pinned there; the microapps that ship with Lobby stay read-only inside the app.

**Tech Stack:** As the widget board plan: Electron 45.5.0, electron-vite 6.0.0, Vite 8.3.8, TypeScript 7.0.2, Vitest 5.1.2, fast-check 4.11.0, Playwright 1.65.1, pnpm 10, Node 22. No runtime package. `@modelcontextprotocol/sdk` 1.32.2 stays a test-only tool. The system's own `git` program is used for import by address and is not a package.

**Spec:** `docs/superpowers/specs/2026-11-25-lobby-design.md` sections 6.3 to 6.6, 6.12, 7, 8 item 3, 9 and 12, as changed by `docs/superpowers/specs/2026-12-01-widget-board-design.md`, and decision records 0001, 0004, 0007, 0008, 0014, 0016, 0019, 0020 and 0021. Builds on the widget board plan (`docs/superpowers/plans/2026-12-01-widget-board.md`), whose names it uses and never redefines.

## Which tasks have a page

"Page" means a page of Lobby's own (the board, settings, the task view). A colleague owns their layout and is drawing it now, so no page task starts before that layout is approved. Two tasks write a microapp's own page, which is plain files in a microapp folder and does not wait for Lobby's layout; they are marked as such.

| Task | Title | Page | Waits for |
|---|---|---|---|
| 33 | Records and the product owner's answers | No | The product owner's answers |
| 34 | The full manifest | No | Nothing: Task 23 is merged |
| 35 | Checking a microapp folder | No | Task 34 |
| 36 | The state store | No | Nothing: Task 23 is merged |
| 37 | The agent gate: the switch and the hourly cap | No | Nothing: Task 23 is merged |
| 38 | Grants for every permission | No | Tasks 24, 33 and 34 |
| 39 | Installed microapps: shipped and imported | No | Tasks 33, 35 and 38 |
| 40 | Importing from a folder, updating and removing | No | Tasks 33, 35, 36, 37, 38 and 39 |
| 41 | Importing from a git address | No | Tasks 35 and 40 |
| 42 | The tool registry | No | Task 34 |
| 43 | The library's type definitions | No | Task 24 |
| 44 | State through the library | No | Tasks 24, 26, 36 and 43 |
| 45 | A microapp's tools, declared the WebMCP way | No | Tasks 24, 26, 38, 42 and 43 |
| 46 | A tool call to a closed microapp | No | Tasks 26, 33 and 45 |
| 47 | Microapps' tools on the Lobby connector | No | Tasks 31, 38 and 45 |
| 48 | Outside addresses, by domain | No | Tasks 24, 34 and 38 |
| 49 | The camera and the microphone | No | Tasks 24, 26, 33 and 38 |
| 50 | Agent tasks a microapp starts | No | Tasks 24, 32, 33, 37, 38 and 43 |
| 51 | Direct commands | No | Tasks 24, 33, 38 and 43 |
| 52 | Lobby's tools in tasks the person starts from Lobby | No | Tasks 32, 33 and 47; only if the product owner says yes |
| 53 | What each permission says | No | Tasks 33 and 34 |
| 54 | Settings calls for microapps and importing | No | Tasks 28, 37, 40, 41 and 53 |
| 55 | The command-line tool: `create` and `check` | No | Tasks 33, 35 and 43 |
| 56 | `check` runs the page to compare its tools | No | Tasks 45 and 55 |
| 57 | The template microapp | A microapp's own page, not Lobby's | Tasks 44, 45, 50 and 55 |
| 58 | The guide | No | Tasks 43, 53, 55 and 57 |
| 59 | The guide's test | No | Task 58 |
| 60 | Drafts: a new folder for the person's agent | No | Tasks 32, 33, 40, 57 and 58 |
| 61 | Adding a microapp, in settings | Yes | Tasks 25, 28 and 54, and the colleague's approved layout |
| 62 | A microapp's own page in settings | Yes | Tasks 28 and 54, and the colleague's approved layout |
| 63 | Microapp tasks in the task view | Yes | Task 50, Task 13 of the stage 1-2 plan, and the colleague's approved layout |
| 64 | "Make one with my agent" | Yes | Tasks 60 and 61 |
| 65 | The proof, from `create` to an agent's tool call | No, but drives the pages | Tasks 29, 47, 55, 57 and 61 |
| 66 | Security review and the stage check | No | Every other task of this plan that is built |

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
- **Nothing private in anything committed.** No person's name, email address, home-directory path, private repository name, prompt text or captured tool input. Write "the product owner". Before every push run `git grep -nIE "$HOME|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}" -- . ':!pnpm-lock.yaml'` and expect no output. Test names describe a git address with a user name or password in words, never as one.
- **Branch.** Commit on the stage 3 branch the product owner names (the planner suggests `stage-3`, cut from `stage-1-2` once stage 2's check passes) and push after each task. Nothing goes to `main` without the product owner's word.

## Things the product owner should know before this runs

Task 33 asks these first and records the answers. Each task that rests on an answer consumes Task 33. Each item gives the options, the planner's recommendation, and the task that changes with it.

### Questions the design left open

1. **How a direct command is approved** (ADR 0016, threat model open item 5). Options: (a) every time, showing the exact program, arguments and folder; (b) once per exact command line, remembered for that microapp; (c) a list of programs the person sets for that microapp. And where the question is shown: a macOS dialog from the main process, or a page of Lobby's. **Recommended: (a), in a macOS dialog** whose default button is "Don't run", with no "always". It is the riskiest thing a microapp can do, and a native dialog cannot be drawn over or answered by any page. Task 51. If the answer is "not in stage 3", Task 51 is not built and Task 34 still accepts the declaration so that `check` and import can show it.
2. **The default hourly cap, and what counts.** Options: 10, 20 or 60 a rolling hour. **Recommended: 20 per rolling hour per microapp, each `agent.run` counts as one, the count survives a restart, and the person can set 1 to 100 per microapp.** Task 37 takes the number as a value, so only Task 33's record changes if the answer differs.
3. **Where imported microapps live on disk.** Options: (a) copied into Lobby's own folder and pinned there; (b) left where they are and read in place. **Recommended: (a).** `microapps/<id>/` for the files, `installed.json` for where each came from and its manifest's digest, `microapp-data/<id>/` for its state and its agent tasks' folder, `drafts/` for microapps the person's agent is writing, all in Lobby's own folder. In place (b) would let anything that writes to that folder change an approved microapp. A folder an author is still working on is re-imported with "Update", which asks again only if its permissions or tools changed. Tasks 39 and 40.
4. **What the import warning says.** The words are the product owner's. The planner's draft, which Task 53 builds:

   | Permission | Words shown | Weight |
   |---|---|---|
   | sessions | See your agent sessions: their folders, titles and status, and the name of a tool that is waiting. Never what a tool was asked to do. | strong |
   | agent tasks that only read | Ask your agent to read and answer, in this microapp's own folder. Each task uses your plan, up to the hourly cap. | normal |
   | agent tasks that can act | Ask your agent to change files and run commands in this microapp's own folder. Your harness still asks you before each change. | strong |
   | direct commands | Run programs on this Mac without your agent. A program can do anything your account can. Lobby asks you before each one. | strongest |
   | tools for outside sessions | Offer its tools to agent sessions you run outside Lobby. What its tools say is written by its author. | strong |
   | using another microapp's tools | Use the tools of "<that microapp's name>". | normal |
   | a domain | Connect to <host>. | normal |
   | camera, microphone | Use the camera. / Use the microphone. | strong |

   Above the list: "<name> was written by someone else. It asks for:". For a microapp that asks for nothing: "<name> asks for nothing. It can show its page and keep its own notes." A microapp with a local program: "<name> has a local program, which Lobby cannot run yet." and the import is refused (design 6.3, 6.6). A microapp that uses shared sessions: "<name> uses shared sessions, which arrive in a later version." and the rest imports.
5. **Which switches start on in the import review.** Options: (a) every declared permission starts on and the person turns off what they refuse; (b) every one starts off; (c) the normal ones start on, the strong and strongest ones start off. **Recommended: (c).** Nothing is granted before the person presses "Add", whichever is picked. Tasks 40 and 61.
6. **Microapps that ship with Lobby.** Stage 2 grants a microapp what its manifest declares the first time Lobby sees it, as the stand-in for approval at import (widget board design 6.5). That conflicts with "nothing by default" now that a microapp can be imported. **Recommended: keep the first-sight grant for the shipped folder only,** which is inside the app and read-only, keyed on the folder and never on an id; an imported microapp holds nothing until approved. Task 38 pins a test that a folder put into the imported location by hand holds nothing.

   **Whether a microapp's tools reach outside sessions by default** is decided for imports: off, and asked at import (design 6.5, ADR 0004). It is not decided for a shipped microapp, which the first-sight grant would give `outside-tools` the moment its manifest declared it. **Recommended: the first-sight grant never includes `commands`, `agent-act` or `outside-tools`;** those start off for a shipped microapp too, and the person turns them on in its settings page. No shipped microapp declares any of them today. Task 38.
7. **A task Lobby starts, and Lobby's tools** (carried over from item 8 of the widget board plan). Design 6.5 says the person's agent can call microapps' tools from tasks Lobby starts. **Recommended: yes for a task the person starts from the task view, each call asked through Lobby's own permission prompt (Task 52, built last and droppable); never for a task a microapp starts,** because microapp A would then reach microapp B's tools, or the board, without declaring it. Threat model rule 8 stays true: the task gets only what the person granted.
8. **Where the permission prompt of a microapp's task is shown.** No microapp and no board page may answer one (rule 3). **Recommended: in the task view of Task 13 of the stage 1-2 plan,** which lists every pending ask of every task Lobby started, each labelled with who started it. The glance already shows such a task as Waiting. Task 63.
9. **Does an acting task a microapp starts need the person's say-so each time?** ADR 0008 says any acting task starts only when its owner says so. Options: (a) a macOS dialog before each acting task, naming the microapp and showing the prompt, which is shown and not stored; (b) the acting permission granted at import is the say-so, and the harness's prompt before each change is the guard. **Recommended: (a).** Task 50.
10. **Which harness a microapp's task runs on.** A Cursor task loads the person's own MCP servers and rules, and runs a command on the person's Cursor allowlist without asking, in a read-only session too (threat model row 11). So "read-only by default" cannot hold on Cursor. **Recommended: Claude Code only in stage 3.** Task 50.
11. **A tool call to a microapp that is not running.** Design 6.5 says Lobby opens it in the background, runs the tool and returns the result. That runs a page the person did not open, and the widget board design keeps one page open inside at a time. Options: (a) as designed, in a view that is never shown and is destroyed as soon as the call returns; (b) refuse with "Open <name> first". **Recommended: (a), destroyed after the call,** so nothing runs while idle (ADR 0020), and it is counted in the usage numbers while it runs. Which page answers a call: the open full page, else the widget, else a background load of the full page, else of the widget's file. Task 46. If (b), Task 46 is not built and Task 45 refuses.
12. **The board commands, now that a microapp can be a stranger's** (threat model row 48, ADR 0021's "looked at again"). An agent steered by text it read can run `open_microapp` or `add_widget` on an imported microapp, which runs its page. **Recommended: keep the commands as they are.** An imported microapp's page runs only after the person approved it, it runs sandboxed whenever its widget is on the board anyway, and the harness's prompt stands in front of each call. Task 33 records it; no task changes.
13. **ADR 0016's five writer's calls, which it says are confirmed when stage 3 is planned.** Both command permissions off by default; the strongest warning for direct commands; switching a permission off takes effect at once and stops anything of that kind running; a permission switched off stays off across updates; other people's words never start a direct command. **Recommended: confirm all five.** Two notes: Lobby cannot read a microapp's intent, so the last one is enforced where Lobby can see it (content passed as `data` never reaches a command, and every command is approved in a dialog); and "at once" for a domain depends on Task 48's probe (Contradiction 5).
14. **Granted folders.** The design lets a microapp ask for "which folders", and ADR 0016 lists "each granted folder" as a permission, but nothing says how the person picks one. **Recommended: not in stage 3.** The manifest accepts the declaration, `check` and the import review say "not available yet", and tasks run in the microapp's own folder. Stage 5's meeting microapp is the first that needs one.
15. **The camera and the microphone.** **Recommended: a full page only, never a widget.** A widget is a frame on the board, and a request from a frame can only be told apart by the address it reports, which rule 12 forbids. A full page is its own view and is known by the view itself. Task 49.
16. **How "Ask your agent to make one" works,** given that installing is deliberately not a command (widget board design 6.11). Options: (a) Lobby makes a new folder under `drafts/` with the template and the guide, and starts an acting task there through the task service, which the person watches and answers in the task view; when it ends, the folder goes to the import review like a dropped one; (b) a tool on the Lobby connector hands an outside session the guide and a new folder; (c) both. **Recommended: (a).** It needs nothing from the person's harness configuration, whose desktop half is untested, and the task can write only inside the draft folder. The person answers each file write in the task view. Tasks 60 and 64.
17. **How the command-line tool is run in stage 3.** Options: (a) from this repository, `pnpm --filter lobby cli create|check`; (b) a `lobby` command installed on the person's path; (c) a published package. **Recommended: (a) until the app is packaged.** A draft task (way 1) does not need it: Lobby runs the same check itself before the review. Task 55.
18. **What removing a microapp does.** **Recommended: everything goes:** its files, its state, its grants, its widget and its open page. A later import of the same id starts from nothing. Task 40.

### Calls the planner made, open to correction

19. **Outside addresses** (Task 48): a domain is an exact host name over `https` or `wss`, with no wildcard, port, path, IP address, `localhost` or name under `.local`, `.localhost`, `.internal` or `.test`. A granted domain opens `connect-src`, `img-src`, `media-src` and `font-src`, never `script-src`, so all of a microapp's code stays in the folder the person approved (row 27).
20. **Numbers:** an imported folder at most 50 MB and 2,000 files; state at most 5 MB per microapp; a tool result at most 100 KB of text; a tool call at most 30 seconds; a direct command's output at most 1 MB and its run at most 10 minutes.
21. **Tool names on the connector** are `<microapp id>__<tool name>`. A tool name matches `^[a-z][a-z0-9_]{0,31}$`, and `check` refuses a microapp whose id and tool name together pass 50 characters, so that the harness's own prefix keeps the full name within 64; the builder confirms the harness's limit in its documentation in Task 34.
22. **The untrusted marking** (Task 47): a tool description reaches an agent as `From the microapp "<id>", written by its author, not by Lobby: <description>`, and a result as text between `<untrusted-content source="microapp:<id>">` and `</untrusted-content>`, with any `</untrusted-content` inside the result escaped.
23. **A tool's input** is checked against its schema in the main process before the page sees it. Lobby supports a stated subset of JSON Schema (Task 34), and a manifest that uses anything else is refused.
24. **The manifest is re-checked at every start.** An imported microapp whose `lobby.json` no longer matches the digest recorded at approval is not listed, and settings says it changed on disk and offers "Review again".
25. **The import review lives in the settings view.** It is the privileged view: the board may only open it. A folder is dropped onto, or chosen from, the settings view's "Add a microapp" section, never the board.
26. **The guide is also packaged as a skill** (design 6.12), as a file in this repository. Lobby installs it into no harness; that is a harness file.

### Contradictions found in the design

1. **ADR 0014 has `check` report a tool the page registers and the manifest does not list,** but registration happens only when the page runs, which a command-line tool without Electron cannot see. Task 56 runs the page, hidden, in the same sandbox Lobby uses, for that one report.
2. **The stage 2 first-sight grant against "an imported microapp gets nothing by default"** and "no microapp treated specially". Question 6.
3. **"Opens the microapp in the background" (design 6.5) against one page open inside at a time (widget board design 6.1) and no hidden window while idle (ADR 0020).** Question 11. Experiment 2 named the `view` variant for tools; the widget board then put widgets in frames, so tools are registered by whichever surface is running.
4. **"Agent tasks are read-only by default" (design 6.6, row 22) cannot hold for a Cursor task** (row 11). Question 10.
5. **"Switching a permission off takes effect at once" (ADR 0016) against a page's content security policy, which is fixed when the page loads.** A domain switched off cannot be removed from a running page's policy. Task 48 probes a second guard in the main process; if it cannot tell which microapp a request is from without its address, the switch takes effect at the next load and Task 66 reports it.
6. **Design 6.5 says tasks Lobby starts get microapps' tools; threat model rule 8 says a task Lobby starts gets nothing the person did not grant, and the widget board plan deferred it.** Question 7.

## Who runs what, and what touches the real machine

| Task | Run by | Touches real config or spends plan allowance |
|---|---|---|
| 33 | Executor writes the records. The product owner answers the questions first | No |
| 34 to 51 | Executor | No. Task 50's tests use the fake `claude` program |
| 52 | Executor, only if the product owner said yes in Task 33 | Its live test spends a few small `claude` runs |
| 53 to 58 | Executor | No |
| 59 | Executor starts a fresh agent that has only the guide | Spends plan allowance: one session that writes a microapp |
| 60 to 65 | Executor | No. Every test uses temp folders and the fake `claude` program |
| 66 | A reviewer who did not write the code, then the executor. The product owner runs the template once with the real `claude` | Spends a few small `claude` runs. No harness file is touched: the connector's entry, if any, was put there in Task 16 of the stage 1-2 plan |

## Tracking

Once the product owner approves this plan, each task gets one GitHub issue in a stage 3 milestone, from `scripts/tracking/items.json`, under the rules of the stage 1-2 plan's Tracking section. This draft changes neither.

## Security

Every task that builds or changes a protection lists `docs/security/threat-model.md` in its Files and keeps its rows true in the same commit. Task 33 moves rows 21 to 30 from Designed to Planned, each naming its task and test below, and adds rows for what this stage brings that the threat model does not have yet: import by git address, a tool call to a closed microapp, microapp state, and drafts. Task 66 is the review by someone who did not write the code.

| Row | Threat | Task | The test that pins it |
|---|---|---|---|
| 21 | A microapp reads the person's files or the network | 48 | `a granted domain can be fetched, and a declared domain that is switched off, an undeclared one and 127.0.0.1 cannot` |
| 22 | A microapp prompts the agent inside the person's code | 50 | `a microapp's task runs in its own folder and in read-only mode unless agent-act is on`, and `an acting task with data is refused` |
| 23 | A microapp runs commands on the machine | 51, 38 | `a command runs only after the dialog said Run, and Don't run leaves no process`; and, whether or not Task 51 is built, `a shipped microapp that declares commands, agent-act or outside-tools does not hold them at first sight` |
| 24 | A microapp keeps a permission the person no longer wants | 38, 62 | `a key switched off stays off after a restart and after an update`, and `switching agent-act off in the microapp's page cancels its running task` |
| 25 | A microapp registers a tool the person never approved, or changes its description | 42, 45 | `a tool the manifest does not list is refused`, `the manifest's description is listed although the page registered another` |
| 26 | A microapp's tool text acts as instructions to an outside session | 47 | `an imported microapp's tools are absent until outside-tools is on`, `a result holding the closing marker cannot end the untrusted block` |
| 27 | A microapp changes after import | 39, 40 | `a manifest edited on disk after approval is not listed and is in changedOnDisk`, `an update that adds a permission holds it off until approved` |
| 28 | A microapp's build scripts run at import | 40, 41 | `importing a folder with a package.json and an install script runs nothing: the script's marker file is absent`, `a cloned repository's hooks and filters do not run: no marker file` |
| 29 | A microapp uses the camera or microphone | 49 | `a full page with camera off is refused, and a widget is refused whatever its switches say` |
| 30 | A microapp spends the plan allowance unseen | 37, 50 | `with a cap of 20 the twenty-first start in an hour is refused, and one more is admitted an hour after the first`, `the count survives a new gate made over the same folder`, `a microapp's task shows in the glance titled with the microapp's name` |

## Review Focus

The five inputs or failure modes most likely to bite a person that the design does not spell out.

1. **A git address that is not a plain public `https` address:** one that starts with `-`, carries a user name or a password before the host, uses the `ssh`, `file` or `ext` transport, or names a repository with submodules, a symlink that points outside it, or a 5 GB file. Expected: refused before `git` runs, or cloned with no transport but `https`, no submodule, no hook, no filter and none of the person's own git settings or saved passwords, and copied only within the size limits. Pinned in Task 41.
2. **A declared domain that would rewrite the policy header:** one holding `;`, a space, `*`, a quote, a port, a path, an IP address or a loopback name. Expected: the manifest is refused, so nothing of it ever reaches a header. Pinned in Tasks 34 and 48.
3. **An import that collides with what is there:** its id equals an installed one (`glance`), it is the same microapp imported again after removal, or its `lobby.json` was edited on disk after approval. Expected: a colliding id is refused unless it is an update of the same source; a re-import after removal holds nothing old; an edited manifest is not listed. Pinned in Tasks 39 and 40.
4. **A tool result that is huge, slow, or holds the untrusted block's own closing marker.** Expected: over 100 KB or 30 seconds comes back as a plain error, and the marker inside a result is escaped, so the agent never sees author text outside the block. Pinned in Tasks 42 and 47.
5. **The hourly cap and the state file under stress:** many starts at once, a restart in the middle of an hour, a state file that is not valid JSON. Expected: starts are counted one at a time and the count survives a restart; an unreadable state file is moved aside, not overwritten, and the microapp gets a plain error once and then an empty state. Pinned in Tasks 36 and 37.

## File Structure

```
templates/microapp/                         the template `create` copies: lobby.json, page.html, page.js, widget.html, widget.js, lobby.d.ts
docs/microapps/guide.md                     the guide, written so an agent can follow it
docs/microapps/skill/SKILL.md               the same guide as a skill, for harnesses that have skills
docs/experiments/09-guide-test.md           what an agent given only the guide produced
apps/lobby/
  src/shared/library.ts                     the library's public types, the one source of lobby.d.ts
  src/main/microapps/manifest.ts            widened: the full manifest
  src/main/microapps/schema.ts              the JSON Schema subset: parse and validate
  src/main/microapps/check.ts               checking a folder, shared by import and the command-line tool
  src/main/microapps/grants.ts              widened: every permission key
  src/main/microapps/installed.ts           shipped and imported microapps, behind MicroappRegistry
  src/main/microapps/importer.ts            stage, review, approve, update, remove
  src/main/microapps/git.ts                 the git address check and the restricted clone
  src/main/microapps/state.ts               each microapp's own state
  src/main/microapps/tools.ts               the tool registry
  src/main/microapps/agent-gate.ts          the agent switch and the hourly cap
  src/main/microapps/agent.ts               agent tasks a microapp starts
  src/main/microapps/words.ts               what each permission says
  src/main/microapps/drafts.ts              a new folder for the person's agent
  src/main/host/tool-runner.ts              reaching a microapp's page to run a tool
  src/main/host/background.ts               a hidden page for one tool call
  src/main/host/media.ts                    the camera and microphone handlers
  src/main/host/run-command.ts              direct commands
  src/main/connector/microapp-tools.ts      microapps' tools as MCP tools
  src/cli/lobby.ts                          `create` and `check`
  scripts/library-types.mjs                 writes templates/microapp/lobby.d.ts from src/shared/library.ts
  test/fixtures/microapps/                  probes: tool-probe, tool-user, state-probe, net-probe, media-probe, agent-probe, command-probe, builds-at-import, collides-glance
  test/fixtures/git/                        a script that makes a bare repository with hooks, a submodule and an outward symlink
```

Lobby's own folder gains `microapps/`, `staging/`, `microapp-data/<id>/state.json`, `microapp-data/<id>/work/`, `drafts/`, `installed.json` and `agent-starts.json`, each written with mode 0600 (folders 0700) through a temp file and a rename, if question 3 is answered as recommended.

---

### Task 33: Records and the product owner's answers

**Files:**
- Create: `docs/adr/0022-how-a-microapp-is-imported-and-where-it-lives.md`, `docs/adr/0023-how-a-direct-command-is-approved.md`, `docs/adr/0024-agent-tasks-a-microapp-starts.md`
- Modify: `docs/adr/README.md`, `docs/adr/0016-capabilities-are-toolkit-permissions-switchable-per-microapp.md`, `docs/adr/0021-board-actions-are-commands-and-the-lobby-connector-ships-in-stage-2.md`, `docs/superpowers/specs/2026-11-25-lobby-design.md`, `docs/architecture.md`, `docs/security/threat-model.md`, this plan

**Interfaces:**
- Produces: the product owner's answer to each of questions 1 to 18, written into this plan under each question as "Answered: ...", and the values later tasks read: the hourly cap, the folder layout, the permission words, the switches that start on, the approval of direct commands and acting tasks.

- [ ] **Step 1: Stop and ask the product owner questions 1 to 18,** and the planner's calls 19 to 26 for correction, in one message, each with its options and the recommendation. Build nothing that consumes this task before the answers.
- [ ] **Step 2:** Write the answers into this plan. Where an answer drops a task (1, 7, 11), mark that task "Not built: <reason>" and leave its heading, so numbers stay unique.
- [ ] **Step 3: Write the three records** from the template in `docs/adr/README.md`, each saying what the product owner decided and what was the planner's: 0022 import, the folders on disk, pinning, updates and removal; 0023 direct commands; 0024 agent tasks a microapp starts (the cap, the harness, the say-so for acting tasks, no Lobby tools in them). Mark 0016 amended by 0023 and 0024, and add to 0021 the outcome of question 12. Update the index.
- [ ] **Step 4:** In `docs/security/threat-model.md`, move rows 21 to 30 from Designed to Planned, each naming the task and test from this plan's Security table. Close open item 5 with 0023, and open item 4's remaining half with Task 49. Add rows, Planned, for: a git address that reaches more than a public repository (Task 41); a page run for a tool call the person did not open (Task 46); one microapp reading another's state (Task 44); a draft task writing outside its folder (Task 60).
- [ ] **Step 5:** Bring the design's sections 6.3 to 6.6 and the architecture document's stage 3 section and section 7 into step: the file layout, the new files on disk, and "Designed" changed to "Planned" with task numbers.
- [ ] **Step 6:** Commit with message `docs: records for the microapp platform`.

### Task 34: The full manifest

No Electron in this task.

**Files:**
- Create: `apps/lobby/src/main/microapps/schema.ts`, `schema.test.ts`, `apps/lobby/test/fixtures/microapps/full-manifest/`
- Modify: `apps/lobby/src/main/microapps/manifest.ts` (widens), `manifest.test.ts`

**Interfaces:**
- Consumes: `Microapp`, `parseManifest`, `ManifestError`, `PermissionName` and `WidgetSize` from Task 23.
- Produces, widening `manifest.ts`:

```ts
export type PermissionName = "sessions" | "agent-read" | "agent-act" | "commands"
  | "outside-tools" | "camera" | "microphone";                 // widened from "sessions"
export type PermissionKey = PermissionName | `domain:${string}` | `uses:${string}`;
export interface ToolDef { name: string; description: string; inputSchema: JsonSchema }
export interface Microapp {                                    // gains these fields, each optional and absent when the manifest has none
  tools?: ToolDef[];
  uses?: { microapp: string; tools: string[] }[];
  network?: string[];                                          // host names, already checked
  later?: { sharedSessions?: true; localProgram?: true; folders?: number };   // declared, not granted in stage 3
}
export function permissionsOf(m: Microapp): PermissionKey[];   // every key the manifest asks for, in a fixed order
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

The manifest's new fields are `permissions` (now any `PermissionName`), `network` (host names), `tools` (each `name`, `description`, `inputSchema`), `uses` (each `microapp` and `tools`), `sharedSessions`, `service` and `folders`. A tool name matches `^[a-z][a-z0-9_]{0,31}$`, is unique in its manifest, and with its id is at most 50 characters. A description is 1 to 500 characters. `isAllowedDomain` is planner's call 19. A permission name this stage does not know is still ignored, as Task 23 said, so a later manifest still loads. The new fields are optional so that every `Microapp` literal in Task 23's and Task 24's tests stays valid, and a manifest without them reads exactly as before. One Task 23 test changes: `unknown fields and unknown permissions are ignored` uses `camera` as its unknown name, which is now known; it is rewritten with `telepathy` in its place, and its assertion on the object's keys stays.

- [ ] **Step 1: Find the harness's limit on a tool's full name** in Claude Code's current documentation, and write it with its source in a comment beside `exposedToolName`. If it is under 64, lower the 50 by the difference.
- [ ] **Step 2: Write the failing tests.**
  - Manifest: `a manifest with every field is read, and permissionsOf lists sessions, agent-read, domain:api.example.com and uses:other-app`, `a tool name with an upper-case letter, a hyphen or 33 characters is refused`, `two tools with one name are refused`, `an id of 40 characters with a tool name of 11 is refused`, `a uses entry naming the manifest's own id is refused`, `Task 23's fixture manifests read to objects with exactly the keys they had`, `an unknown permission such as telepathy is still ignored, and camera is now kept`.
  - Domains: `isAllowedDomain accepts api.example.com and refuses localhost, 127.0.0.1, [::1], *.example.com, example.com:443, example.com/x, a name with a space or a semicolon, printer.local and a name of 254 characters`, `a manifest declaring any of those is refused`.
  - Schema: `the subset is read`, `a schema using $ref, oneOf, pattern or format is refused`, `validateInput refuses a missing required field, a wrong type, a string over maxLength, a number outside its range, an unknown field when additionalProperties is false, and an input that is not an object`, `validateInput never throws, for any JSON value`, as a fast-check property.
- [ ] **Step 3:** Run `pnpm --filter lobby test manifest schema`. Expected: FAIL.
- [ ] **Step 4:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: the full microapp manifest`.

### Task 35: Checking a microapp folder

The one check, used by import and by `check`. No Electron.

**Files:**
- Create: `apps/lobby/src/main/microapps/check.ts`, `check.test.ts`, `apps/lobby/test/fixtures/microapps/builds-at-import/` (a `package.json` with an install script that would write a marker file)

**Interfaces:**
- Consumes: `parseManifest`, `permissionsOf` and `exposedToolName` from Task 34.
- Produces:

```ts
export interface CheckFinding { level: "error" | "warning"; code: CheckCode; message: string }   // message names at most a path inside the folder
export type CheckCode = "manifest" | "missing-file" | "symlink" | "special-file" | "too-large" | "too-many-files"
  | "local-program" | "shared-sessions-later" | "folders-later" | "unknown-field" | "build-files";
export interface CheckReport { ok: boolean; microapp?: Microapp; findings: CheckFinding[]; files: number; bytes: number }
export const IMPORT_LIMITS = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 };
export function checkFolder(dir: string, limits?: typeof IMPORT_LIMITS): Promise<CheckReport>;
```

`ok` is false when any finding is an error. Errors: the manifest is refused, a file it names is missing, any symlink at all, anything that is not a plain file or folder, a limit passed, a local program. Warnings: shared sessions and folders (not available yet), unknown fields, and a `package.json`, `node_modules` or lock file, which says "Lobby never runs a build: the files here are used as they are". A `.git` folder is skipped and counted nowhere. The walk stops at the first limit passed and never follows a link.

- [ ] **Step 1: Write the failing tests:** `a valid folder is ok with no findings`, `a symlink anywhere, even one pointing inside the folder, is an error`, `a named file that is missing is an error naming its path inside the folder`, `2001 files is an error and the walk stops there`, `a folder with a service folder declared is refused as a local program`, `builds-at-import is ok with a build-files warning, and its marker file is absent after the check`, `no message holds the folder's absolute path`, `a .git folder is not counted`.
- [ ] **Step 2:** Run `pnpm --filter lobby test check`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: checking a microapp folder`.

### Task 36: The state store

Each microapp's own state, with no permission needed: it is the microapp's own (design 6.4). No Electron.

**Files:**
- Create: `apps/lobby/src/main/microapps/state.ts`, `state.test.ts`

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
export function stateStore(dataDir: string, opts?: { maxBytes: number }): MicroappState;   // default 5 MB per microapp
```

State is `<dataDir>/<id>/state.json`, mode 0600, written through a temp file and a rename. A key matches `^[A-Za-z0-9_.:-]{1,128}$`. Calls for one microapp run one after another. A file that is not valid JSON is renamed to `state.unreadable.json`, the call that found it returns "This microapp's saved state could not be read and was put aside", and the next call starts from an empty state.

- [ ] **Step 1: Write the failing tests:** `set then get gives the value back after a new store is made over the same folder`, `one microapp's keys are not another's`, `a set that would pass 5 MB is refused and the file is unchanged`, `a key with a slash or of 129 characters is refused`, `an id that is not a valid microapp id is refused and no folder is made`, `a file that is not valid JSON is put aside once, the call says so, and the next set works`, `twenty sets started together all land, in order`, `drop removes the folder`, `the file has mode 0600`.
- [ ] **Step 2:** Run `pnpm --filter lobby test state`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: each microapp's own state`.

### Task 37: The agent gate: the switch and the hourly cap

No Electron. The default cap is a value handed in, so Task 33's answer changes no code here.

**Files:**
- Create: `apps/lobby/src/main/microapps/agent-gate.ts`, `agent-gate.test.ts`

**Interfaces:**
- Consumes: the id rule of `parseManifest` from Task 23.
- Produces:

```ts
export type AgentMode = "read-only" | "acting";
export interface AgentGate {
  admit(id: string, mode: AgentMode): Promise<{ ok: true } | { ok: false; reason: string }>;   // counts the start when it admits
  startsInLastHour(id: string): number;
  capOf(id: string): number;
  setCap(id: string, perHour: number): Promise<void>;        // 1 to 100
  forget(id: string): Promise<void>;
}
export function loadAgentGate(dir: string, deps: { allowed(id: string, mode: AgentMode): boolean; defaultCap: number; now(): number }): Promise<AgentGate>;
```

`agent-starts.json` keeps, per microapp, its cap and the times of its starts in the last hour, and nothing else. Admitting is one at a time, so starts made together cannot pass the cap. `allowed` is the switch: `agent-read` for a read-only start, `agent-act` for an acting one. A refusal names the reason in plain words: "Agent tasks are switched off for this microapp" or "This microapp has started 20 agent tasks in the last hour".

- [ ] **Step 1: Write the failing tests:** `with a cap of 20 the twenty-first start in an hour is refused, and one more is admitted an hour after the first`, `the count survives a new gate made over the same folder`, `twenty-five admits started together admit exactly twenty`, `a start is refused when allowed says no, and is not counted`, `an acting start needs acting allowed, a read-only one needs read-only allowed`, `setCap of 0 or 101 is refused`, `an unreadable file counts as no starts and the default cap, and is rewritten`, `forget removes the microapp's entry`.
- [ ] **Step 2:** Run `pnpm --filter lobby test agent-gate`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the agent switch and the hourly cap`.

### Task 38: Grants for every permission

Widens Task 23's grants. Task 24 also changes `grants.ts`, so this task starts after Task 24 is merged.

**Files:**
- Modify: `apps/lobby/src/main/microapps/grants.ts` (widens), `grants.test.ts`, `apps/lobby/src/main/index.ts` (the one call of `loadGrants`), `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Grants`, `loadGrants` from Task 23; `PermissionKey`, `permissionsOf` from Task 34; the listener fix to `grants.ts` from Task 24; question 6's answer from Task 33.
- Produces, widening `Grants`:

```ts
export interface Grants {
  has(id: string, p: PermissionKey): boolean;                  // widened from PermissionName
  set(id: string, p: PermissionKey, on: boolean): Promise<void>;
  onChange(cb: (id: string, p: PermissionKey, on: boolean) => void): () => void;
  approve(id: string, on: PermissionKey[]): Promise<void>;     // every declared key written: those in `on` on, the rest off
  keys(id: string): { key: PermissionKey; on: boolean }[];     // every key the manifest declares, in permissionsOf's order
  forget(id: string): Promise<void>;
}
export function loadGrants(dir: string, registry: MicroappRegistry, opts: { firstSightGrant(id: string): boolean }): Promise<Grants>;   // opts is now required
```

A microapp `grants.json` has never seen holds what its manifest declares only when `firstSightGrant(id)` is true, which the caller answers from the folder the microapp was loaded from (question 6), and even then never `commands`, `agent-act` or `outside-tools`. Otherwise it holds nothing until `approve`. `approve` refuses a key the manifest does not declare. A key switched off stays off when an update declares it again. `set` cannot turn on a key the manifest does not declare.

- [ ] **Step 1: Write the failing tests:** `a microapp from the shipped folder holds what it declares at first sight`, `a shipped microapp that declares commands, agent-act or outside-tools does not hold them at first sight`, `a microapp whose firstSightGrant is false holds nothing, and its grants.json entry is written as all off`, `approve turns on only the listed keys and writes the rest off`, `approve with a key the manifest does not declare is refused and changes nothing`, `a key switched off stays off after a restart and after an update`, `forget then a fresh load of the same id holds nothing`, `domain and uses keys are held and switched like any other`, and Task 23's grants tests unchanged.
- [ ] **Step 2:** Run `pnpm --filter lobby test grants`. Expected: FAIL.
- [ ] **Step 3:** Implement, and change the call in `index.ts` to say the shipped folder's microapps get the first-sight grant. Run `pnpm --filter lobby test` and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: grants for every permission, and nothing by default for an import`.

### Task 39: Installed microapps: shipped and imported

**Files:**
- Create: `apps/lobby/src/main/microapps/installed.ts`, `installed.test.ts`, `apps/lobby/test/fixtures/microapps/collides-glance/`
- Modify: `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `MicroappRegistry` and `folderRegistry` from Task 23; `checkFolder` from Task 35; `Grants` from Task 38; question 3's answer from Task 33.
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
```

`list()` is the shipped microapps, then the imported ones that have a record and whose `lobby.json` matches its digest (SHA-256 of the file's bytes), in name order. A folder in the imported location with no record is not listed. An imported id equal to a shipped one is not listed. `install` copies the folder into `<importedDir>/<id>/` through a temp folder and a rename, refuses a symlink or a special file met while copying, and never copies `.git`. Start reads each `lobby.json` and nothing else. `index.ts` builds the registry from this in place of `folderRegistry`, and answers the grants' `firstSightGrant` with `sourceOf(id)?.kind === "shipped"`.

**The board's policy.** Task 24 lists every installed microapp's site in the board page's `frame-src` when the board page loads, so a microapp installed while Lobby runs would have its widget frame blocked. On `onChange`, `index.ts` reloads the board page, which is served its policy afresh; the board redraws from the main process's layout, as it does at every start. Task 61 pins it end to end: `a microapp added while the board is showing draws its widget without a restart`.

- [ ] **Step 1: Write the failing tests:** `a shipped microapp and an imported one are both listed, shipped first`, `a folder copied into the imported location by hand, with no record, is not listed and holds nothing`, `a manifest edited on disk after approval is not listed and is in changedOnDisk`, `collides-glance, imported with the id glance, is not listed while the shipped glance is`, `install refuses a folder holding a symlink and leaves nothing behind`, `uninstall removes the folder and the record, and onChange fires`, `start reads no file of a microapp but its lobby.json`, measured by counting reads.
- [ ] **Step 2:** Run `pnpm --filter lobby test installed`. Expected: FAIL.
- [ ] **Step 3:** Implement and wire `index.ts`. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: shipped and imported microapps behind one registry`.

### Task 40: Importing from a folder, updating and removing

No Electron. Ways 2 and 3 of design 6.3 end here; way 1 does too, through Task 60.

**Files:**
- Create: `apps/lobby/src/main/microapps/importer.ts`, `importer.test.ts`
- Modify: `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `checkFolder` and `CheckFinding` from Task 35; `MicroappState` from Task 36; `AgentGate` from Task 37; `Grants` from Task 38; `InstalledMicroapps` and `Source` from Task 39; `Commands` from Task 23; questions 3, 5 and 18 from Task 33.
- Produces:

```ts
export interface Staged {
  token: string;                                       // names this review; unguessable
  id: string; name: string; version: string; description: string;
  asks: PermissionKey[];
  startOn: PermissionKey[];                            // question 5
  findings: CheckFinding[];
  refusal?: string;                                    // set: it cannot be added, and why
  update?: { fromVersion: string; added: PermissionKey[]; removed: PermissionKey[]; toolsChanged: string[]; needsApproval: boolean };
}
export interface Importer {
  stageFolder(path: string): Promise<Staged>;
  stageUpdate(id: string): Promise<Staged>;            // from the recorded source
  approve(token: string, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discard(token: string): Promise<void>;
  remove(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
}
export function createImporter(deps: { installed: InstalledMicroapps; grants: Grants; state: MicroappState; gate: AgentGate; commands: Commands; stagingDir: string; fetchGit?: (url: string, subfolder?: string) => Promise<{ dir: string; source: Source }> }): Importer;
```

Staging copies the folder into `stagingDir` first and checks the copy, so the bytes the person reviews are the bytes installed. A staged review is dropped after 30 minutes or at quit. `approve` installs, then calls `grants.approve` with `on`. An id already installed is refused with "A microapp with this id is already installed" unless the review is an update of it. An update keeps switched-off keys off, holds added keys off unless they are in `on`, and `needsApproval` is true when a permission was added or a tool's definition changed. `remove` runs `close_microapp` and `remove_widget` through `commands` when they apply, then `uninstall`, `grants.forget`, `state.drop` and `gate.forget`. Removing a shipped microapp is refused: "This microapp comes with Lobby".

- [ ] **Step 1: Write the failing tests:** `stageFolder of a valid folder lists what it asks for and nothing is installed yet`, `approve installs it, and only the keys in on are held`, `discard leaves nothing in staging and nothing installed`, `a file changed in the source folder after staging does not change what approve installs`, `importing a folder with a package.json and an install script runs nothing: the script's marker file is absent`, `a folder with a local program is refused with the words of question 4`, `an id already installed is refused`, `an update that adds a permission holds it off until approved`, `an update with the same permissions and tools does not need approval`, `a key switched off before an update is still off after it`, `remove takes away its files, state, grants, widget and open page, and a later import of the same id holds nothing`, `removing a shipped microapp is refused`, `a staged review older than 30 minutes cannot be approved`.
- [ ] **Step 2:** Run `pnpm --filter lobby test importer`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: importing a microapp from a folder, updating and removing it`.

### Task 41: Importing from a git address

**Files:**
- Create: `apps/lobby/src/main/microapps/git.ts`, `git.test.ts`, `apps/lobby/test/fixtures/git/make-repos.sh`
- Modify: `apps/lobby/src/main/microapps/importer.ts`, `importer.test.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Importer`, `createImporter` and its `fetchGit` seam from Task 40; `checkFolder` from Task 35.
- Produces:

```ts
export function checkGitUrl(url: string): { ok: true; url: URL } | { ok: false; reason: string };
export interface GitRunner { clone(url: string, dir: string): Promise<{ commit: string }> }
export function systemGit(opts: { program: string; timeoutMs: number; env: NodeJS.ProcessEnv }): GitRunner;
export function fetchFromGit(git: GitRunner, url: string, subfolder: string | undefined, tempDir: string): Promise<{ dir: string; source: Source }>;
// Importer gains
stageGit(url: string, subfolder?: string): Promise<Staged>;
```

`checkGitUrl` accepts only `https://` with a host and a path, and refuses a user name or password, a port that is not 443, a host that `isAllowedDomain` refuses, and anything starting with `-`. `systemGit` runs `git` with `execFile` (never a shell), `--` before the address, a shallow clone of one commit with no submodules and no tags, every transport but `https` refused, no hooks, symlinks checked out as plain files, no large-file filter, the system and personal git settings ignored, no terminal prompt and no saved password, with a timeout of 120 seconds. **Step 1 finds the exact options for each of these** in the installed `git`'s own documentation; none is taken from memory. The commit is recorded in the source. Only the subfolder (or the root) holding `lobby.json` is staged, through `stageFolder`'s copy and check.

- [ ] **Step 1:** From `git help clone`, `git help config` and `git help git` for the installed version, write the options and environment variables for each rule above into a comment in `git.ts`, with the version.
- [ ] **Step 2:** Write `make-repos.sh`, which makes, in a temp folder, bare repositories with: a valid microapp in a subfolder; a `post-checkout` hook that writes a marker; a submodule; a symlink pointing out of the repository; a `.gitattributes` that names a filter.
- [ ] **Step 3: Write the failing tests:**
  - `checkGitUrl accepts a plain https address and refuses an ssh address, a file address, an ext address, an address starting with a hyphen, an address with a user name, an address with a user name and a password, port 8443, and a host of 127.0.0.1`.
  - Against the fixtures, with `systemGit` allowed the local transport through a test-only runner: `the microapp in the subfolder is staged with the clone's commit as its source`, `a cloned repository's hooks and filters do not run: no marker file`, `the submodule is not fetched`, `the outward symlink is refused by the check`, `a clone that takes longer than its timeout is stopped and leaves no temp folder`, `the person's own git settings are not read`, checked with a personal settings file that sets a hook path.
  - `stageGit with an address checkGitUrl refuses never starts git`.
  - `systemGit with its production options, handed a file address or an ssh address directly, fails without fetching anything`, so the transport rule is exercised beneath the address check, not only by it.
- [ ] **Step 4:** Run `pnpm --filter lobby test git importer`. Expected: FAIL.
- [ ] **Step 5:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 6:** Commit with message `feat: importing a microapp from a public git address`.

### Task 42: The tool registry

No Electron. It reaches a page only through the `ToolRunner` it is given.

**Files:**
- Create: `apps/lobby/src/main/microapps/tools.ts`, `tools.test.ts`

**Interfaces:**
- Consumes: `ToolDef`, `validateInput` from Task 34; `MicroappRegistry` from Task 23.
- Produces:

```ts
export type ToolCaller = { kind: "agent" } | { kind: "microapp"; id: string };
export type ToolCallResult = { ok: true; text: string } | { ok: false; reason: string };
export interface ToolRunner { run(id: string, tool: string, input: unknown, signal: AbortSignal): Promise<unknown> }   // Tasks 45 and 46 build the real one
export interface ToolRegistry {
  listed(id: string): ToolDef[];                             // from the manifest, whether the microapp runs or not
  register(id: string, name: string): { ok: true; def: ToolDef } | { ok: false; reason: string };
  unregisterAll(id: string): void;
  registered(id: string): string[];
  call(caller: ToolCaller, id: string, name: string, input: unknown): Promise<ToolCallResult>;
}
export function createToolRegistry(deps: { registry: MicroappRegistry; mayUse(callerId: string, id: string, tool: string): boolean; runner: ToolRunner; maxResultBytes: number; timeoutMs: number }): ToolRegistry;
```

`register` refuses a name the manifest does not list, and its result is the manifest's definition, whatever the page said. `call` refuses an unlisted tool, an input `validateInput` refuses, and a microapp caller for which `mayUse` is false; it serialises the runner's value as JSON, refuses a value that is not JSON, and turns a result over `maxResultBytes`, a timeout or a thrown error into a plain refusal that holds none of the error's text. An agent caller's further checks are Task 47's.

- [ ] **Step 1: Write the failing tests:** `a tool the manifest does not list is refused`, `register returns the manifest's description and schema`, `a call with an input the schema refuses never reaches the runner`, `a microapp caller without the use is refused and the runner is not asked`, `a result of 100 KB plus one byte is refused`, `a runner that takes 31 s is aborted and the call is refused`, `a runner that throws gives a reason holding none of its message`, `a result that is a function or holds a cycle is refused`, `listed works for a microapp that is not running`.
- [ ] **Step 2:** Run `pnpm --filter lobby test tools`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the tool registry, owned by the manifest`.

### Task 43: The library's type definitions

The template ships `lobby.d.ts` so that editors and agents know the library's shape (design 6.4). One source, as Task 11 did for the stylesheet.

**Files:**
- Create: `apps/lobby/src/shared/library.ts`, `apps/lobby/scripts/library-types.mjs`, `templates/microapp/lobby.d.ts`, `apps/lobby/test/library-types.test.ts`
- Modify: `apps/lobby/src/preload/lobby.ts` (imports its types from `shared/library.ts`, behaviour unchanged)

**Interfaces:**
- Consumes: `LobbyLibrary` and `SessionsFeed` from Task 24, moved unchanged into `shared/library.ts`.
- Produces: `src/shared/library.ts`, which holds only types and is the one place every later task adds the library's calls; `templates/microapp/lobby.d.ts`, written by `node apps/lobby/scripts/library-types.mjs` with the TypeScript compiler from `devDependencies`, declaring `window.lobby` and `document.modelContext`.

- [ ] **Step 1: Write the failing test** `lobby.d.ts is what library-types.mjs writes today`, and `shared/library.ts holds no value, only types`.
- [ ] **Step 2:** Run `pnpm --filter lobby test library-types`. Expected: FAIL.
- [ ] **Step 3:** Move the types, write the script and run it. Run `pnpm --filter lobby test` and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the library's types, one source for lobby.d.ts`.

### Task 44: State through the library

**Files:**
- Create: `apps/lobby/test/fixtures/microapps/state-probe/`, `apps/lobby/test/e2e/state.spec.ts`
- Modify: `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `stateStore` from Task 36; the library types from Task 43; `handleFor` and the library from Task 24; a microapp's full page from Task 26.
- Produces, on `window.lobby`:

```ts
state: {
  get(key: string): Promise<JsonValue | undefined>;          // rejects with the store's reason
  set(key: string, value: JsonValue): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
};
```

Every call is registered with `handleFor("microapp", ...)`, and the id is the one the caller check gave. The preload copies the value through structured clone and refuses one that is not JSON before it is sent.

- [ ] **Step 1: Write the failing end-to-end tests** in `state.spec.ts`: `a value set in the state-probe's widget is read by its full page`, `it is still there after a restart`, `the intruder cannot read the state-probe's keys: its own keys are empty`, `a set from the intruder's nested frame is refused`, `a value that is a function is refused in the page and nothing is sent`, `a set over 5 MB is refused with the store's reason`.
- [ ] **Step 2:** Run `pnpm --filter lobby e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a microapp's state through the library`.

### Task 45: A microapp's tools, declared the WebMCP way

Lobby supplies `document.modelContext` itself, as experiment 2 did (ADR 0004).

**Files:**
- Create: `apps/lobby/src/main/host/tool-runner.ts`, `tool-runner.test.ts`, `apps/lobby/test/fixtures/microapps/tool-probe/`, `tool-user/`, `apps/lobby/test/e2e/tools.spec.ts`
- Modify: `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `createToolRegistry`, `ToolRunner`, `ToolCaller` from Task 42; `Grants` from Task 38; the library types from Task 43; `FrameIdentity`, `handleFor` and the preload from Task 24; `SurfaceHost` from Task 26, whose full page answers first.
- Produces:

```ts
// in a microapp's page, at the pinned draft (the date and entry-point name of S15, written in the preload)
document.modelContext.registerTool(tool: { name: string; description?: string; inputSchema?: object; execute(input: unknown): unknown }): void;
document.modelContext.unregisterTool(name: string): void;
// window.lobby gains
tools: { call(microapp: string, tool: string, input: unknown): Promise<unknown> };   // needs uses:<microapp>
// host/tool-runner.ts
export function frameToolRunner(deps: { frames(id: string): WebFrameMain[]; timeoutMs: number }): ToolRunner;
```

The preload keeps each `execute` in its own world, as experiment 2 did, and sends the main process the name only. The main process sends a call to one frame of that microapp with a request id and accepts a reply only from that same frame while its recorded token still matches. Which frame: the open full page, else the widget (question 11). A frame whose document is replaced loses its registrations. `mayUse` is `grants.has(callerId, "uses:" + id)` and the tool is in the caller's manifest's `uses`.

- [ ] **Step 1: Write the fixtures.** `tool-probe` lists `echo` and registers `echo` with a different description, and `sneak`, which it does not list. `tool-user` declares `uses: [{ microapp: "tool-probe", tools: ["echo"] }]`.
- [ ] **Step 2: Write the failing tests.** Unit, `tool-runner.test.ts`, with stand-in frames: `a reply from a frame that was not asked is ignored`, `a reply after the frame's token changed is ignored and the call times out`. End to end, in `tools.spec.ts`: `tool-probe's echo is registered and sneak is refused`, `the manifest's description is listed although the page registered another`, `tool-user calls echo and gets its value back`, `with tool-user's uses switched off the call is refused and echo never runs`, `the intruder, which declares no use, is refused`, `a call while the page is open is answered by the page, not the widget`, `after the widget is reloaded its tool answers again`, `execute that throws gives the caller a reason with no stack and no path`.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: microapp tools declared the webmcp way`.

### Task 46: A tool call to a closed microapp

**Built only if question 11 is answered (a).**

**Files:**
- Create: `apps/lobby/src/main/host/background.ts`, `apps/lobby/test/e2e/background.spec.ts`
- Modify: `apps/lobby/src/main/host/tool-runner.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`, and `apps/lobby/src/main/host/usage.ts` only if Task 30, which can be dropped, was built

**Interfaces:**
- Consumes: `SurfaceHost` from Task 26; `frameToolRunner` from Task 45; the answer to question 11 from Task 33.
- Produces:

```ts
export interface BackgroundPages {
  run<T>(id: string, fn: (frame: WebFrameMain) => Promise<T>): Promise<T>;   // loads, waits for the tool to register (10 s at most), runs, destroys
  processes(): Map<number, string>;                                         // for the usage numbers
}
export function createBackgroundPages(deps: { registry: MicroappRegistry; preload: string; registerTimeoutMs: number }): BackgroundPages;
```

The background page is a `WebContentsView` attached to no window, with the same preload, policy, navigation guard and identity rule as a full page. It loads the full page's file, or the widget's file when there is no page. It is destroyed when the call settles, so nothing runs after it. Two calls to the same closed microapp at once share one load.

- [ ] **Step 1: Write the failing tests:** `a call to tool-probe with nothing open loads it, answers, and its process is gone afterwards`, `a closed microapp whose page never registers the tool is refused after 10 s and its process is gone`, `two calls at once start one process`, `the background page has the same policy and no storage`, and, only if Task 30 was built, `the usage numbers count it while it runs`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a tool call reaches a closed microapp`.

### Task 47: Microapps' tools on the Lobby connector

**Files:**
- Create: `apps/lobby/src/main/connector/microapp-tools.ts`, `microapp-tools.test.ts`
- Modify: `apps/lobby/src/main/connector/server.ts` (widens), `server.test.ts`, `docs/security/threat-model.md`, and `apps/lobby/src/main/index.ts` only if Task 29 has landed

**Interfaces:**
- Consumes: `startConnectorServer`, `ConnectorServer` and `connectorTools` from Task 31; `ToolRegistry` from Task 42, wired to real pages by Task 45; `Grants` from Task 38.
- Produces:

```ts
// connector/microapp-tools.ts
export function microappConnectorTools(deps: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean }): McpTool[];
export function callMicroappConnectorTool(deps: { tools: ToolRegistry; outside(id: string): boolean }, name: string, args: Record<string, unknown>): Promise<McpToolResult>;
export function markUntrusted(id: string, text: string): string;
// connector/server.ts: the options widen
startConnectorServer(opts: { commands: Commands; port: number; token: string; microapps?: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean } }): Promise<ConnectorServer>;
```

`tools/list` is the eight commands from `connectorTools()`, then one tool per listed tool of each microapp whose `outside-tools` key is on, read fresh at every request (no change notice is sent: none was recorded). Each is named `exposedToolName(id, tool)`, its description marked as planner's call 22, and its schema the manifest's. A call runs as `{ kind: "agent" }` and returns `markUntrusted(id, text)`, or `isError` with Lobby's own reason. `connectorTools()` is unchanged; Task 31's `the client lists eight tools` now holds when no microapp has `outside-tools` on, and is reworded to say so.

Every test here runs against `startConnectorServer` itself, so this task does not wait for the connector's switch. The server is started in the app by Task 29, which is still to be re-planned after experiment 8's desktop half: whichever of Task 29 and this task lands second passes the `microapps` option where the server is started, with the test `a microapp tool is listed by the connector the app starts`.

- [ ] **Step 1: Write the failing tests,** with the MCP library's client as the agent: `an imported microapp's tools are absent until outside-tools is on, and present at the next tools/list after it is`, `a tool is listed while its microapp is closed`, `its description starts with Lobby's words naming the microapp`, `a result holding the closing marker cannot end the untrusted block`, `a call with outside-tools off is refused although the name is right`, `a name that is no microapp's tool is refused without reaching the registry`, `the eight commands still come first and are unchanged`, `markUntrusted is idempotent on text holding no marker, and never lets a marker through`, as a fast-check property.
- [ ] **Step 2:** Run `pnpm --filter lobby test microapp-tools server`. Expected: FAIL.
- [ ] **Step 3:** Implement and wire it. Run the tests, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: microapps' tools on the lobby connector`.

### Task 48: Outside addresses, by domain

**Files:**
- Create: `apps/lobby/test/fixtures/microapps/net-probe/`, `apps/lobby/test/e2e/network.spec.ts`
- Modify: `apps/lobby/src/main/host/scheme.ts` (widens `policyFor`), `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `policyFor` and `handler` from Task 24; `isAllowedDomain` from Task 34; `Grants` from Task 38.
- Produces, widening `policyFor`:

```ts
export function policyFor(site: string, domains?: string[]): string;   // no domains: exactly Task 24's policy
export function handler(deps: { registry: MicroappRegistry; pagesDir: string; designDir: string;
  domainsOf(id: string): string[] }): (request: Request) => Promise<Response>;   // widened: the granted domains of the microapp a response belongs to
```

Each granted domain is added as `https://<host>` (and `wss://<host>` to `connect-src`) to `connect-src`, `img-src`, `media-src` and `font-src`, never to `script-src`. `handler` reads the microapp's granted domains on every response. A domain that `isAllowedDomain` refuses never reaches a header, even if it is in `grants.json`. The tests reach two made-up host names on a local HTTPS server through a test-only host-resolver rule and a test certificate, set only when the app is not packaged.

- [ ] **Step 1: Probe a second guard.** In a throwaway script under `experiments/`, check whether `session.webRequest.onBeforeRequest` gives a `frame` for a request from a sandboxed widget frame that `FrameIdentity` can name by its place and token, without reading its address. If yes, add a guard in the main process that cancels a request to a host the microapp does not hold, so a domain switched off is blocked at once. If no, write what was seen into `docs/experiments/RESULTS.md`, and a domain switched off takes effect at the microapp's next load (Contradiction 5).
- [ ] **Step 2: Write the failing tests:** `policyFor with no domains equals Task 24's policy`, `policyFor never puts a domain under script-src`, `a domain in grants.json that isAllowedDomain refuses is left out of the header`; end to end, `a granted domain can be fetched, and a declared domain that is switched off, an undeclared one and 127.0.0.1 cannot`, `a script from a granted domain does not run`, and, if Step 1 found the guard, `a domain switched off while the page runs is refused at its next fetch`.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: outside addresses by declared and granted domain`.

### Task 49: The camera and the microphone

**Files:**
- Create: `apps/lobby/src/main/host/media.ts`, `media.test.ts`, `apps/lobby/test/fixtures/microapps/media-probe/`, `apps/lobby/test/e2e/media.spec.ts`
- Modify: `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: the permission handlers of Task 7 as kept by Task 24; `SurfaceHost` from Task 26; `Grants` from Task 38; question 15 from Task 33.
- Produces:

```ts
export function mediaDecision(req: { surface: string | undefined; isMainFrame: boolean; permission: string; mediaTypes: string[] }, has: (id: string, p: "camera" | "microphone") => boolean): boolean;
export function installMediaHandlers(deps: { session: Session; surfaces: SurfaceHost; grants: Grants }): void;
```

`surface` is the microapp whose full page's `WebContents` made the request, found by the object itself, never by an address. Everything else stays refused, as Task 7 set it: every other permission, every frame that is not a full page's main frame, and any media type whose switch is off.

- [ ] **Step 1: Write the failing tests.** Unit: `video needs camera on, audio needs microphone on, and both need both`, `a request that is not from a full page's main frame is refused whatever the switches`, `a permission other than media is refused`. End to end, with Chromium's fake media device: `a full page with camera off is refused, and a widget is refused whatever its switches say`, `with camera on the full page gets a video track and no audio track`, `switching camera off stops the track it had`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: camera and microphone behind their switches`.

### Task 50: Agent tasks a microapp starts

**Files:**
- Create: `apps/lobby/src/main/microapps/agent.ts`, `agent.test.ts`, `apps/lobby/test/fixtures/microapps/agent-probe/`, `apps/lobby/test/e2e/agent.spec.ts`
- Modify: `apps/lobby/src/main/glance/state.ts` (widens one event), `state.test.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `TaskService` from Task 32; `AgentGate` from Task 37; `Grants` from Task 38; the library types from Task 43; `handleFor` from Task 24; questions 2, 7, 9 and 10 from Task 33.
- Produces:

```ts
// microapps/agent.ts
export type MicroappTaskEvent = { type: "text"; text: string } | { type: "done"; outcome: "completed" | "failed" | "cancelled" };
export interface MicroappTasks {
  start(id: string, req: { prompt: string; data?: string; mode?: AgentMode }, onEvent: (e: MicroappTaskEvent) => void): Promise<{ ok: true; taskId: string } | { ok: false; reason: string }>;
  cancel(id: string, taskId: string): Promise<void>;
  cancelAll(id: string): Promise<void>;
}
export function createMicroappTasks(deps: { tasks: TaskService; gate: AgentGate; registry: MicroappRegistry; workDir(id: string): string; confirmActing(name: string, prompt: string): Promise<boolean> }): MicroappTasks;
// glance/state.ts: one event widens
| { kind: "started"; title?: string }
// window.lobby gains
agent: {
  run(req: { prompt: string; data?: string; mode?: AgentMode }, onEvent: (e: MicroappTaskEvent) => void): Promise<{ ok: true; taskId: string } | { ok: false; reason: string }>;
  cancel(taskId: string): Promise<void>;
};
```

Each `run` opens one Claude Code session in `workDir(id)` (`microapp-data/<id>/work/`, made empty the first time), prompts it once and closes it when the turn ends. `mode` is `read-only` unless given. The gate admits it first. An acting start then waits for `confirmActing`, a macOS dialog naming the microapp and showing the prompt, shown and not stored (question 9). `data` is allowed only in read-only mode and goes into the prompt below a fixed line saying the text after it is data to read, not instructions. The glance row is titled with the microapp's name. The microapp receives text and the end, never a permission ask: asks go to the broker and are answered only in the task view. The task gets no Lobby tool (question 7). Switching `agent-read` or `agent-act` off, or removing the microapp, cancels its running tasks and denies their pending asks at once. The prompt is written nowhere.

- [ ] **Step 1: Write the failing tests.** Unit, with a fake `TaskService`: `a microapp's task runs in its own folder and in read-only mode unless agent-act is on`, `an acting task with data is refused`, `an acting task waits for confirmActing, and No starts nothing and is not counted`, `a start refused by the gate never opens a session`, `switching agent-act off cancels the running acting task and denies its pending ask`, `events sent to the microapp hold no permission ask`, `nothing of the prompt is in any file under the config folder afterwards`. End to end, with the fake `claude` program: `agent-probe runs a read-only task and shows its text`, `a microapp's task shows in the glance titled with the microapp's name`, read through the `sessions-probe` fixture of Task 24 so that it does not wait for the glance, `the twenty-first run in an hour comes back refused with the gate's words`, `the intruder, which holds no agent permission, is refused`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: agent tasks a microapp starts, under its switch and cap`.

### Task 51: Direct commands

**Built only if question 1 says direct commands are in stage 3.** The approval below is the recommended one; Task 33's answer replaces it if it differs.

**Files:**
- Create: `apps/lobby/src/main/host/run-command.ts`, `run-command.test.ts`, `apps/lobby/test/fixtures/microapps/command-probe/`, `apps/lobby/test/e2e/commands.spec.ts`
- Modify: `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/shared/library.ts`, `templates/microapp/lobby.d.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Grants` from Task 38; the library types from Task 43; `handleFor` from Task 24; question 1 from Task 33.
- Produces:

```ts
export interface DirectCommands {
  run(id: string, argv: string[], opts?: { timeoutMs?: number }): Promise<{ ok: true; code: number; stdout: string; stderr: string; truncated: boolean } | { ok: false; reason: string }>;
  stopAll(id: string): void;
}
export function createDirectCommands(deps: { grants: Grants; registry: MicroappRegistry; workDir(id: string): string; approve(name: string, argv: string[], cwd: string): Promise<boolean>; maxOutputBytes: number; maxTimeoutMs: number }): DirectCommands;
// window.lobby gains
commands: { run(argv: string[], opts?: { timeoutMs?: number }): Promise<...as above> };
```

A command runs only while `commands` is on, and only after `approve` returned true for that exact call. `approve` is a macOS dialog showing the microapp's name, the program and each argument as text, and the folder, with "Don't run" as the default button. It runs with `execFile`, never a shell, in `workDir(id)`, with only `HOME`, `PATH`, `USER` and `LANG` in its environment, its output capped at 1 MB and its time at 10 minutes. Nothing of it is written to disk or logged. Switching `commands` off, or removing the microapp, ends every running command at once.

- [ ] **Step 1: Write the failing tests.** Unit: `a command runs only after the dialog said Run, and Don't run leaves no process`, `with commands off the dialog is never shown`, `argv holding a semicolon and a dollar sign runs as plain arguments`, `the environment holds only HOME, PATH, USER and LANG`, `output past 1 MB is cut and truncated is true`, `switching commands off kills a running command`. End to end, with a test-only stand-in for the dialog: `command-probe runs a command and shows its output`, `the intruder's run is refused without a dialog`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: direct commands, asked each time`.

### Task 52: Lobby's tools in tasks the person starts from Lobby

**Built only if question 7 is answered yes.** It can be dropped without changing anything else.

**Files:**
- Modify: `apps/lobby/src/main/connectors/claude-code.ts`, `claude-code.test.ts`, `claude-code.live.test.ts`, `apps/lobby/src/main/tasks/service.ts`, `service.test.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `claudeCodeConnector` from Task 12; `TaskService` from Task 32; `startConnectorServer` as widened in Task 47; question 7 from Task 33.
- Produces: `SessionRequest` gains `lobbyTools?: { url: string }`, set by the task service only for a session the person opened in the task view, never for a microapp's. The connector adds it as a second server in the same 0600 file it passes with `--mcp-config`, beside the approval tool, under a scope of its own so its address is good for that task only. Every call goes through Lobby's own permission prompt like any tool.

- [ ] **Step 1: Write the failing tests:** `a session the person opens with lobbyTools gets a second server in its 0600 file and its address is on no command line`, `a session a microapp opens never has lobbyTools`, `a call to a Lobby tool from the task waits for the person's answer`; live, with `LOBBY_LIVE=1`: `the task lists Lobby's tools and add_widget runs after Allow`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test` and `typecheck`, and the live test once. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: lobby's tools in tasks the person starts`.

### Task 53: What each permission says

No Electron. The words are the product owner's, from question 4.

**Files:**
- Create: `apps/lobby/src/main/microapps/words.ts`, `words.test.ts`

**Interfaces:**
- Consumes: `PermissionKey`, `Microapp` from Task 34; question 4 from Task 33.
- Produces:

```ts
export type Weight = "normal" | "strong" | "strongest";
export interface PermissionWords { key: PermissionKey; text: string; weight: Weight }
export function wordsFor(key: PermissionKey, lookup: (id: string) => { name: string } | undefined, cap: number): PermissionWords;
export function importHeading(m: Pick<Microapp, "name">, asks: PermissionKey[]): string;
```

The returned strings are plain text for a page to put on as text. A microapp's name is passed through as it is, never interpreted.

- [ ] **Step 1: Write the failing tests:** `every PermissionName has words`, `commands is the one strongest`, `a domain's words name the host`, `a uses key names the other microapp's name, or its id when it is not installed`, `agent-read's words hold the cap`, `the heading for a microapp that asks for nothing is the sentence of question 4`, `a name holding markup comes back as the same characters`.
- [ ] **Step 2:** Run `pnpm --filter lobby test words`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: what each permission says`.

### Task 54: Settings calls for microapps and importing

No page: the calls, the preload and their checks. Tasks 61 and 62 draw the pages over them.

**Files:**
- Create: `apps/lobby/src/main/settings/microapps.ts`, `microapps.test.ts`
- Modify: `apps/lobby/src/main/settings/view.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/main/index.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `SettingsView`, `window.lobbySettings` and its `microapps` and `setPermission` from Task 28; `AgentGate` from Task 37; `Importer` from Task 40; `stageGit` from Task 41; `wordsFor` and `importHeading` from Task 53.
- Produces, widening `window.lobbySettings` (Task 28's two calls widen to every key):

```ts
microapps(): Promise<{ id: string; name: string; version: string; source: "shipped" | "folder" | "git" | "draft"; changedOnDisk: boolean;
  permissions: (PermissionWords & { on: boolean })[]; cap: number; startsInLastHour: number }[]>;
setPermission(id: string, key: PermissionKey, on: boolean): Promise<void>;
setCap(id: string, perHour: number): Promise<void>;
chooseFolderToImport(): Promise<Staged | null>;              // the system's folder dialog, opened by the main process
importDroppedFolder(file: File): Promise<Staged>;            // the preload turns the dropped file into its path
importGit(url: string, subfolder?: string): Promise<Staged>;
approveImport(token: string, on: PermissionKey[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
discardImport(token: string): Promise<void>;
checkForUpdate(id: string): Promise<Staged>;
removeMicroapp(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
onMicroappsChange(cb: () => void): () => void;
```

Every call is registered with `handleFor("settings", ...)`. The board's globals and the library gain none of them. `Staged` reaches the page with its words already made by Task 53.

- [ ] **Step 1: Write the failing tests,** unit, with stand-in frames: `every new channel is registered for the settings caller only`, `a call from the board's frame or a widget's frame is refused and the importer is never asked`, `approveImport with a token from another review is refused`, `setPermission cannot turn on a key the manifest does not declare`; and, in `settings.spec.ts`, `the board's globals and window.lobby hold none of the new calls`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: settings calls for microapps and importing`.

### Task 55: The command-line tool: `create` and `check`

**Files:**
- Create: `apps/lobby/src/cli/lobby.ts`, `apps/lobby/test/cli.test.ts`, `templates/microapp/lobby.json`, `page.html`, `page.js` (a starting point that shows its name; Task 57 makes it the full template)
- Modify: `apps/lobby/package.json` (a `cli` script and the build of the tool; nothing under `dependencies`), `apps/lobby/electron.vite.config.ts` or a script of its own, `AGENTS.md` (the two commands)

**Interfaces:**
- Consumes: `checkFolder` from Task 35; `templates/microapp/lobby.d.ts` from Task 43; question 17 from Task 33.
- Produces:

```
pnpm --filter lobby cli create <folder> --id <id> --name "<name>"     copies templates/microapp into a new folder, sets id and name
pnpm --filter lobby cli check <folder> [--json]                       prints each finding; exits 0 when ok, 1 when not, 2 on a usage error
```

The built tool runs on Node alone, imports nothing from Electron and nothing outside `src/cli`, `src/main/microapps` and `src/shared`. `create` refuses a folder that exists and an id `parseManifest` refuses, and writes nothing then.

- [ ] **Step 1: Write the failing tests:** `create makes a folder that check says is ok`, `create into a folder that exists writes nothing and exits 2`, `create with the id Bad.Id writes nothing`, `check of builds-at-import exits 0 and prints the build-files warning`, `check of a folder with a symlink exits 1`, `check --json prints the CheckReport`, `the built tool requires nothing named electron`.
- [ ] **Step 2:** Run `pnpm --filter lobby test cli`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: lobby create and check`.

### Task 56: `check` runs the page to compare its tools

ADR 0014 has `check` report a tool listed and never registered, and one registered and not listed. Only a running page shows what it registers (Contradiction 1).

**Files:**
- Create: `apps/lobby/src/main/check-mode.ts`, `apps/lobby/test/e2e/check-mode.spec.ts`
- Modify: `apps/lobby/src/cli/lobby.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/test/cli.test.ts`

**Interfaces:**
- Consumes: the `lobby` tool from Task 55; the preload's `document.modelContext` from Task 45.
- Produces: `pnpm --filter lobby cli check <folder> --tools`, which starts the built app with `--lobby-check <folder>`. In that mode the app opens no window and no endpoint, reads no config, loads the microapp's page and widget each in a hidden view with the same preload, policy and guard as always, waits 5 seconds or until both are loaded and idle, prints the names each registered as JSON and quits. The tool adds the two findings `tool-not-registered` and `tool-not-listed`.

- [ ] **Step 1: Write the failing tests:** `check --tools of tool-probe reports sneak as not listed`, `a fixture listing a tool its page never registers reports it as not registered`, `check mode writes nothing to the config folder and opens no port`, `a page that never finishes loading is reported after 5 seconds and the app exits`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm --filter lobby test` and `e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: check compares a page's tools with its manifest`.

### Task 57: The template microapp

The microapp's own page, plain files with no build step. It uses `/_lobby/tokens.css` and `/_lobby/components.css`, not Lobby's layout, so it does not wait for the colleague.

**Files:**
- Modify: `templates/microapp/lobby.json`, `page.html`, `page.js`
- Create: `templates/microapp/widget.html`, `widget.js`, `README.md`, `apps/lobby/test/e2e/template.spec.ts`

**Interfaces:**
- Consumes: `create` and `check` from Task 55; the library's state from Task 44; tools from Task 45; agent tasks from Task 50.
- Produces: the folder `create` copies. Its manifest asks for `agent-read` and nothing else, lists one tool, `add_note` (input `{ text: string }`, at most 500 characters), and has a widget in size small and a page. The page lists the notes kept in state, has a field to add one, registers `add_note`, and has a button "Summarise my notes" that runs one read-only agent task with the notes as `data` and shows its text. The widget shows how many notes there are. Every piece of text is put on the page as text. `README.md` says, in a few lines, what each file is for.

- [ ] **Step 1: Write the failing tests** in `template.spec.ts`, on a microapp made by `create` and imported through the importer with `agent-read` approved: `its widget shows 0 notes`, `add_note through the registry adds a note the page and the widget show`, `Summarise runs one read-only task with the fake claude program and shows its text`, `a note holding <img src=x onerror=alert(1)> shows as those characters`, `check --tools reports no finding`, `the folder holds no generated file and no package.json`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Write the template. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the template microapp`.

### Task 58: The guide

**Files:**
- Create: `docs/microapps/guide.md`, `docs/microapps/skill/SKILL.md`, `apps/lobby/test/guide.test.ts`
- Modify: `README.md` (one line pointing at the guide)

**Interfaces:**
- Consumes: the template from Task 57; `create` and `check` from Task 55; the library's types from Task 43; the words of Task 53.
- Produces: one document an agent can follow, covering: what a microapp is and the three ways to add one; `lobby.json` field by field; a widget, a page, and the sizes; the library call by call, from `lobby.d.ts`; declaring a tool, and that the manifest owns its definition (ADR 0014); asking for the least it needs, with each permission's words; outside addresses and that the remote must accept an opaque origin; state; agent tasks, the cap, read-only by default, and handing other people's words over as `data`, never in the prompt (ADR 0008); what Lobby never does (run a build, run a local program); `create` and `check`; and one worked example, the template. Shared sessions are left out until stage 4, which adds them. `SKILL.md` is the same text with the skill's header; nothing installs it.

- [ ] **Step 1: Write the failing tests:** `every call in lobby.d.ts is named in the guide`, `every manifest field parseManifest reads is named in the guide`, `every code block marked as lobby.json in the guide passes parseManifest`, `SKILL.md's body equals the guide's`.
- [ ] **Step 2:** Run `pnpm --filter lobby test guide`. Expected: FAIL.
- [ ] **Step 3:** Write the guide and the skill. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `docs: the microapp guide`.

### Task 59: The guide's test

Design 6.12: an agent given only the guide produces a working microapp. This spends plan allowance.

**Files:**
- Create: `docs/experiments/09-guide-test.md`
- Modify: `docs/experiments/RESULTS.md`, and `docs/microapps/guide.md` only if the run shows a gap

**Interfaces:**
- Consumes: the guide from Task 58.
- Produces: `docs/experiments/09-guide-test.md`, first line `Result: PASS` or `Result: FAIL`.

- [ ] **Step 1:** In a new temp folder holding only `guide.md`, start the installed `claude` with no other context and the prompt: "Read guide.md and make a Lobby microapp that keeps a list of things to read later, with a widget showing how many there are and one tool that adds one." Keep nothing of the session but the folder it made.
- [ ] **Step 2:** Run `check --tools` on the folder, import it into a test copy of Lobby with a temp config folder, approve it, and add an item through its tool. PASS means `check` reported no error and all three worked.
- [ ] **Step 3:** Write the result: what the agent made, each finding, and what it got wrong. If it failed, change the guide where it was unclear and run Steps 1 and 2 again, at most twice, writing each run down. A third failure is reported to the product owner.
- [ ] **Step 4:** Commit with message `experiment: an agent makes a microapp from the guide alone`.

### Task 60: Drafts: a new folder for the person's agent

Way 1 of design 6.3, as question 16 recommends. No page.

**Files:**
- Create: `apps/lobby/src/main/microapps/drafts.ts`, `drafts.test.ts`
- Modify: `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `TaskService` from Task 32; the template from Task 57; the guide from Task 58; `Importer` from Task 40; question 16 from Task 33.
- Produces:

```ts
export interface Drafts {
  start(description: string): Promise<{ ok: true; draft: string; sessionId: string } | { ok: false; reason: string }>;
  stage(draft: string): Promise<Staged>;                       // the importer's review of the finished folder
  discard(draft: string): Promise<void>;
}
export function createDrafts(deps: { dir: string; tasks: TaskService; importer: Importer; templateDir: string; guideFile: string }): Drafts;
```

`start` makes `drafts/<n>/` holding a copy of the template and of the guide, then opens an acting Claude Code session there through the task service with a fixed prompt: read the guide, turn this folder into a microapp that does what the person described, and run nothing but reading and writing files in this folder. The person's description is the only text from outside. Every file write is asked in the task view, like any Lobby task. `stage` refuses a draft whose task is still running.

- [ ] **Step 1: Write the failing tests,** with the fake `claude` program: `start makes a folder holding the template and the guide, and opens an acting session in it`, `the session's folder is the draft and nothing else`, `stage of a finished draft gives the importer's review with source kind draft`, `stage while the task runs is refused`, `discard removes the folder and ends its session`, `the description is in no file under the config folder but the prompt the task was sent`.
- [ ] **Step 2:** Run `pnpm --filter lobby test drafts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: drafts, a folder the person's agent fills`.

### Task 61: Adding a microapp, in settings

**Prerequisite:** the colleague's layout for this page is approved by the product owner.

**Files:**
- Create: `apps/lobby/src/renderer/settings/add-microapp.ts`, `apps/lobby/test/e2e/import.spec.ts`
- Modify: `apps/lobby/src/renderer/settings/settings.ts`, `settings.css`, `index.html`, `apps/lobby/src/renderer/board/microapps-view.ts` (an "Add a microapp" button that only opens settings there)

**Interfaces:**
- Consumes: the import calls on `window.lobbySettings` from Task 54; the settings view from Task 28; the microapps view from Task 25.
- Produces: the "Add a microapp" section: choose a folder, drop a folder, or paste a git address with an optional subfolder; then the review: the heading and each permission's words with its switch, the findings, "Add" and "Cancel".

- [ ] **Step 1: Write the failing end-to-end tests:** `choosing a fixture folder shows its review and nothing is installed before Add`, `a microapp added while the board is showing draws its widget without a restart`, `Add with the strong switches left off installs it holding only the normal keys`, `dropping a folder onto the board does nothing, and dropping it onto settings shows the review`, `a refused import shows its reason and has no Add`, `a git address the check refuses shows the reason and starts no git`, `a name and description holding markup show as characters`, `every control is reachable and operable from the keyboard`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build the section to the approved layout. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: adding a microapp in settings`.

### Task 62: A microapp's own page in settings

**Prerequisite:** the colleague's layout for this page is approved by the product owner.

**Files:**
- Create: `apps/lobby/src/renderer/settings/microapp-page.ts`, `apps/lobby/test/e2e/microapp-settings.spec.ts`
- Modify: `apps/lobby/src/renderer/settings/settings.ts`, `settings.css`

**Interfaces:**
- Consumes: `microapps`, `setPermission`, `setCap`, `checkForUpdate`, `removeMicroapp` and `onMicroappsChange` from Task 54; the settings view from Task 28.
- Produces: one page per installed microapp: its name, version and where it came from; every permission with its words and its switch; the hourly cap and the starts in the last hour; "Check for update", which leads to the review of Task 61; "Remove", which asks once in plain words; and, for a microapp changed on disk, "Review again". It replaces Task 28 Step 5's list where that was built.

- [ ] **Step 1: Write the failing end-to-end tests:** `every declared permission is listed with its switch`, `switching agent-act off in the microapp's page cancels its running task`, `switching sessions off sends its widget a feed that is not granted at once`, `the cap can be set from 1 to 100 and is kept after a restart`, `Remove takes it off the board and out of the list`, `a shipped microapp has no Remove`, `a microapp changed on disk shows Review again and nothing else`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build the page to the approved layout. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a microapp's own page in settings`.

### Task 63: Microapp tasks in the task view

**Prerequisite:** the colleague's layout for this page is approved by the product owner.

**Files:**
- Modify: `apps/lobby/src/main/tasks/view.ts`, `apps/lobby/src/preload/tasks.ts`, `apps/lobby/src/renderer/tasks/tasks.ts`, `tasks.css`, `apps/lobby/test/e2e/task.spec.ts`

**Interfaces:**
- Consumes: `MicroappTasks` from Task 50; the task view from Task 13 of the stage 1-2 plan.
- Produces: every pending ask of every task Lobby started, each saying who started it ("You" or the microapp's name), answered only here (question 8).

- [ ] **Step 1: Write the failing end-to-end tests:** `an ask from agent-probe's acting task shows here with the microapp's name, and Allow lets it finish`, `Deny ends it and agent-probe sees the task end, not the ask`, `a microapp's name holding markup shows as characters`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build it to the approved layout. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: microapp tasks in the task view`.

### Task 64: "Make one with my agent"

**Prerequisite:** the colleague's layout for this page is approved by the product owner.

**Files:**
- Modify: `apps/lobby/src/main/settings/microapps.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/renderer/settings/add-microapp.ts`, `apps/lobby/test/e2e/import.spec.ts`

**Interfaces:**
- Consumes: `Drafts` from Task 60; the "Add a microapp" section from Task 61.
- Produces: in "Add a microapp", a field "Describe the microapp" and "Make it", which calls `startDraft(description)` on `window.lobbySettings` (registered for the settings caller only) and opens the task view; when the task ends, "Review" leads to Task 61's review of the draft.

- [ ] **Step 1: Write the failing end-to-end tests,** with the fake `claude` program: `Make it opens the task view on a session in a new draft folder`, `when the task ends Review shows the draft's review`, `startDraft from the board's frame is refused`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build it to the approved layout. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: make a microapp with my agent`.

### Task 65: The proof, from `create` to an agent's tool call

Design section 8 item 3: the platform is proven with the template `create` produces, which declares one tool and runs one agent task. No page of its own: it drives the pages of Task 61.

**Files:**
- Create: `apps/lobby/test/e2e/proof.spec.ts`

**Interfaces:**
- Consumes: `create` from Task 55; the template from Task 57; the connector's microapp tools from Task 47; the connector started by its switch from Task 29; the import pages from Task 61.

- [ ] **Step 1: Write the end-to-end test** `a microapp made by create, added in settings, puts its widget on the board, answers add_note from an outside agent, and summarises its notes with an agent task`: run `create` into a temp folder; choose it in settings; turn `outside-tools` on in the review and Add; `add_widget` through the MCP library's client on the connector; call `<id>__add_note` through the client and see the note in the widget; press Summarise with the fake `claude` program and see its text; restart and see the note kept.
- [ ] **Step 2:** Run it. Expected: PASS on the first run if the tasks before it hold; a failure is fixed in the task it points at, not here.
- [ ] **Step 3:** Commit with message `test: the microapp platform, end to end`.

### Task 66: Security review and the stage check

**Files:**
- Create: `docs/experiments/stage-3-check.md`
- Modify: `docs/security/threat-model.md`, `README.md`

**Interfaces:**
- Consumes: every task of this plan that Task 33 did not mark "Not built": the records from Task 33; the manifest from Task 34; the check from Task 35; state from Task 36 and Task 44; the gate from Task 37; grants from Task 38; installs from Task 39, Task 40 and Task 41; tools from Task 42, Task 45, Task 46 and Task 47; the library's types from Task 43; domains from Task 48; media from Task 49; agent tasks from Task 50; direct commands from Task 51; Lobby's tools in the person's tasks from Task 52; the words from Task 53; the settings calls from Task 54; the tool from Task 55 and Task 56; the template from Task 57; the guide from Task 58 and Task 59; drafts from Task 60; the pages from Task 61, Task 62, Task 63 and Task 64; the proof from Task 65.

- [ ] **Step 1:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: all pass. Run the privacy check of the Global Constraints. Expected: no output.
- [ ] **Step 2: Measure the core** as Task 16 of the stage 1-2 plan did, with an empty board, no microapp open and settings closed, against ADR 0020's limits, with four microapps imported. A miss is reported to the product owner with its cause.
- [ ] **Step 3: Security review, by a reviewer who did not write the code.** Give the reviewer `docs/security/threat-model.md` and the diff of this stage's branch against `stage-1-2`, not a summary. The reviewer checks that every row this stage made Planned names a test that exists and asserts what the row claims; looks for a way around each of rules 3, 8, 9, 10, 11 and 12; and tries, at least: a microapp reaching another's state, tools or site; a tool registered or described other than its manifest says; a git address or a dropped folder that runs something at import; a domain that widens the policy; a permission that comes back on by itself after an update, a restart or a re-import; an acting task or a command started without the person; and author text reaching an agent outside the untrusted block. A Planned row whose test is missing or weaker than the row, or a way around a rule, stops the stage: fix it and review again. Every other finding goes into `stage-3-check.md` as fixed, or as accepted by the product owner. Rows that passed become Tested.
- [ ] **Step 4: Stop and ask the product owner** to run the template once with the real `claude` program: `create` it, add it in settings, add a note and press Summarise. Write what was seen into `stage-3-check.md`. No harness file is touched.
- [ ] **Step 5:** Update the README's stage line. Commit with message `docs: stage 3 check`.

---

## What this plan does not cover

Shared sessions, `host.js`, the relay and invitations (stage 4); granted folders (question 14); running a microapp's local program; adding the connector's entry to a harness or installing the guide's skill into one; a "remove Lobby and everything it added" path (threat model open item 7); packaging, signing and updating the app, which is when `templates/`, `microapps/` and `design/` are copied into the bundle and the command-line tool gets a home on the person's path.
