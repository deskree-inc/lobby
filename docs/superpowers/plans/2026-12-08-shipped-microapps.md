# Shipped microapps: Local servers and Footprint

> **Draft, 2026-12-08. The product owner answered its six decisions the same day** (below). Nothing here is built, and its tasks are not in `scripts/tracking/items.json` yet.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship two microapps with Lobby, in the repository's `microapps/` folder beside `calendar` and `glance` (the glance was taken out on 2026-12-09, [ADR 0051](../../adr/0051-no-session-glance-and-no-task-of-the-persons-own.md)): **Local servers**, which lists the dev servers running from the person's projects and starts and stops them, and **Footprint**, which measures how much disk space the person's projects and their caches take.

**Why a new permission:** a direct command (ADR 0024, 0034) cannot start a dev server. Lobby ends a command's whole process group when the command exits (`run-command.ts`, `endGroup`) and no command runs longer than 10 minutes, so a server started that way dies within seconds. That is the protection working as decided, and this plan does not weaken it. Instead Lobby itself learns to start and stop the servers named in a project's `.claude/launch.json`, behind a new permission, `servers`, and the processes are Lobby's to start, not the microapp's.

**Architecture:** The same three layers as stage 3. A pure service in the main process, `main/servers/`, with no Electron, tested under Vitest with recorded `lsof` and `ps` output and a fake server program on loopback. Host wiring that registers `servers` calls with `handleFor` and puts them on `window.lobby.servers`. Then the two microapps, plain HTML, CSS and JavaScript with no build step (ADR 0001), styled only with `--lobby-*` variables and Lobby's components. The service is adapted from the product owner's own IDE servers script, without the part that asks a model to name servers.

**Source material:** the IDE's servers script and its `ServerBoard` view (the product owner's other project, not in this repository; read, never imported), `apps/lobby/samples/microapps/footprint` (not in git), and the approved Footprint empty-state mockup, `docs/mockups/footprint-empty.html`.

## Global Constraints

Every Global Constraint of the stage 3 plan holds. These matter most here:

- **No runtime package** (ADR 0020). `lsof`, `ps` and `git` are the system's own programs, started with `execFile`, never through a shell.
- **No check treats a microapp specially.** `servers` is an ordinary permission any microapp may declare. Local servers gets nothing an imported microapp declaring `servers` would not.
- **Every capability is a declared permission with a switch** (ADR 0016), and the board page stays unprivileged (ADR 0019): a page never turns a switch on itself. The person turns one on in settings or, from this plan on, in Lobby's own dialog that a microapp can open on a click (Task 120).
- **Nothing private in anything committed.** Footprint's recorded measurement of the product owner's Mac never enters the repository. Fixtures use made-up projects under a made-up home folder.
- **Nothing polls** while no page or widget that needs it is open.
- **One page at a time** (the product owner's working rule). Each microapp's page is mocked and approved before it is built.

## Decisions

The product owner decided all six on 2026-12-08.

1. **What `servers` lets a microapp do.** List every process listening on a TCP port whose working folder is inside the home folder (not `~/Library`, not an app bundle); start a server named in a project's `.claude/launch.json`; stop a listed process and everything under it. It does not let a microapp run any other command, choose a program, or change a `launch.json`. Weight "strong", like seeing sessions, below "Run programs".
2. **Which projects it looks in: every project the person's connected agents worked in.** Lobby keeps one list of project folders: each folder a session of a connected harness ran in, as Lobby sees it through the hooks, and, when a harness is connected, the folders its past sessions ran in (for Claude Code, the working folder each session file records; nothing else in those files is read). Each folder counts as its git repository, with every worktree of it. The person picks nothing. Footprint measures the same list instead of `~/Desktop/Projects`. Running servers anywhere under the home folder are listed whether or not their folder is on the list.
3. **A server outlives Lobby.** It is the person's dev server; quitting Lobby leaves it running, and the person stops it from Lobby or a terminal. Lobby recognises it again on next launch from a file of the servers it started, in its own folder.
4. **Start and stop happen straight on the click,** with no dialog or second step. The only check is Lobby's own, unseen: the call is honoured only right after a real click or key press in that microapp's frame (as `openPage` and `showFolder` are), so a microapp cannot start or stop anything on its own.
5. **First run.** `servers` is off at first sight even for a shipped microapp, as `commands` is. Both microapps open on an empty state like the Footprint mockup that names the permission. Its button asks for it right there, in Lobby's own dialog, so the person never has to find it in settings (the product owner, 2026-12-08; Task 120).
6. **A taken port is asked in a dialog,** never in the list: "Port 8090 is taken. Docs in Docs site is using it right now. Run Search indexer on 8091 this time?", with Cancel, "Stop Docs and start this" (only when what holds the port is a server Lobby lists) and "Run on 8091". `launch.json` is never changed.

## Who runs what

| Task | Run by | Touches the real machine |
|---|---|---|
| 117 | Writer drafts, the product owner decides | No |
| 118 to 120b | Executor | No. Tests use temp folders, recorded output and a fake server on loopback |
| 121, 123 | A designer or the executor draws the mockup; the product owner approves it | No |
| 122, 124 | Executor | No |
| 125 | Executor, then the product owner opens both in Lobby once | Starts and stops one real dev server of the product owner's choosing |

## Tasks

### Task 117: The `servers` permission, decided

**Files:**
- Create: `docs/adr/0036-lobby-starts-and-stops-dev-servers.md`
- Modify: `docs/adr/README.md`, `docs/security/threat-model.md` (a new row: a microapp that starts or stops the person's servers)

- [ ] **Step 1:** Write the record from the answers to Decisions 1 to 6, saying the product owner decided it. Record the alternative turned down: commands that outlive their group, which would undo ADR 0024's protection.
- [ ] **Step 2:** Add the threat model row: what a microapp holding `servers` can do (start any server already in a `launch.json` in a project on Lobby's list, stop any listed process), what stops it (the switch, the click check, the frame check), and what is left (a hostile `launch.json` in a cloned repository runs when the person presses play, as it would from a terminal).
- [ ] **Step 3:** Commit with message `docs: ADR 0036, Lobby starts and stops dev servers`.

### Task 118: The servers service

**Files:**
- Create: `apps/lobby/src/main/servers/projects.ts`, `scan.ts`, `launch.ts`, `start.ts`, `stop.ts`, `index.ts`, and a test file beside each
- Create: `apps/lobby/test/fixtures/servers/` (recorded `lsof -F` and `ps` output for made-up processes under a made-up home), `apps/lobby/test/fake-server.mjs` (listens on a given port on loopback, exits on SIGTERM)

**Interfaces:**
- Produces: `createProjects({ stateDir, home })`, Lobby's one list of project folders (Decision 2), kept in `stateDir/projects.json`: `add(cwd)` from each session event the glance receives, `addPast(harness)` when a harness is connected (for Claude Code, the working folder each session file records, and nothing else from those files), and `list()`, each folder as its git repository with its worktrees.
- Produces: `createServers({ home, stateDir, projects, run, now })` with `board()`, `start(folder, name, { port?, replace? })`, `stop(pid)`, `stopAll()`. `board` returns each project, its places (main folder and worktrees, with branch), each `launch.json` server with its running process if any, and the running processes no `launch.json` names. A running process has pid, ports, memory, processor share, age and whether it is Lobby itself.
- `start` resolves the program the way the IDE script does (the PATH, then the usual install folders, since an app opened from the Dock has a short PATH), starts it detached with its own process group and its output to a log in `stateDir/logs`, records it in `stateDir/started.json`, and waits up to a minute for its port to answer. A taken port throws `PortTaken` with the holder and the next free port. A failed start says only that it quit before its port answered; its log stays in `stateDir/logs` for the person, and no page is shown its contents.
- `stop` sends SIGTERM to the tree, then SIGKILL after 3 s to what is left. It refuses Lobby's own process and anything above it.

- [ ] **Step 1: Write the failing tests:** `a session's folder joins the project list as its repository`, `a connected harness's past session folders join it, and nothing else from its files is read`, `scan reads ports, folders and trees from recorded output`, `a process outside the home folder or in Library is not listed`, `a launch.json server is matched to its running process by what started it, then its command, then its port`, `worktrees are places of their repository`, `start runs the fake server and waits for its port`, `a taken port names its holder and the next free port`, `a server that exits early says it quit before its port answered`, `stop ends the whole tree`, `stop refuses Lobby's own process`, `a server Lobby started is recognised after a restart`.
- [ ] **Step 2:** Run `pnpm --filter lobby test servers`. Expected: FAIL.
- [ ] **Step 3:** Build it. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the servers service`.

### Task 119: The permission and `window.lobby.servers`

**Files:**
- Modify: `apps/lobby/src/main/microapps/manifest.ts` (the name `servers`), `words.ts` (label "Start and stop local servers", text "It starts and stops the dev servers in your projects."), `grants.ts` (`servers` joins the names never held at first sight), `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/src/preload/lobby.ts`, `templates/microapp/lobby.d.ts`, `docs/microapps/guide.md`, `docs/microapps/skill/SKILL.md`
- Create: `apps/lobby/test/e2e/servers.spec.ts` and a fixture microapp declaring `servers`

**Interfaces:**
- `window.lobby.servers.board()`, `start(folder, name, opts?)`, `stop(pid)`, `stopAll()`. Each is answered only while the switch is on, and `start` only for a project on Lobby's list. `start`, `stop` and `stopAll` are sent only when `navigator.userActivation.isActive` in the preload, and resolve to `false` otherwise.
- Turning the switch off ends nothing that is running: the servers are the person's.
- `window.lobby.sessions.projects()`, under the existing `sessions` permission ("See each session's folder"), returns the project list, so Footprint can measure it without `servers`.

- [ ] **Step 1: Write the failing tests:** `board is refused while the switch is off`, `a shipped microapp does not hold servers at first sight`, `start without a click does nothing`, `start after a click starts the fake server`, `a folder not on the project list is refused`, `the settings row shows the permission's words`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Build it. Run `pnpm --filter lobby test` and `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the servers permission`.

### Task 120: A microapp asks for a permission in Lobby's own dialog

The product owner, 2026-12-08: the empty state names the permission and asks for it in place, instead of sending the person to settings, where they forget which one it was. This changes a rule, so it needs its own record.

**Files:**
- Create: `docs/adr/0037-a-microapp-asks-for-a-permission-in-lobbys-dialog.md` (amends ADR 0019's "only the settings view can change a setting"), `apps/lobby/test/e2e/permission-ask.spec.ts`
- Modify: `docs/adr/README.md`, `docs/adr/0019-the-home-screen-is-a-board-and-the-glance-is-a-microapp.md` (marked amended), `AGENTS.md` (the "board page is unprivileged" rule), `docs/security/threat-model.md`, `apps/lobby/src/main/host/ask-window.ts` and `apps/lobby/src/renderer/ask/` (a permission ask beside the command ask), `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/src/preload/lobby.ts`, `templates/microapp/lobby.d.ts`, `docs/microapps/guide.md`

**Interfaces:**
- `window.lobby.permissions.request(names)` asks for one or more permissions the microapp's `lobby.json` declares and does not hold, in one dialog. Sent only when `navigator.userActivation.isActive` in the preload, so only on the person's click; resolves `true` when the person allows it, else `false`, and `true` at once when it is already held.
- Lobby shows it in its own dialog, the window the Run dialog uses, which no microapp can draw, read or click: the title "<microapp> wants to <the permission's label, lower case>", the permission's words under it at 14px (the Run dialog's note moves from 12px to 14px with it), then "Open settings" on the left and "Don't allow" and "Allow" on the right. Open settings opens settings on that microapp's own page (#256), where all its switches are, and closes the dialog as "Don't allow". Closing it or Escape is "Don't allow". Allow turns on the same switch settings shows; nothing else changes.
- Asked again only on another click. Folder asks keep their own picker; shared sessions are not asked this way.

- [ ] **Step 1:** Write ADR 0037, the AGENTS.md rule and the threat model row, saying the product owner decided it.
- [ ] **Step 2: Write the failing tests:** `request without a click shows nothing`, `request on a click shows Lobby's dialog with the permission's words`, `Allow turns the switch on and settings shows it on`, `Don't allow, Escape and closing leave it off`, `Open settings opens the microapp's own page in settings`, `a permission the manifest does not declare is refused`, `the microapp cannot read or click the dialog`.
- [ ] **Step 3:** Build it. Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a microapp asks for a permission in Lobby's dialog`.

### Task 120b: The Run dialog no longer shows the command

The product owner, 2026-12-08: the Run dialog drops "Show full command". It shows only its sentence (the microapp's name and the purpose it gave), "It runs with your account's access." and the answers. This changes what ADR 0024 decided, for every microapp, so it needs its own record.

**Files:**
- Create: `docs/adr/0038-the-run-dialog-shows-the-purpose-not-the-command.md` (amends 0024 and 0034)
- Modify: `docs/adr/README.md`, `docs/adr/0024-how-a-direct-command-is-approved.md` and `docs/adr/0034-always-run-comes-back-in-a-new-empty-folder.md` (marked amended), `docs/security/threat-model.md` (rows 23 and 71), `apps/lobby/src/main/host/ask-window.ts`, `apps/lobby/src/main/host/run-command.ts` (`commandDialog`, `fitsDialog`), `apps/lobby/src/renderer/ask/index.html`, `ask.ts`, `ask.css`, `apps/lobby/src/main/host/run-command.test.ts`, `docs/microapps/guide.md` (a purpose is now all the person reads, so it must say what the command does)

- [ ] **Step 1:** Write ADR 0038, saying the product owner decided it. Record what is given up: the person no longer sees the program, its arguments or the folder before saying Run once or Always, so a microapp's purpose is all they judge by, and a purpose can say something other than what the command does. Record what still holds: the switch, Don't run as the default, an exact remembered command for Always, the new empty folder, the caps, and settings' list of remembered commands, where each remembered command's program and arguments can still be read.
- [ ] **Step 2:** Update threat model rows 23 and 71 to say the dialog shows the purpose only.
- [ ] **Step 3: Change the tests,** then the code: `the dialog shows the microapp's purpose and no program, argument or folder`; the escaping and size tests stay for the name and the purpose.
- [ ] **Step 4:** Run `pnpm --filter lobby test run-command` and `pnpm --filter lobby e2e commands`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: the Run dialog shows the purpose, not the command`.

### Task 121: Local servers mockup

**Status:** drawn, `docs/mockups/local-servers.html`, 2026-12-08, with the product owner's changes; approved 2026-12-08.

**Files:**
- Create: `docs/mockups/local-servers.html`, self-contained as `footprint-empty.html` is (Lobby's dark tokens, button and font inlined, so it opens from the file pane)

- [ ] **Step 1:** Draw the page as the IDE's board is laid out: the title and Stop all, the four numbers (running, running over a day, memory, processor), the search, the projects, each opening to its servers. **Each server row has no server icon; its play or stop button sits on the left where the icon was** (the product owner, 2026-12-08), then the name, memory, time running and port. Draw the empty state the Footprint way: one line of text, "Requires: Permission to start and stop local servers", then a secondary Allow button that asks in Lobby's dialog (Task 120). Draw a taken port as a dialog over the page, never in the list, closed by a click outside it, Escape or Cancel, and a failed start as one line under its row ("Couldn't start. It quit before it was ready."), with no log. Each row's port ends on the same line as the project's count.
- [ ] **Step 2:** The product owner approves it.

### Task 122: Local servers, shipped

**Prerequisite:** Tasks 119 to 121.

**Files:**
- Create: `microapps/local-servers/lobby.json` (permission `servers`, a page and a widget in small, medium and large), `page.html`, `page.css`, `page.js`, `widget.html`, `widget.css`, `widget.js`
- Modify: `apps/lobby/test/e2e/shipped.spec.ts` (or the test that lists the shipped microapps)

- [ ] **Step 1: Write the failing end-to-end tests,** with the fake server: `Local servers is listed as shipped and cannot be removed`, `its page opens on the empty state while servers is off, and Allow asks for it`, `with servers on, play starts the fake server and the row shows its port`, `stop ends it`, `the widget lists the five most recent servers`.
- [ ] **Step 2:** Build the page and widget to the approved mockup, plain JavaScript, every value from a `--lobby-*` variable. The board is read when the page or widget opens and every 20 s only while one is open.
- [ ] **Step 3:** Run `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: Local servers ships with Lobby`.

### Task 123: Footprint mockup, the measured page

The empty state is approved (`docs/mockups/footprint-empty.html`, 2026-12-08): "Footprint shows how much disk space your projects and their caches use.", then "Requires: Permission to see your agent sessions and run programs", then a secondary Allow button. Allow asks for both in Lobby's dialog ("Footprint wants to see your agent sessions and run programs. It sees where your agents work, and runs programs as you."); once allowed, Footprint measures on its own: the Run dialog for its scan, then "Measuring your projects" with a spinner. The mockup draws each step.

- [x] **Step 1:** Settled without a mockup. The product owner, 2026-12-08: "Everything we have in the Footprint app should be there, we dont need to mock it." The measured page ships as the sample draws it, agent picker included.
- [x] **Step 2:** The product owner approves it (the same words).

### Task 124: Footprint, shipped

**Files:**
- Create: `microapps/footprint/` from `apps/lobby/samples/microapps/footprint`, without `data.js`'s recorded measurement
- Modify: the shipped-microapps test

- [ ] **Step 1:** Remove the recorded measurement. The page opens on the empty state until the first measure, which is then kept in its state as today.
- [ ] **Step 2:** The scan measures the projects on Lobby's list (Decision 2), not `~/Desktop/Projects`, and measures unpushed commits and worktrees each time instead of carrying them over from the recording. Re-planned 2026-12-08 (writer's call): the list cannot be handed to the script, since the Run dialog's bound (ADR 0038) leaves no room for the paths, so the script finds the same folders Lobby does: each Claude Code and Codex session's working folder, taken up to its git repository's main folder, leaving out the home folder, `~/Library` and any folder that holds another project. It fits the bound with one row to spare.
- [ ] **Step 3:** Give `lobby.json` a description and the `sessions` permission beside `commands`. Nothing runs before the person allows it; once allowed, it measures on its own, and again each time the page opens.
- [ ] **Step 4: Write and run the end-to-end tests:** `Footprint is listed as shipped, its widget says it needs permission, and neither switch is on`, `its page opens on the empty state`, `Allow asks for sessions and commands in Lobby's dialog, and once allowed it measures through the Run dialog`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: Footprint ships with Lobby`.

### Task 125: The check

- [ ] **Step 1:** A reviewer who did not write Tasks 118 and 119 reviews them against ADR 0036 and the threat model row.
- [ ] **Step 2:** The product owner opens Lobby on a fresh profile, turns `servers` on for Local servers, starts and stops one of their own dev servers, and measures once with Footprint.
- [ ] **Step 3:** Close the tasks' issues with the commits and the evidence.

## Tracking

Once the product owner approves this plan: one item per task in `scripts/tracking/items.json`, milestone `s3`, blockers as above, then `node scripts/tracking/track.mjs sync --write` and `check`.

## What this plan does not cover

- Naming servers with a model, or suggesting servers for a project with no `launch.json` (the IDE does both).
- Packaging. The shipped folder works in development today; a packaged build needs the releases plan.
- Putting either widget on a new profile's home. `FIRST_HOME` stays the calendar and the glance unless the product owner asks. *2026-12-09:* the product owner asked. A new profile's home is the calendar, Footprint and Local servers, and the glance is taken out ([ADR 0051](../../adr/0051-no-session-glance-and-no-task-of-the-persons-own.md)).
