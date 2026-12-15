# The Widget Board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Lobby's home screen a board of sandboxed widgets that the person and their agent can both operate, with the session glance as an ordinary microapp on it, and a core that ships no runtime package but Electron.

**Architecture:** The main process owns everything that matters: the installed microapps, the saved board, the permission grants, the session store and eight named commands. The window's own page is an unprivileged board that draws what the main process says and calls those commands. Each microapp is served from its own site under the `lobby-app` scheme, so its widget frame and its full page each run in a process of their own, and the main process answers a call only after checking which frame sent it. One hand-written MCP server serves both the approval tool and the Lobby connector, which offers the same eight commands to the person's agent.

**Tech Stack:** Electron 45.5.0, electron-vite 6.0.0, Vite 8.3.8, TypeScript 7.0.2, Vitest 5.1.2, fast-check 4.11.0, Playwright 1.65.1, pnpm 10 workspace, Node 22. No runtime package. `@modelcontextprotocol/sdk` 1.32.2 stays as a test-only tool.

**Spec:** `docs/superpowers/specs/2026-12-01-widget-board-design.md`, approved by the product owner on 2026-12-01. It changes parts of `docs/superpowers/specs/2026-11-25-lobby-design.md`. This plan replaces Task 11 of `docs/superpowers/plans/2026-11-25-lobby-stage-1-2.md` and amends that plan's Tasks 13, 15, 16 and 18. Everything else in that plan stands, including its Global Constraints.

## Global Constraints

- `apps/lobby/package.json` has an empty `dependencies`. Adding a runtime package to the core needs a decision record first.
- The board page, the settings view and every other page of Lobby's own are plain TypeScript against the page's own DOM. No framework.
- A microapp folder holds plain files that are ready to open: no framework and no build step.
- The board page is unprivileged. It has no call that connects, disconnects or reads a harness, changes a setting, or switches a permission.
- The main process checks the sending frame on every call. Nothing a page says about itself is used, and neither is the address a frame reports.
- No check anywhere reads "unless it is the built-in one". The glance is held to the same checks as any microapp.
- Lobby puts no limit, cap or throttle on a microapp's memory or processor use.
- The limits of ADR 0018 bind the core only: memory at most 432 MB, idle processor use under 1 percent and start within 783 ms, measured with an empty board, no microapp open and settings closed.
- Nothing polls. The one standing timer is the session sweep. A timer may run only while the view that needs it is showing.
- Every colour, size and spacing comes from a `--lobby-*` variable in `design/tokens.css`. Nothing gets a value of its own.
- Every action on the board is one of the eight commands. Nothing on the board changes state any other way.
- No command connects or disconnects a harness, changes a setting, switches a permission, installs or removes a microapp, or reads session status.
- The file that holds a harness's MCP servers is a real harness settings file. It is never edited without the product owner's go-ahead in chat, a backup, a restore and an empty `diff`. Tests never touch it.
- A Lobby hook never returns a decision. Lobby never sees, reads or stores a harness login, key or token.
- Code under `experiments/` is never imported by `apps/lobby`, and tests assert no message shape that nobody has recorded.
- Nothing committed may contain a person's name, an email address, a home-directory path, a private repository name, prompt text or captured tool input. Write "the product owner".
- Commit on `stage-1-2` and push after each task. Nothing goes to `main` without the product owner's word. (Changed on 2026-12-02 by the product owner: build work now lands on `main`, which stays private until the product owner makes the repository public. `stage-1-2` was merged into `main` and is no longer used.) Before every push run `git grep -nIE "$HOME|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}" -- . ':!pnpm-lock.yaml'` and expect no output.

## Things the product owner should know before this runs

The design left these to the planner or the builder, or the code showed something the design did not know. Each is a planner's call and open to correction.

1. **The approval tool's reply is not a plain JSON reply.** Design 6.9 says the hand-written server answers "as plain JSON replies". Experiment 4 recorded that the real `claude` program's 150-second wait rode an event stream on the request, with a keep-alive line every 15 seconds, and that the program also sends a `server/discover` request and opens a stream of its own. So Task 20 first records what the merged server answers the real program, and the new server reproduces that request by request: where the merged server answered on an event stream, so does the new one, and a tool call that waits keeps the 15-second keep-alive. The recording decides, not the design's wording.
2. **The MCP library stays as a test tool.** It leaves `dependencies` and is never shipped. Its client stays in `devDependencies` because it is an independent check that Lobby's server speaks the protocol. A test fails if anything of it reaches the built app.
3. **A widget's place is its position in an order, not a free spot.** The grid reflows to the window's width, so a saved x and y would mean different things at different widths. Moving a widget changes its position in the order.
4. **A microapp opened outside gets macOS's own title bar,** with the microapp's name in it. The way back in is in Lobby: a menu item and the microapps view. Design 6.1 said "Lobby's own title bar", but a title bar Lobby draws needs a page of its own, about 88 MB per outside window.
5. **Menus that sit over an open microapp are macOS menus.** A microapp's page is a native view on top of the board page, so a menu the board draws would be hidden behind it.
6. **The "Run a task" panel of Task 13 becomes a view of its own, like settings.** It answers permission requests, and the board page is not allowed to. The design named no home for it.
7. **`pnpm --filter lobby dev` loses hot reload.** The board is always served through the `lobby-app` scheme, the way the probe tested it, in development as in a release.
8. **A task that Lobby itself starts does not get Lobby's tools in stage 2.** Design 6.12 said it would "when plan Task 13 builds that", but giving a launched program more tools changes what its permission prompt has to cover, and no task was planned for it. It is left for stage 3, with microapps' own tools. Say so if you want it sooner.
9. **The three open points of design section 8:**
   - *The window's opening size* is the first thing Task 11 asks, before the mockup is drawn.
   - *A first start weighs about 480 MB with the glance's widget.* Recorded as approved with the design on 2026-12-01. Task 16 reports the empty board against the limit and the glance's cost beside it.
   - *The planner's two additions stay in, each where it can be dropped without touching anything else:* the per-microapp permission switches are Step 5 of Task 28, and the usage numbers are Task 30.
10. **How the agent's tools reach a session, after experiment 8's two terminal runs** (Task 29b). The entry in the harness's configuration is a command: a small `bash` script Lobby writes into its own folder, which holds the tool list and no secret, and passes each call to Lobby. Lobby adds and removes the entry with the harness's own command and never opens the harness's file. Lobby's server answers the script's calls on a one-shot path of its own, because the script holds no session. Whether the switch is on is saved in Lobby's own config, so Lobby's start never waits on the harness. Until the desktop half of experiment 8 is run, settings will say the switch covers terminal sessions.

## Who runs what, and what touches the real machine

| Task | Run by | Touches real config or spends plan allowance |
|---|---|---|
| 11 | Executor draws. The product owner picks the window's opening size and approves the mockup | No |
| 19 | Executor | No |
| 20 | Executor | The recording and the live test spend a few small `claude` runs |
| 21 | Executor builds the kit and runs the terminal half. The product owner runs the desktop half, and gives the go-ahead if a real file has to be touched | Possibly the file that holds Claude Code's MCP servers, with backup and verified restore. Spends a few small `claude` runs |
| 22 to 32 | Executor | No. The tests of Tasks 29 and 29b use a temp configuration folder and a stand-in program; Task 29b's one live test runs the real program against a temp folder and spends no model run. The real install is Task 16's |
| 111 to 113 | Executor | No. Tests use fakes for the login item, the Dock, the sound, the menu bar icon and Finder; nothing is registered with the system |
| 114 | The colleague who owns the settings page | No |
| 116 | The colleague who owns the board page draws the row; the executor builds the main-process half | No |

## Tracking

Every task below has one GitHub issue in the stage 2 milestone, generated by `scripts/tracking/track.mjs` from this file and `scripts/tracking/items.json`. The rules of the stage 1-2 plan's Tracking section apply unchanged.

## Security

Every task that builds or changes a protection lists `docs/security/threat-model.md` in its Files and keeps its rows true in the same commit. Task 19 adds the rows as Planned, each naming the task and the test that pins it. Task 16's reviewer checks them before anything goes into a real settings file.

## Review Focus

1. **A session id or title that holds shell or markup characters.** Expected: "Copy resume command" refuses any session id that is not a plain id, so nothing a hook payload carried can be pasted into a terminal as a command, and a widget shows a title as text, never as markup. Pinned in Tasks 24 and 27.
2. **A saved file that is broken, hand-edited or stale:** the layout or the grants name a microapp, a size or a permission that no longer exists, or the file is not valid JSON. Expected: Lobby opens. An unreadable layout counts as no layout. An unreadable grants file means no permission is held, never a fresh grant of something the person switched off. Pinned in Task 23.
3. **A widget's page that crashes or hangs.** Expected: the board and the other widgets keep working, the widget's menu still has Reload, and Reload brings it back with its calls answered again. Pinned in Task 25.
4. **The person and their agent act on the board at the same moment.** Expected: commands apply one after another, the board redraws from the main process's layout after each, and dragging a widget that was just removed ends without an error. Pinned in Tasks 23 and 25.
5. **The agent's tools when Lobby is closed, starts late, or cannot open its port.** Expected: the harness session is never slowed or broken, the switch in settings says the connector is not reachable and why, and no harness file is rewritten by itself. Recorded in Task 21 and pinned in Task 29.

## File Structure

```
design/extract-components.mjs        writes design/components.css from design/system.html
design/components.css                generated; the pieces' styles an app can load
docs/mockups/board.html              the approved look
docs/experiments/07-widget-board.md, 08-agent-tools.md
experiments/08-agent-tools/          throwaway kit
microapps/glance/                    lobby.json, widget.html, widget.js, page.html, page.js, rows.js, glance.css
apps/lobby/
  src/main/index.ts                  app start, the window, wiring
  src/main/mcp/server.ts             Lobby's own MCP server
  src/main/permissions/mcp-endpoint.ts   the approval tool, on that server
  src/main/sessions.ts               config, hook endpoint, store, snapshot, harness status
  src/main/opens.ts                  the local record of opens
  src/main/microapps/manifest.ts     reads lobby.json
  src/main/microapps/registry.ts     the installed microapps, behind one interface
  src/main/microapps/grants.ts       which permissions each microapp holds
  src/main/board/layout.ts           the saved board
  src/main/commands.ts               the eight commands
  src/main/host/scheme.ts            the lobby-app scheme: sites, files, policy
  src/main/host/frames.ts            which frame is which microapp; the navigation guard
  src/main/host/library.ts           the library's calls, behind the sessions permission
  src/main/host/surfaces.ts          a microapp's full page, inside and outside
  src/main/host/usage.ts             what each running microapp is using
  src/main/settings/view.ts          the settings view and its calls
  src/main/connector/tools.ts        the commands as MCP tools
  src/main/connector/installer.ts    Lobby's entry in a harness's MCP configuration
  src/preload/lobby.ts               the board's calls in the board frame, the library everywhere else
  src/preload/settings.ts            the settings view's calls
  src/renderer/board/                index.html, board.ts, grid.ts, microapps-view.ts, board.css
  src/renderer/settings/             index.html, settings.ts, settings.css
  test/fixtures/microapps/           probe microapps that try what is forbidden
  test/fixtures/claude-code/mcp-exchange/   what the real program and the merged server said to each other
```

Deleted: `src/main/skeleton.ts`, `src/preload/index.ts`, `src/renderer/App.tsx`, `main.tsx` and `index.html`, `test/e2e/skeleton.spec.ts`.

---

### Task 11: The board mockup and the pieces' stylesheet

**Files:**
- Create: `docs/mockups/board.html`, `design/extract-components.mjs`, `design/components.css`, `apps/lobby/test/components-css.test.ts`
- Modify: `docs/mockups/home.html` (one line at the top saying it is superseded by `board.html`)

**Interfaces:**
- Consumes: `design/tokens.css`, the fonts and `design/system.html`, which reach `stage-1-2` in Task 19.
- Produces: `design/components.css`, holding every rule of `system.html`'s second `<style>` block from the comment that starts `Components.` up to, and not including, the comment that starts `This page`. `node design/extract-components.mjs` rewrites it. `system.html` stays the one source. Tasks 24 to 28 load it and never copy a rule out of it.
- Produces: the approved window size, cell sizes for small, medium and large, and class names for the pieces the design system does not have yet: the grid, the widget card, its handle and menu, the add tile, the empty board, and the slim header of an open microapp.

- [ ] **Step 1: Stop and ask the product owner which size the window opens at:** narrow, about 420 px wide with one column of widgets, or wide, about 960 px with three. Draw nothing before the answer.
- [ ] **Step 2: Write the failing test** `components.css is what extract-components.mjs writes today`: run the script into a temp file and expect the same bytes as the committed file.
- [ ] **Step 3:** Run `pnpm --filter lobby test components-css`. Expected: FAIL, the script does not exist.
- [ ] **Step 4:** Write `design/extract-components.mjs` and run it. Run the test. Expected: PASS.
- [ ] **Step 5: Draw `docs/mockups/board.html`** as one static page that loads `design/tokens.css` and `design/components.css` and nothing else. It shows, at the chosen opening size and at the other size: the board with the "Needs you" widget and a second sample widget; the empty board pointing at "Add"; the add list; a widget's menu with Size, Reload and Remove; the microapps view with its search box, a tile and its usage numbers; a microapp open inside Lobby under its slim header; the settings view with a harness row in each of its three states, the "Let my agent operate Lobby" switch, the model field, the opens line and a microapp's permission switch. New rules for the pieces the design system lacks go in a `<style>` block in the mockup and use only `--lobby-*` variables.
- [ ] **Step 6: Stop and ask the product owner to approve the look.** Send the file. Build nothing in Tasks 25 to 28 before the approval.
- [ ] **Step 7:** Commit with message `docs: board mockup and the pieces' stylesheet`.

### Task 19: Records

**Files:**
- Create: `docs/adr/0019-the-home-screen-is-a-board-and-the-glance-is-a-microapp.md`, `docs/adr/0020-the-limits-bind-the-core-and-the-core-ships-no-package.md`, `docs/adr/0021-board-actions-are-commands-and-the-lobby-connector-ships-in-stage-2.md`, `docs/experiments/07-widget-board.md`
- Modify: `docs/adr/README.md`, `docs/adr/0015-the-session-glance-stays-in-the-shell.md`, `docs/adr/0018-lobby-stays-as-light-as-its-shell-allows.md`, `docs/superpowers/specs/2026-11-25-lobby-design.md`, `docs/architecture.md`, `docs/security/threat-model.md`, `docs/experiments/RESULTS.md`, `AGENTS.md`

- [ ] **Step 1: Land what the planning produced.** Merge the branch `task-11-home` into `stage-1-2`: it holds the widget board design, this plan, the amended stage 1-2 plan, the tracking change and the kit in `experiments/07-widget-board/`. Then merge `origin/main` into `stage-1-2`, which brings `design/`. Run `pnpm install --frozen-lockfile`, then `pnpm --filter lobby typecheck` and `test`. Expected: PASS.
- [ ] **Step 2: Write the three records** from the template in `docs/adr/README.md`, each "Decided by: the product owner", with the writer's calls of the design named as such. 0019 supersedes 0015 and amends 0009. 0020 amends 0018 with design section 3's three restated rules and the no-package rule of design 6.9. 0021 records design 6.11 and 6.12 and item 1 of "Things the product owner should know". Mark 0015 superseded and 0018 amended at their ends, and update the index.
- [ ] **Step 3: Bring the main design into step:** sections 6.1 to 6.4 and 6.6 point at the widget board design for what changed, section 6.5 says the Lobby connector is in stage 2 with Lobby's own commands as its first tools, and section 8's build order moves it.
- [ ] **Step 4: Bring `docs/architecture.md` into step:** the parts, where each runs, who owns each piece of state (the main process owns the layout, the grants and the session store; the board page owns nothing), and what Lobby writes to disk (`board.json`, `grants.json`).
- [ ] **Step 5: Add the threat model's rows, all Planned,** each naming its task and test: a widget's page runs whenever Lobby is open (Task 24); a microapp's memory and processor use is unlimited, on purpose (Not defended); the sessions feed (Task 24); a frame's identity is not its address (Task 24); a widget loading another microapp's files (Task 24); the board page has no harness calls (Task 24); an agent in an outside session operating the board, including one steered by text it read (Task 29); the connector's address and secret (Task 29); the connector's entry in a harness's configuration (Task 29); a session id copied to the clipboard (Task 24).
- [ ] **Step 6:** Write `docs/experiments/07-widget-board.md` from design section 5, starting `Result: PASS`, and add its row to `RESULTS.md`.
- [ ] **Step 7:** In `AGENTS.md`, name this plan beside the stage 1-2 plan, name the harness's MCP configuration file among the real settings files, and replace the React wording.
- [ ] **Step 8:** Commit with message `docs: records for the widget board`, run the privacy check and push `stage-1-2`.
- [ ] **Step 9:** Run `node scripts/tracking/track.mjs sync --write`, which creates the twelve new issues and updates five, then `check --ref stage-1-2`. Expected: OK. The issues' links to the plan point at `main` and lead nowhere until this plan is there. Putting it there needs the product owner's word, so say so in the report when this task closes.

### Task 20: Lobby's own MCP server replaces the library

**Files:**
- Create: `apps/lobby/src/main/mcp/server.ts`, `apps/lobby/src/main/mcp/server.test.ts`, `apps/lobby/src/main/permissions/mcp-endpoint.replay.test.ts`, `apps/lobby/test/fixtures/claude-code/mcp-exchange/` (one scrubbed JSON file per request the real program made), `apps/lobby/test/no-runtime-packages.test.ts`, `apps/lobby/test/e2e/built-app.spec.ts`
- Modify: `apps/lobby/src/main/permissions/mcp-endpoint.ts`, `apps/lobby/src/main/connectors/claude-code.live.test.ts`, `apps/lobby/package.json`, `pnpm-lock.yaml`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `PermissionBroker`, `PermissionRoute`, `PermissionEndpoint` and `claudeCodeConnector`, all as merged. `startPermissionEndpoint` keeps its signature, and `mcp-endpoint.test.ts` is not edited.
- Produces, in `src/main/mcp/server.ts`:

```ts
export interface McpTool { name: string; description: string; inputSchema: Record<string, unknown> }
export interface McpToolResult { content: { type: "text"; text: string }[]; isError?: boolean }
export interface McpServerOptions {
  name: string; version: string;
  port?: number;                                   // absent: any free loopback port
  authorize(path: string): string | undefined;     // the caller's scope for this path, or undefined for a 404
  tools(scope: string): McpTool[];
  call(scope: string, name: string, args: Record<string, unknown>): Promise<McpToolResult>;
}
export interface McpServer { port: number; stopped(): boolean; close(): Promise<void> }
export function startMcpServer(opts: McpServerOptions): Promise<McpServer>;
```

The server listens on `127.0.0.1` only. It refuses with 403 any request that has an `Origin` header or whose `Host` is not exactly `127.0.0.1:<port>`, before it looks at the path. It gives each `initialize` a new session id in the `mcp-session-id` header, and a session belongs to the scope that opened it: a request naming a session of another scope gets 404. A body over 1 MB gets 413. If the port is taken, `startMcpServer` rejects with an error whose `code` is `EADDRINUSE`. It never stores, logs or puts in an error anything from a request's body. Each kind of request is answered in the form the recording of Step 1 shows for it, a JSON body or an event stream, and a tool call's event stream carries `: keepalive` every 15 seconds while it waits.

**The real program.** Steps 1, 3 and 9 start the installed `claude` program and spend a few small runs. The builder runs them when the program is installed and signed in, in a temp folder. The recording mode of Step 1 is committed before Step 6, because it records the merged endpoint. If the program cannot be run: invent no fixture and write no replay test, build `server.ts` and its other tests (Steps 2, 4 and 5), leave `mcp-endpoint.ts` and `package.json` as they are (no Step 6, no Step 7), and report which steps were not run. The library is not replaced on an exchange nobody recorded.

- [ ] **Step 1: Record what is true today.** Add a recording mode to the live test, on when `LOBBY_MCP_RECORD` names a folder: a small relay inside the test stands between the real `claude` program and the merged endpoint and writes, for each request in order, the method, the path with its token replaced by `<token>`, the headers `accept`, `content-type`, `mcp-method`, `mcp-protocol-version` and whether `mcp-session-id` was present, the JSON body, and the reply's status, content type and body. The test runs one acting session in a temp folder that writes one file and is allowed. Run it once with `LOBBY_LIVE=1`. Scrub the files: session ids, tool-use ids and paths become fixed stand-ins, and file content becomes `hi`. Commit them as the fixtures.
- [ ] **Step 2: Write the failing tests.** In `mcp-endpoint.replay.test.ts`, against `startPermissionEndpoint` with a broker that allows every ask, and with the recorded `<token>` replaced by the endpoint's own:
  - `each recorded request gets the recorded status and content type, and the JSON message its reply carries is equal once ids are set aside`, driven by the fixtures in order. A recorded reply that is a stream left open, as the program's own GET may be, is compared by status and content type only.

  In `server.test.ts`, against `startMcpServer` with one made-up tool:
  - `a tool call that settles after 20 s is answered on an event stream that carried at least one keepalive line`, with fake timers.
  - `a port that is taken rejects with code EADDRINUSE`.
  - `a path authorize does not know gets 404, and tools and call are never asked`.
  - `a session id opened under one scope gets 404 under another`.
  - `an Origin header, a Host of localhost, and a Host without the port each get 403`.
  - `a body of 1 MB plus one byte gets 413`, `a body that is not JSON gets 400`.
  - `a method nobody recorded gets a JSON-RPC error and no handler runs`.
  - `a call handler that throws is answered with isError and nothing of the arguments is in the reply`.
  - `close ends a waiting event stream and stopped turns true`.
- [ ] **Step 3: Extend the live test** with an acting session, run only with `LOBBY_LIVE=1`: `Allow lets the file be written`, `Deny leaves it absent and the turn still ends done completed`, `an Allow given after 40 s still lets the file be written`.
- [ ] **Step 4:** Run `pnpm --filter lobby test server`. Expected: FAIL, `startMcpServer` is not defined.
- [ ] **Step 5:** Implement `startMcpServer` on Node's `http`.
- [ ] **Step 6:** Rewrite `startPermissionEndpoint` on `startMcpServer`. `authorize` is the constant-time token comparison that is there now, and its scope is the task id. Remove every import of the library from every file under `src/` that is not a test.
- [ ] **Step 7:** Move `@modelcontextprotocol/sdk` from `dependencies` to `devDependencies`. Write `no-runtime-packages.test.ts`: `package.json has no MCP library under dependencies`. Write `test/e2e/built-app.spec.ts`, which runs after the build that `e2e` does: `nothing under out/main or out/preload contains the string modelcontextprotocol`. `react` and `react-dom` leave in Task 24, which widens the first test.
- [ ] **Step 8:** Run `pnpm --filter lobby test`, `typecheck` and `e2e`. Expected: PASS, with the six tests of `mcp-endpoint.test.ts` unchanged and passing through the library's own client.
- [ ] **Step 9:** Run `LOBBY_LIVE=1 pnpm --filter lobby test claude-code.live`. Expected: PASS. If the real program does not accept the hand-written server, do not merge: restore the library, write what was seen into `docs/experiments/04-permission-routing.md`, and report it.
- [ ] **Step 10: Security review, by a reviewer who did not write it.** Give the reviewer the diff and the threat model's rows for the approval endpoint, not a summary. A way around the token, the `Host` and `Origin` checks or the deny-on-any-error rule stops the task.
- [ ] **Step 11:** Commit with message `feat: lobby's own mcp server in place of the library`.

### Task 21: Experiment 8, Lobby's tools in the person's own harness

**Files:**
- Create: `experiments/08-agent-tools/server.mjs`, `bridge.sh`, `README.md`, `docs/experiments/08-agent-tools.md`
- Modify: `docs/experiments/RESULTS.md`

**Interfaces:**
- Produces: `docs/experiments/08-agent-tools.md`, whose first lines Task 29 is built from:

```
Result: PASS | FAIL
Terminal: PASS | FAIL
Desktop: PASS | FAIL
Form: address | command
Config file: <the file and the key the entry goes under, as found, with the home folder written as ~>
Added by: Lobby editing the file | the harness's own command
```

The kit's server is a throwaway of its own with one tool, `lobby_ping`, that returns the time. It imports nothing from `apps/lobby`.

- [ ] **Step 1: Find the facts before touching anything.** From Claude Code's current documentation and `claude mcp --help`, write down in the result file: every place Claude Code reads MCP servers from, which of them a session started in any folder reads, whether `CLAUDE_CONFIG_DIR` gives a temp configuration that is still logged in, whether Claude Code rewrites that file itself while it runs, and whether it has a command of its own that adds and removes a server. Nothing about these is assumed from memory.
- [ ] **Step 2: Terminal half, in a temp configuration or a temp project folder if Step 1 found one that works.** With the kit's server running, start `claude` and record: whether `lobby_ping` is listed, whether a call waits for the harness's permission prompt, and what is seen when the server is not running at the start, and when it starts after the session did.
- [ ] **Step 3: Both forms.** Repeat Step 2 with the entry as an address that holds a secret, and as a command, `bridge.sh`, that reads the address from a file with mode 0600 beside it and relays each line. Record which works, and what each leaves readable in the harness's file and in the process list.
- [ ] **Step 4: Stop and ask the product owner to run the desktop half,** about five minutes: open the same temp folder in the desktop app, ask the agent to call `lobby_ping`, and say what was seen.
- [ ] **Step 5: Only if Steps 2 to 4 could not use a temp place: stop and ask the product owner for a go-ahead in chat** before the real file is touched. Then back it up, add the entry in the way Step 1 found safest for a file the harness itself rewrites, run the check, remove the entry, and verify the restore: an empty `diff` against the backup, or, if the harness rewrote the file meanwhile, an empty diff of everything outside its own bookkeeping, with what differed written down.
- [ ] **Step 6:** Write the result file with the six first lines, the answers to the four questions of design 6.12, and what the person sees when Lobby is closed. If the desktop app does not load the server, the result says so and the connector covers terminal sessions only.
- [ ] **Step 7:** Commit with message `experiment: lobby's tools in the person's own harness`.

### Task 22: The sessions service

Everything Task 11 of the stage 1-2 plan wired into the main process, built without a screen so that it is tested on its own.

**Files:**
- Create: `apps/lobby/src/main/sessions.ts`, `sessions.test.ts`, `apps/lobby/src/main/opens.ts`, `opens.test.ts`
- Modify: `apps/lobby/src/main/glance/store.ts`, `store.test.ts`

**Interfaces:**
- Consumes: `loadOrCreateConfig`, `saveConfig`, `writeIngestAddresses`, `startIngestServer`, `normalizeClaude`, `GlanceStore`, `hookInstaller`, `claudeCodeTarget` and `resolveProgram`, all as merged.
- Produces:

```ts
// sessions.ts
export interface SessionsState { records: SessionRecord[]; harnesses: HarnessStatus[] }
export interface SessionsService {
  state(): Promise<SessionsState>;
  onChange(cb: () => void): () => void;            // a record changed, or a harness's hook state did
  harnessPlan(id: HarnessId): Promise<string>;
  harnessConnect(id: HarnessId): Promise<HarnessStatus>;
  harnessDisconnect(id: HarnessId): Promise<HarnessStatus>;
  taskModel(): string;
  setTaskModel(model: string): Promise<void>;
  store: GlanceStore;                              // Task 13 writes Lobby's own sessions through it
  close(): Promise<void>;                          // saves the snapshot, stops the endpoint
}
export function startSessions(opts: { dir: string; claudeSettingsPath: string; env: NodeJS.ProcessEnv; now(): number }): Promise<SessionsService>;
// glance/store.ts: GlanceStore gains one method
load(records: SessionRecord[]): void;             // replaces the state with these records, as given; called once, at start
// opens.ts
export function recordOpen(dir: string, today: string): Promise<void>;                    // today: YYYY-MM-DD
export function openedDays(dir: string, today: string): Promise<{ last14: number }>;
```

`HarnessStatus.hooks` is `not-installed` when `isInstalled()` is false, `receiving` when the store has a hook event for that harness, and `installed-silent` otherwise. `harnesses` lists the harnesses that have a hook target: in this task `claude-code` only, and Tasks 15 and 18 of the stage 1-2 plan add the others. `installed` is whether `resolveProgram("claude", opts.env)` finds the program, and `version` is left absent. For any other id, `harnessPlan`, `harnessConnect` and `harnessDisconnect` reject with "This harness is not supported yet".

The snapshot is `snapshot.json` in `dir`, mode 0600, written on `close`. At start it is read, every `running` record in it is changed to `stale`, and the result is handed to `store.load`. The record of opens is `opens.log` in `dir`, one date per line. If the saved port is taken at start, a free one is picked, saved, and the address files rewritten. No harness file is touched at start.

- [ ] **Step 1: Write the failing tests,** each against temp folders:
  - `a PermissionRequest fixture posted to the endpoint shows as waiting with its tool's name, and SessionEnd removes it`.
  - `a Stop fixture with a session_title shows as idle`.
  - `onChange fires once per posted event`.
  - `before connecting a harness is not-installed, after connecting installed-silent, and after one event receiving`.
  - `harnessConnect changes the settings file only as harnessPlan said, and harnessDisconnect leaves it equal, as parsed JSON, to what it was`, and `a settings file that did not exist before holds no Lobby entry after disconnect`.
  - `a harness whose program is not found is installed false`, and `harnessPlan for cursor rejects`.
  - Store: `load replaces the state, and a later hook event for a loaded session updates that record`.
  - `close writes snapshot.json with mode 0600, and a restart loads it with running records marked stale`.
  - `a saved port that is taken is replaced, saved, and written to the address file`.
  - `setTaskModel is in config.json after a restart`.
  - Opens: `recordOpen writes today once however many times it is called`, `openedDays counts distinct days in the last 14 and ignores older ones`, `a missing file counts as zero`.
- [ ] **Step 2:** Run `pnpm --filter lobby test sessions opens`. Expected: FAIL.
- [ ] **Step 3:** Implement both files. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the sessions service and the record of opens`.

### Task 23: Microapps, the saved board, grants and the commands

No Electron in this task. Everything here runs under Vitest.

**Files:**
- Create: `apps/lobby/src/main/microapps/manifest.ts`, `registry.ts`, `grants.ts`, `apps/lobby/src/main/board/layout.ts`, `apps/lobby/src/main/commands.ts`, and a `.test.ts` beside each
- Create: `apps/lobby/test/fixtures/microapps/both/`, `widget-only/`, `page-only/`, `neither/`, `escapes/` (each a `lobby.json` and the files it names)

**Interfaces:**
- Produces:

```ts
// microapps/manifest.ts
export type WidgetSize = "small" | "medium" | "large";
export type PermissionName = "sessions";
export interface Microapp {
  id: string; name: string; version: string; description: string;
  icon?: string; page?: string;                    // files inside the folder
  widget?: { file: string; sizes: WidgetSize[] };
  permissions: PermissionName[];
  dir: string;                                     // the folder, set by the registry
}
export class ManifestError extends Error {}
export function parseManifest(json: unknown, dir: string): Microapp;
// microapps/registry.ts
export interface MicroappRegistry { list(): Microapp[]; get(id: string): Microapp | undefined }
export function folderRegistry(dir: string): Promise<MicroappRegistry>;
export function siteOf(id: string): string;                    // "m-" + id
export function idOfSite(host: string): string | undefined;
// microapps/grants.ts
export interface Grants {
  has(id: string, p: PermissionName): boolean;
  set(id: string, p: PermissionName, on: boolean): Promise<void>;
  onChange(cb: (id: string, p: PermissionName, on: boolean) => void): () => void;
}
export function loadGrants(dir: string, registry: MicroappRegistry): Promise<Grants>;
// board/layout.ts
export interface Placed { id: string; size: WidgetSize }
export interface BoardLayout { widgets: Placed[] }             // the array's order is the order on the board
export function loadLayout(dir: string, registry: MicroappRegistry, firstStart: string[]): Promise<BoardLayout>;
export function saveLayout(dir: string, layout: BoardLayout): Promise<void>;
// commands.ts
export type Result<T> = { ok: true; value: T } | { ok: false; reason: string };
export type Where = "inside" | "outside";
export interface MicroappInfo {
  id: string; name: string; description: string;
  hasWidget: boolean; hasPage: boolean; sizes: WidgetSize[];
  onBoard: boolean; open: "no" | Where;
}
export interface Surfaces {                                    // Task 26 builds the real one
  where(id: string): "no" | Where;
  open(id: string, where: Where): Promise<void>;
  close(id: string): Promise<void>;
  bringForward(): void;
}
export const COMMAND_NAMES = ["list_microapps", "read_board", "add_widget", "remove_widget",
  "move_widget", "open_microapp", "close_microapp", "bring_forward"] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];
export interface Commands {
  run(name: string, input: unknown): Promise<Result<unknown>>;
  onBoardChange(cb: (layout: BoardLayout) => void): () => void;
}
export function createCommands(deps: { registry: MicroappRegistry; dir: string; layout: BoardLayout; surfaces: Surfaces }): Commands;
```

The manifest's fields are `id`, `name`, `version`, `description`, `icon`, `page`, `widget: { file, sizes }` and `permissions`. `id` matches `^[a-z0-9][a-z0-9-]{0,39}$`. Any other field is ignored and is not an error, and so is a permission name this slice does not know. A file field must be a relative path that stays inside the folder. A manifest with neither `page` nor `widget` is refused.

`grants.json` and `board.json` sit in the config folder, written with mode 0600 through a temp file and a rename. A microapp that `grants.json` has never seen is granted what its manifest declares, and that is written down at once. A permission the manifest does not declare is never held, whatever the file says. When a `set` rewrites a file that could not be read, every other declared permission of every installed microapp is written as off, so nothing comes back by itself at the next start.

`folderRegistry` reads the folders in name order. Of two with the same `id` the later one is left out. A folder that does not exist lists nothing. `add_widget` without a `size` uses the first size the manifest lists, and puts the widget last. A missing `board.json` is a first start, and its board holds the widgets of the `firstStart` ids that are installed, each at the first size its manifest lists. `loadLayout` writes nothing: the file is first written by a command, so a start before the glance exists does not use up the first start.

Each command's input and value:

| Command | Input | Value |
|---|---|---|
| `list_microapps` | none | `MicroappInfo[]` |
| `read_board` | none | `BoardLayout` |
| `add_widget` | `{ id, size?, column?, row? }`, a place is both or neither (changed 2026-12-04) | `BoardLayout` |
| `remove_widget` | `{ id }` | `BoardLayout` |
| `move_widget` | `{ id, column?, row?, size? }`, a place (both) or a size or both (changed 2026-12-04) | `BoardLayout` |
| `open_microapp` | `{ id, where? }`, `where` defaults to `inside` | `{ id, where }` |
| `close_microapp` | `{ id }` | `{ id }` |
| `bring_forward` | none | `null` |

A command never throws. Anything wrong with its input, or anything it cannot do, comes back as `{ ok: false, reason }` in plain words that name no path. Commands run one after another: a second call waits for the first to finish and save.

- [ ] **Step 1: Write the failing tests.**
  - Manifest: `a manifest with a page and a widget is read`, `unknown fields and unknown permissions are ignored`, `neither a page nor a widget is refused`, `an id with a dot, a slash, an upper-case letter or 41 characters is refused`, `a file that is absolute, or climbs out with .., is refused`, `a size outside small, medium and large is refused`, `JSON that is an array, a string or null is refused`.
  - Registry: `every folder with a valid lobby.json is listed`, `a folder with a bad manifest is left out and the others still load`, `two folders with the same id: the later one in name order is left out`, `a folder that does not exist lists nothing`, `siteOf gives m-<id> and idOfSite reverses it and refuses board and settings`.
  - Grants: `a microapp seen for the first time holds what its manifest declares`, `a permission switched off stays off after a restart`, `a permission the manifest does not declare is not held although grants.json says true`, `a grants.json that is not valid JSON means nothing is held, the next set rewrites it, and after a restart only what was set is held`, `onChange fires on set`.
  - Layout: `a missing file gives the first-start board and writes no file`, `a first-start id that is not installed is left out`, `a file with no widgets gives an empty board, not the first-start one`, `a saved widget whose microapp is gone, or whose microapp has no widget, is dropped`, `a saved size its manifest no longer lists becomes the first listed size`, `a file that is not valid JSON counts as missing`, `save then load gives the same order and sizes`.
  - Commands: `list_microapps reports onBoard and open for each`, `add_widget without a size uses the first listed size and puts the widget last`, `add_widget at a size the manifest does not list is refused`, `adding a widget that is already on the board is refused`, `add_widget for a microapp with no widget is refused`, `remove_widget of one not on the board is refused`, `move_widget to index 0 puts it first, and an index past the end puts it last`, `move_widget with neither index nor size is refused`, `open_microapp for a microapp with no page is refused`, `open_microapp defaults to inside`, `a where that is neither inside nor outside is refused`, `an unknown command name is refused`, `an input that is a string, an array or null is refused for every command that takes one`, `each change is in board.json before run resolves, and onBoardChange fired once`, `two runs started together apply in the order they were started`, `a surface that throws comes back as a refusal`.
  - Property, with fast-check: `after any sequence of commands with any inputs, the board holds no id twice, every id is installed and has a widget, and every size is one its manifest lists`.
- [ ] **Step 2:** Run `pnpm --filter lobby test manifest registry grants layout commands`. Expected: FAIL.
- [ ] **Step 3:** Implement the five files. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: microapps, the saved board, grants and the eight commands`.

### Task 24: The microapp host and the board's first page

After this task the app opens on a board that shows the widgets of the saved layout, each in its own sandboxed frame. The board has no buttons yet. React and the walking skeleton are gone.

**Files:**
- Create: `apps/lobby/src/main/host/scheme.ts`, `frames.ts`, `frames.test.ts`, `callers.ts`, `callers.test.ts`, `library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/renderer/board/index.html`, `board.ts`, `board.css`
- Create: `apps/lobby/test/fixtures/microapps/sessions-probe/`, `intruder/`, `apps/lobby/test/e2e/host.spec.ts`
- Modify: `apps/lobby/src/main/index.ts`, `apps/lobby/src/main/commands.ts`, `apps/lobby/src/main/microapps/grants.ts` and their tests, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/electron.vite.config.ts`, `apps/lobby/package.json`, `apps/lobby/tsconfig.json`, `apps/lobby/test/e2e/launch.spec.ts`, `apps/lobby/test/e2e/built-app.spec.ts`, `apps/lobby/test/no-runtime-packages.test.ts`, `docs/security/threat-model.md`
- Delete: `apps/lobby/src/main/skeleton.ts`, `src/preload/index.ts`, `src/renderer/App.tsx`, `main.tsx`, `index.html`, `test/e2e/skeleton.spec.ts`

**Interfaces:**
- Consumes: `no-runtime-packages.test.ts` and `built-app.spec.ts` from Task 20; `startSessions`, `recordOpen` from Task 22; `folderRegistry`, `siteOf`, `idOfSite`, `loadGrants`, `loadLayout`, `createCommands` and their types from Task 23.
- Produces, in `host/scheme.ts`:

```ts
export const SCHEME = "lobby-app";
export function registerScheme(): void;               // before the app is ready
export function policyFor(site: string): string;
export function handler(deps: { registry: MicroappRegistry; pagesDir: string; designDir: string }): (request: Request) => Promise<Response>;
```

The scheme's privileges are `standard`, `secure`, `supportFetchAPI` and `corsEnabled`. The window is created with `nodeIntegrationInSubFrames: true`, which is what runs the preload in each widget frame, beside `sandbox: true`, context isolation and no Node. Lobby's own pages are `lobby-app://board/` and, from Task 28, `lobby-app://settings/`. A microapp's site is `lobby-app://m-<id>/`. `policyFor(site)` is exactly:

```
default-src 'none'; script-src lobby-app://<site>; style-src lobby-app://<site>; img-src lobby-app://<site>; font-src lobby-app://<site>; connect-src lobby-app://<site>; frame-src 'none'; form-action 'none'; base-uri 'none'
```

It goes on every response of a microapp's site, and every HTML response there adds `; sandbox allow-scripts`, so a file is safe whichever way it is loaded. Inside every microapp's site, the path `/_lobby/` is Lobby's: `/_lobby/tokens.css`, `/_lobby/components.css` and `/_lobby/fonts/<file>` come from `designDir`, with 404 for one that is not there yet, and a microapp's own file under that name is never served. A path that leaves the microapp's folder gets 404: the handler percent-decodes the path and resolves symlinks before it checks, because the manifest's own check in Task 23 looks at the text only. The board's own policy is `default-src 'none'; script-src lobby-app://board; style-src lobby-app://board; img-src lobby-app://board; font-src lobby-app://board; frame-src` followed by the site of every installed microapp that has a widget. A microapp's icon reaches the board through the board's own site, at `lobby-app://board/_icons/<id>`, read by the main process from the microapp's folder, so the board's policy stays closed to every other site.

- Produces, in `host/frames.ts`:

```ts
export interface FrameIdentity {
  record(frame: WebFrameMain): void;                       // a direct child of the board, first document only
  microappOf(frame: WebFrameMain | null): string | undefined;
  forget(frameTreeNodeId: number): void;
  processes(): Map<number, string>;                        // operating-system process id to microapp id, for Task 30
}
export function createFrameIdentity(registry: MicroappRegistry): FrameIdentity;
export function guardNavigation(contents: WebContents): void;
```

`record` keeps the frame's `frameTreeNodeId` and `frameToken` against the microapp whose site served the document. The main process calls `forget` when a frame leaves the board's page. `microappOf` answers only when the place is recorded and the token is the recorded one. `guardNavigation` stops, in `will-frame-navigate`, any frame leaving the site it is on, and any navigation of the window's own page.

- Produces, in a microapp's page, from `preload/lobby.ts` and `host/library.ts`:

```ts
// window.lobby
interface LobbyLibrary {
  sessions: {
    read(): Promise<SessionsFeed>;
    onChange(cb: (feed: SessionsFeed) => void): () => void;
    copyResumeCommand(key: string): Promise<boolean>;
  };
  openSettings(): Promise<void>;
}
interface SessionsFeed {
  granted: boolean;                                        // false: the lists are empty
  records: SessionRecord[];
  harnesses: { id: HarnessId; state: HookState }[];
}
```

The feed's harness entries hold the id and the state only. `HarnessStatus.reason` can hold a settings file's path and never reaches a microapp.

`copyResumeCommand` writes `claude --resume <sessionId>` to the clipboard, built from the main process's own record. It returns false and writes nothing when the caller does not hold the permission, the key is unknown, the session is not a Claude Code one, or the session id does not match `^[A-Za-z0-9_-]{1,64}$`.

- Produces, in the board's own frame only:

```ts
// window.lobbyBoard
interface BoardApi {
  run(name: CommandName, input?: unknown): Promise<Result<unknown>>;
  onBoard(cb: (layout: BoardLayout) => void): () => void;
  microapps(): Promise<{ id: string; name: string; site: string; widgetFile?: string }[]>;
  openSettings(): void;                                    // does nothing until Task 28
}
```

- Produces, in `host/callers.ts`, the one way any call from a page is registered, in this task and every later one:

```ts
export type Caller = { kind: "board" } | { kind: "microapp"; id: string } | { kind: "settings" } | { kind: "tasks" };
export interface CallerCheck { of(frame: WebFrameMain | null): Caller | null }
export interface CallerSources {
  isBoard(frame: WebFrameMain): boolean;
  microappOf(frame: WebFrameMain): string | undefined;   // a widget's frame; from Task 26 also a full page
  isSettings(frame: WebFrameMain): boolean;              // always false until Task 28
  isTasks(frame: WebFrameMain): boolean;                 // always false until Task 13 of the stage 1-2 plan
}
export function callerCheck(sources: CallerSources): CallerCheck;
export function handleFor<K extends Caller["kind"]>(kind: K, channel: string, check: CallerCheck,
  fn: (caller: Extract<Caller, { kind: K }>, ...args: unknown[]) => unknown): void;
```

`handleFor` registers the channel. A call whose sending frame is not a caller of that kind is refused and `fn` never runs. A board caller is the window's main frame while it is on `lobby-app://board/`. A microapp caller is a frame for which `microappOf` names a microapp. A sessions call is answered only when that microapp holds the permission. The preload is one file with no import that survives the build other than `electron`. It repeats channel names as literals.

`LOBBY_MICROAPPS_DIR` names the folder of installed microapps, and is read only when the app is not packaged. A microapp seen for the first time is granted what its manifest declares (Task 23), so a packaged app never reads microapps from a folder the person or another program can write to; stage 3's import asks for approval instead. Without it the folder is the repository's `microapps/`, which does not exist until Task 27: a missing folder lists nothing.

- [ ] **Step 1: Write the fixture microapps.** `sessions-probe` asks for the sessions permission and prints the feed as text, one line per record. `intruder` asks for nothing and, on load, tries each thing design 6.3 and 6.5 forbid, then prints a line per attempt: reading the sessions feed, `copyResumeCommand`, a script and a `fetch` from `sessions-probe`'s site, a `fetch` of an outside address, `localStorage`, navigating its own frame to `sessions-probe`'s site, and calling the library from a nested `srcdoc` frame that loads its own script file.
- [ ] **Step 2: Write the failing end-to-end tests** in `host.spec.ts`, each with `LOBBY_USER_DATA` and `LOBBY_MICROAPPS_DIR` set to temp and fixture folders:
  - `the window opens on the board, and a widget of the saved layout is a frame with sandbox allow-scripts on its own site`.
  - `a hook posted by the forwarding script shows in the sessions-probe widget within 500 ms`, which takes over `skeleton.spec.ts`'s check through the real endpoint, token and state machine.
  - `the intruder's sessions read comes back not granted with empty lists`, and `its copyResumeCommand returns false and the clipboard is unchanged`.
  - `the intruder cannot run a script or fetch a file from another microapp's site, nor fetch an outside address`.
  - `the intruder has no storage`.
  - `the intruder's frame, sent to another microapp's site, stays on its own: the main process stopped it, it is still the intruder, and its sessions read is still not granted`.
  - `the intruder's frame, sent to an outside address, ends as an empty document that runs no script`.
  - `a library call from the intruder's nested frame is refused`.
  - `a microapp's own module script with an import, its stylesheet, its image and a fetch of its own file all work`.
  - `/_lobby/tokens.css is served inside a microapp's site, and a microapp's own file at that path is not`.
  - `a path with .., a percent-encoded .., and a symlink inside the folder that points outside it each get 404`.
  - `the feed's harness entries hold only id and state`.
  - `the board page has no harness, config or settings call on any of its globals`, asserted by listing them.
  - `window.lobbyBoard is undefined in a widget's frame, and window.lobby is undefined in the board's frame`.
  - `the sessions-probe copies claude --resume <id> for a Claude Code session, and refuses a session whose id holds a space, a semicolon or a dollar sign`.
  - `with the probe's sessions grant off in grants.json its feed is not granted and holds no record`.
  - `a page asking for the microphone is refused`, kept from `launch.spec.ts`.
- [ ] **Step 3: Write the failing unit tests.** In `commands.test.ts` and `grants.test.ts`, for a gap the review of Task 23 found: `a listener that throws does not make a saved change report failure, and the other listeners still run`. `frames.test.ts`, with stand-in frames: `a recorded place with its recorded token names its microapp`, `a recorded place whose token has changed names none`, which is the replaced document the probe saw, `a place that was never recorded names none`, which is the nested frame, `a second document at a recorded place is not recorded over the first`, `a frame that is not a direct child of the board is not recorded`, `a forgotten place names none`. `callers.test.ts`, with stand-in frames: `a board channel called from a microapp's frame is refused and its function never runs`, `a microapp channel called from the board's frame is refused`, `a call with no sending frame is refused`, `a microapp caller is handed the id the check gave, never one from the arguments`. In `built-app.spec.ts`, which runs after the build: `no built preload requires anything but electron`. `no-runtime-packages.test.ts`: the first assertion now names `react` and `react-dom` too, and `dependencies` is empty.
- [ ] **Step 4:** Run `pnpm --filter lobby e2e`. Expected: FAIL.
- [ ] **Step 5:** Implement the scheme, the frame identity, the library and the preload. Wire `index.ts`: start the sessions service, with the settings path from `LOBBY_CLAUDE_SETTINGS` when it is set, load the registry, the grants and the layout with `firstStart: ["glance"]`, create the commands with a `Surfaces` whose `open` and `close` refuse with "not built yet", call `recordOpen`, load `lobby-app://board/`, and close the sessions service on quit. Keep the permission handlers, the window-open handler and the `first-paint` line as they are.
- [ ] **Step 6:** Write the board's first page: the bar with Lobby's name, and one card per widget of the layout holding `<iframe sandbox="allow-scripts" data-microapp="<id>">`, redrawn on `onBoard`. It loads `tokens.css` only. `components.css` comes from Task 11, and Task 25 is the first to load it.
- [ ] **Step 7:** Remove `react`, `react-dom` and their types from `package.json`, and `jsx` from `tsconfig.json`. Change the `dev` script to build and then start the built app. Delete the files listed above.
- [ ] **Step 8:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 9:** Commit with message `feat: the microapp host and the board's first page`.

### Task 25: The board

**Prerequisite:** Task 11's mockup is approved.

**Built with Task 11 on 2026-12-02 (commit d51bbc8).** The product owner approved Home in the running app, not in a static mockup, so the board was built there. Where it differs from this task as written, the product owner's choices stand:
- The grid is a fixed 5 columns of 152 px square cells; a wider window adds space around it and never reflows. Small is 1 cell, medium 2 side by side, large 2 by 2. The window opens at 1220 x 748, also its minimum.
- The microapps view is the "Available apps" list beside the grid, with search. It lists only microapps with a page.
- Arranging is by dragging the whole widget in edit mode: over another widget the two swap, over an empty cell it moves there. `grid.ts` exports `cellsFor`, `place`, `emptyCells`, `swapped`, `movedToCell`, `orderIndexAt`, `cellAt`, `targetAt`, `arranged`, `spread` and `movesBetween`, all unit-tested, in place of `columnsFor` and `indexAt`. `matches` is in `microapps-view.ts` with the search tests.
- Already covered: Reload starting a widget in a new frame whose calls are answered (`host.spec.ts`), `board:chrome` refused from a widget's frame (`host.spec.ts`), and the search unit tests.

**What is left of this task: `apps/lobby/test/e2e/board.spec.ts`.** Write these end-to-end tests against the built board. They drive the real window and need no new feature, except the last item:
  - `Add lists the widgets that are not on Home, and choosing one from an empty cell puts it in that cell and in board.json`.
  - `a widget's menu has Size, Reload and Remove, and Size offers only the sizes its manifest lists`.
  - `Remove takes the widget off, and the last one leaves Home empty with its sentence`.
  - `dragging a widget onto another swaps them, onto an empty cell moves it, and the order is the same after a restart`.
  - `dragging across widgets of different sizes never reverses a preview while the pointer stays in one cell`.
  - `Esc, dropping on the apps list, and the window losing focus each put a drag back`.
  - `a remove_widget that runs while that widget is being dragged ends the drag cleanly`.
  - `a microapp whose name and description hold <img src=x onerror=alert(1)> shows those characters in its card, in the add list and in the apps list, and adds no element`.
  - `the icon route serves only a .svg or .png file with an image type, and 404 for any other file a manifest names as its icon`.
  - `the apps list shows only microapps with a page and filters as the person types; Esc in the search box clears it and does not leave edit mode`.
  - `an app opened from the list gets a tab beside Home, and the tab is still there after the board page reloads`.
  - `after a widget's process is killed, the other widget still updates, and Reload brings the first one back with its feed`.
  - `every control is reachable and operable from the keyboard`. Moving a widget from the keyboard is not part of this task: it is Task 25b.

One thing is known and open: tab order follows the order widgets were added, not the grid (fixing it means moving frames, which reloads them).

**Done on 2026-12-02 (commit 7014f4b):** `board.spec.ts` holds the tests above. Moving a widget from the keyboard was split out into Task 25b by the product owner.

**Changed on 2026-12-03 (the product owner):** Lobby holds any number of apps open inside, each with a tab after Home in the order opened, the way a browser's tabs work; opening another no longer closes the first. One is in front, or none while Home is. Home hides them and closes nothing; a tab brings its app to the front as it was; only its close button (or `close_microapp`) closes it, and closing the one in front brings its neighbour. Each open app keeps running until closed, which ADR 0018 allows: a page exists while it is open. The board gets a new board-only call, `showHome()`; `onSurface` now carries `{ tabs, front }`, and `surfaceMenu(id)` names the tab. The window's bar starts 16 px past the traffic lights, not 10 (ADR 0029). Settings is made, hidden, while the pointer or focus is on the gear, shown once its page is laid out and faded in over Home (ADR 0030); the board gets one more call for it, `prepareSettings(on)`, and the settings page one push, `settings:shown`. The tabs can be put in another order by dragging, as the IDE's are (a 4 px move lifts a tab, its neighbours slide aside, Esc puts it back); the board gets one more call, `moveTab(id, to)`, which changes only the order. Two apps can share the window (the product owner, 2026-12-03): a tab dragged down onto the page in front tints the half it would take (a box in a clear page of its own over the pages, since macOS draws pages above plain views; it glides between halves while the pages stay put, and the page is made when a tab starts being dragged and closed 3 s after), and let go there the two sit side by side, with a divider, a 1 px line in the colour of the line under the bar, that can be dragged by a clear 8 px strip laid over it (a page of its own while a split is in front, whose input events the main process reads) (each half at least 320 px; double-click puts it back in the middle). The pair's two tabs are joined and drag as one; a Separate button at the pair's right end splits it back into two tabs (the pair's tabs show their close buttons only while pointed at), one half dragged down onto the page also leaves the split, closing a half glides the other to full width, a right-click on either offers Swap sides and Separate, and closing one half leaves the other as a tab of its own. Home is hidden while an app is in front, so a split's gap shows only the ground. Nothing splits with Home. A pair coming apart or together moves like liquid: the tabs' fills drawn under a blur-and-threshold filter, so two tabs parting stretch a neck that snaps, and two coming together (from wherever they were) flow into one. Settings' bar shows the open tabs as Home's does, none lit: a tab there closes settings and brings its app to the front, its close button closes the app (settings gets `tabs`, `onTabs`, `openTab`, `closeTab` and `separate`). Cmd-click on an app in Home's list opens its tab behind and stays on Home. The board gets `openBehind(id)`, `splitHover`, `splitDrop`, `splitRatio` and `separate`, which only arrange the pages open inside. Also on 2026-12-03: the tabs scroll sideways once they no longer fit; the bar holds only the tabs and Settings, so Edit is gone and edit mode starts from Home's menu (a right-click on Home or on a widget, shown by the main process since a widget's frame keeps its own right-clicks), with Done in the bar only while editing; the apps list can be hidden: it slides closed to the right, cut away from the left, while its Hide button stays put 24 px from the window's edge (the panel pads 24 px on both sides), and Home glides to the middle of the window; it is kept hidden across restarts in the board page's own storage; and the list's + (on the left of the row above the list, with Hide on the right) offers Add from a folder, Add from a git address and Make one with your agent, each of which opens Settings on Microapps, since the board installs nothing.

**Changed on 2026-12-04 (the product owner):** a widget stays on the cell it is put on, anywhere on Home, instead of Home being packed from the top-left in the widgets' order. `board.json` saves each widget's `column` and `row` (its top-left cell; 5 columns); a file without them, or a place that overlaps an earlier widget, is settled on load. `move_widget` takes a place (`column` and `row`) instead of an `index`, and `add_widget` takes one too; a widget dropped on another of its size swaps with it, and any other it covers goes to the free place nearest its own. The board and the main process settle places with the same functions (`apps/lobby/src/shared/board-places.ts`), so a drag's preview is what is saved, with one `move_widget` per drop. Esc while editing (unless a menu is open, which it closes, or the search box has the focus), or leaving Home while editing (a tab, an app brought to the front, Settings), ends edit mode and puts back the layout it began with, moves, resizes, adds and removals alike, using the same commands; a drag in hand is dropped back first. Done is the only way to keep an edit. While editing, Done takes the Settings gear's place in the bar, 24 px tall, and the gear is hidden; the two crossfade (the gear turns 60° and shrinks as it goes, Done eases in 80 ms later) while the bar's end glides between their widths. A widget has no ⋯ menu any more, so no Size or Reload: Remove is the corner badge, and a widget with more than one size has a resize handle instead, a 4 px arc 2 px outside its bottom-right corner, as iOS's Control Center has. Dragged, the card follows the pointer between its smallest and largest size (a quarter of the way past either), the nearest size is previewed on the grid and saved on release; Esc puts it back, and the arrow keys step through the sizes. A tab's menu no longer offers Open in its own window. Home's + menu is From a folder…, From a Git URL…, a line, then Community apps with "Coming soon", which does nothing yet; no icons, and the + keeps its name beside it while its menu is open. A tab clicked in Settings' bar brings its app to the front under Settings before Settings closes, so Home's tab never lights between the two.

**Carried from Task 24's security review (2026-12-01).** Three things about the navigation guard in `apps/lobby/src/main/host/frames.ts` hold today and must still hold when this task is done:

- The guard checks who starts a frame's first navigation and records where it goes. It does not check that address against the installed microapps. Only the board's own code places a frame, and the board's `frame-src` policy keeps it on a microapp's site. If this task lets anything less trusted than Lobby's own code choose a frame's address, the guard checks the address against the registry as well, with a test.
- Electron does not report back and forward moves or redirects to the guard. The scheme handler never redirects, and a frame can only commit documents on its own site. `scheme.ts` must not start answering with a redirect.
- The guard's record of placed frames is never cleared, so it grows a little with each redraw. A redraw here reuses a widget's frame where it can, and does not rebuild every frame on each change.

**Files:**
- Create: `apps/lobby/src/renderer/board/grid.ts`, `microapps-view.ts`, `apps/lobby/src/renderer/board/grid.test.ts`, `search.test.ts`, `apps/lobby/test/e2e/board.spec.ts`
- Modify: `apps/lobby/src/renderer/board/board.ts`, `board.css`, `index.html`, `apps/lobby/src/main/index.ts`

**Interfaces:**
- Consumes: `window.lobbyBoard` and the fixture microapps from Task 24; the commands of Task 23; the cell sizes and class names approved in Task 11.
- Produces:

```ts
// grid.ts, pure
export function columnsFor(widthPx: number): number;
export function place(widgets: Placed[], columns: number): { id: string; column: number; row: number; columns: number; rows: number }[];
export function indexAt(placed: ReturnType<typeof place>, column: number, row: number): number;   // where a dragged widget would land
// microapps-view.ts, pure part
export function matches(app: { name: string; description: string }, query: string): boolean;
```

A widget wider than the window has columns is drawn at the window's width. `matches` is a plain, case-insensitive search of the name and the description for the query as typed, trimmed; an empty query matches everything.

- [ ] **Step 1: Write the failing unit tests.** Grid: `one column below the approved narrow width, three at the wide one`, `a large widget in a one-column window is one column wide`, `place never overlaps two widgets and leaves no widget out`, as a fast-check property, `indexAt gives the position a drop at that cell would take`. Search: `a query matches the name or the description in any letter case`, `leading and trailing spaces are ignored`, `a query of regular-expression characters such as .* or ( is searched as plain text and does not throw`, `an empty query matches every microapp`.
- [ ] **Step 2: Write the failing end-to-end tests** in `board.spec.ts`:
  - `Add lists the widgets that are not on the board, and choosing one puts it on the board and in board.json`.
  - `a widget's menu has Size, Reload and Remove, and Size offers only the sizes its manifest lists`.
  - `Remove takes the widget off, and the last one leaves the empty board pointing at Add`.
  - `dragging a widget by its handle changes the order, and the order is the same after a restart`.
  - `the handle, the title and the menu belong to the board page: the widget's frame holds none of them`.
  - `the microapps view lists every installed microapp and filters as the person types`.
  - `a microapp whose name and description hold <img src=x onerror=alert(1)> shows those characters in its card, in the add list and in the microapps view, and adds no element`.
  - `the icon route serves only a .svg or .png file with an image type, and 404 for any other file a manifest names as its icon`, a limit the review of Task 24 asked for before the first page loads an icon.
  - `resizing the window from wide to narrow reflows the board to one column`.
  - `a remove_widget that runs while that widget is being dragged redraws the board, and the drop shows no error`.
  - `after a widget's process is killed, the other widget still updates, and Reload brings the first one back with its feed`.
  - `every control is reachable and operable from the keyboard, and a widget can be moved with the keyboard from its menu`.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Build the board to the approved mockup. Every button and every drop calls `run`, and the page redraws only from `onBoard`. Reload replaces the widget's frame element. The main process forgets a frame when it leaves the board's page, so the new frame is recorded afresh.
- [ ] **Step 5:** Run `pnpm --filter lobby test` and `e2e`. Expected: PASS.
- [ ] **Step 6:** Commit with message `feat: the board, add, remove, move and the microapps view`.

### Task 25b: Moving a widget from the keyboard

Split out of Task 25 on 2026-12-02 by the product owner. Arranging Home works only by dragging, so a person who cannot drag cannot reorder it.

**Decided on 2026-12-09:** the product owner chose how it looks: Move earlier and Move later in each widget's menu. There is no pick-up-and-arrow-keys mode.

**Changed on 2026-12-15:** the product owner did not want the menu's "…" button on every widget while arranging. It stays in the Tab order and shows only when Tab reaches it or its menu is open; a pointer drags.

**Files:**
- Modify: `apps/lobby/src/renderer/board/board.ts`, `board.css`, `apps/lobby/test/e2e/board.spec.ts`

**Interfaces:**
- Consumes: `move_widget` from Task 23, which takes a cell since 2026-12-04; `moveTo` from `src/shared/board-places.ts`.

- [ ] **Step 1:** Write the failing end-to-end test in `board.spec.ts`: `a widget can be moved from the keyboard, and its place is the same after a restart`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Build the way the product owner chose. Each move calls `run` with `move_widget`, and the page redraws only from `onBoard`. Focus stays on the moved widget's control after the redraw.
- [ ] **Step 4:** Run `pnpm --filter lobby test` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: moving a widget from the keyboard (Task 25b)`.

### Task 26: Opening a microapp, inside and outside

**Prerequisite:** Task 11's mockup is approved.

**Split on 2026-12-02.** Everything in the main process is Task 26b: `surfaces.ts`, the wiring, the `keeps-state` fixture and the tests that run commands. This task is what the person sees and clicks: the header the board page draws over an open microapp (its name, a way back, the button that opens the menu), opening a microapp by clicking it in the microapps view, and "Bring back into Lobby" there. Its tests are the ones below that click. Where the lists below name `surfaces.ts` or a test that Task 26b already has, they are Task 26b's and are not built again.

**From the reviews of Task 26b (2026-12-02).** The `board:surface` message carries the microapp's name, which its author wrote: the strip shows it as text, never as markup. No end-to-end test yet shows a sessions push reaching a full page; this task adds one, with the glance's full page.

**Files:**
- Create: `apps/lobby/src/main/host/surfaces.ts`, `apps/lobby/test/e2e/surfaces.spec.ts`, `apps/lobby/test/fixtures/microapps/keeps-state/`
- Modify: `apps/lobby/src/main/index.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/renderer/board/board.ts`, `microapps-view.ts`, `board.css`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Surfaces`, `Where` and the commands from Task 23; `policyFor`, `guardNavigation`, `CallerSources`, the library and `window.lobbyBoard` from Task 24; the board of Task 25.
- Produces:

```ts
// host/surfaces.ts
export interface SurfaceHost extends Surfaces {
  microappOf(frame: WebFrameMain | null): string | undefined;   // a full page's main frame, by its recorded token
  current(): { id: string; name: string } | null;               // the one open inside
  onChange(cb: () => void): () => void;
  popUpMenu(): void;                                            // the macOS menu of the one open inside
  processes(): Map<number, string>;                             // operating-system process id to microapp id, for Task 30
}
export function createSurfaces(deps: { window: BrowserWindow; registry: MicroappRegistry; headerHeight: number }): SurfaceHost;
// window.lobbyBoard gains
onSurface(cb: (open: { id: string; name: string } | null) => void): () => void;
surfaceMenu(): void;
```

A full page is a `WebContentsView` with the preload of Task 24, `sandbox: true`, context isolation and no Node. Every response a full page loads from its microapp's site carries `sandbox allow-scripts` in its policy, not only the HTML ones (from the review of Task 24). Inside, it covers the board below a header of `headerHeight` that the board page draws: the microapp's name, a way back, and a button that opens the macOS menu with "Open in its own window" and "Close". Outside, the same view is moved, not reloaded, into a window of its own with macOS's title bar showing the microapp's name; Lobby's application menu and the microapps view offer "Bring back into Lobby", and closing the window closes the microapp. One microapp is open inside at a time: opening a second closes the first. Any number can be outside. A closed page is destroyed. The library answers a full page under the same rule as a widget: the main frame's recorded token must match.

- [ ] **Step 1: Write the fixture** `keeps-state`: a page with a text field and a counter that a button raises.
- [ ] **Step 2: Write the failing end-to-end tests** in `surfaces.spec.ts`:
  - `clicking a microapp in the microapps view opens its page inside Lobby under a header with its name`.
  - `the way back closes it and the board is as it was`.
  - `a microapp's name that holds markup shows as characters in the header and in the outside window's title`.
  - `opening a second microapp inside closes the first`.
  - `Open in its own window moves it out with its typed text and its counter kept, and Bring back moves it in with both kept`.
  - `closing the outside window closes the microapp, and list_microapps says open no`.
  - `open_microapp with where outside opens it outside without it ever being inside`.
  - `a full page has an opaque origin and no storage, cannot leave its site, and its sessions read is refused without the permission`.
  - `after a full page is closed its process is gone`, by its process id.
  - `nothing opens outside unless outside was asked for`.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Implement `surfaces.ts`, pass it to `createCommands` in place of the refusing one, and draw the header on the board page.
- [ ] **Step 5:** Run `pnpm --filter lobby test` and `e2e`. Expected: PASS.
- [ ] **Step 6:** Commit with message `feat: a microapp opens inside lobby or in its own window`.

### Task 26b: A microapp's page, from the main process

Split out of Task 26 on 2026-12-02: everything about a microapp's full page that happens in the main process. Its tests open and move pages by running the board's commands, so nothing here draws on the board page.

**Files:**
- Create: `apps/lobby/src/main/host/surfaces.ts`, `surfaces.test.ts`, `apps/lobby/test/e2e/surfaces.spec.ts`, `apps/lobby/test/fixtures/microapps/keeps-state/`
- Modify: `apps/lobby/src/main/index.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/main/host/scheme.ts`, `apps/lobby/src/main/host/callers.ts`, `apps/lobby/src/preload/lobby.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `Surfaces`, `Where` and the commands from Task 23; `policyFor`, `guardNavigation`, `CallerSources`, the library and `window.lobbyBoard` from Task 24.
- Produces: `SurfaceHost`, `createSurfaces`, and `onSurface` and `surfaceMenu` on `window.lobbyBoard`, exactly as Task 26 writes them, and:

```ts
// The strip an open page sits below is the board's bar: its height, from where macOS put the traffic lights, is passed in as headerHeight (Task 11, ADR 0028).
```

Everything Task 26 says about a full page holds here: a `WebContentsView` with the preload of Task 24, `sandbox: true`, context isolation and no Node; inside, it covers the board below the board's bar; outside, the same view is moved, not reloaded, into a window of its own whose macOS title is the microapp's name; one inside at a time, any number outside; a closed page is destroyed; the library answers a full page only when its main frame's recorded token matches; and every response a full page loads from its microapp's site carries `sandbox allow-scripts`. `popUpMenu` shows a macOS menu with "Open in its own window" and "Close", and Lobby's application menu offers "Bring back into Lobby" while a microapp is outside. `index.ts` passes the real surfaces to `createCommands` in place of the refusing one.

- [ ] **Step 1: Write the fixture** `keeps-state`: a page with a text field and a counter that a button raises.
- [ ] **Step 2: Write the failing tests.** In `surfaces.spec.ts`, with every open, move and close done by `window.lobbyBoard.run` from the board page:
  - `open_microapp opens the page inside Lobby below the board's bar, and list_microapps says open inside`.
  - `close_microapp destroys it: its process is gone, and the board is as it was`.
  - `opening a second microapp inside closes the first`.
  - `open_microapp with where outside, on a page that is inside, moves it out with its typed text and its counter kept, and where inside moves it back with both kept`.
  - `closing the outside window closes the microapp, and list_microapps says open no`.
  - `open_microapp with where outside opens it outside without it ever being inside`.
  - `nothing opens outside unless outside was asked for`.
  - `a full page has an opaque origin and no storage, cannot leave its site in three attempts, and its sessions read is refused without the permission`.
  - `every response a full page loads carries sandbox allow-scripts, the stylesheet and the script too`.
  - `onSurface tells the board which microapp is open inside, and null when none is`.
  - `the outside window's title is the microapp's name, and a name that holds markup shows as those characters`.
  - `a library call from a page that was closed and opened again is answered, and one from the old document is not`.

  In `surfaces.test.ts`: `the menu of an inside microapp offers Open in its own window and Close, and each runs its command`, and `the application menu offers Bring back into Lobby only while a microapp is outside`.
- [ ] **Step 3:** Run `pnpm --filter lobby test surfaces` and `e2e`. Expected: FAIL.
- [ ] **Step 4:** Implement `surfaces.ts` and the wiring.
- [ ] **Step 5:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 6:** Commit with message `feat: a microapp's page opens inside lobby or in its own window, from the main process`.

### Task 27: The glance microapp

**Taken out on 2026-12-09** by the product owner ([ADR 0051](../../adr/0051-no-session-glance-and-no-task-of-the-persons-own.md)): `microapps/glance` and `glance.spec.ts` are deleted, and a new profile's home is the calendar, Footprint and Local servers. The sessions service, the hook endpoint and the `sessions` permission stay.

**Prerequisite:** Task 11's mockup is approved.

**Files:**
- Create: `microapps/glance/lobby.json`, `widget.html`, `widget.js`, `page.html`, `page.js`, `glance.css`
- Create: `apps/lobby/test/e2e/glance.spec.ts`
- Already there from Task 27b: `microapps/glance/rows.js` and its unit tests. This task uses it and does not rewrite it.

**Interfaces:**
- Consumes: `rows.js` from Task 27b; `window.lobby` and the `/_lobby/` files from Task 24; the widget card of Task 25; the full page of Task 26; the settings view of Task 28, which the widget's button opens.
- Produces, in `rows.js`, which both pages import and which imports nothing:

```js
export const LABELS = { running: "Running", waiting: "Waiting", idle: "Idle", finished: "Finished", stale: "Stale" };
export function needsYouRows(records);  // waiting, then idle, then finished; newest first inside each
export function allRows(records);       // every session, newest first
export function emptyMessage(feed);     // one of the three sentences below, or null when there are rows
```

A row is `{ key, title, label, detail, canCopy }`. `title` is the session's title, or the last part of its folder when it has none. `detail` is the waiting tool's name for a waiting session, "Waiting for your next message" for an idle one, and empty otherwise. `canCopy` is true for a Claude Code session. The three sentences are "Nothing needs you", "No harness is connected" and "Lobby's access to your sessions is switched off for this microapp".

The manifest: `id` `glance`, name "Session glance", a widget in sizes small and medium, a page, and the `sessions` permission. The widget is titled "Needs you". Every piece of text from a session is put on the page as text, never as markup.

- [ ] **Step 1: Write the failing unit tests** in `glance-rows.test.js`: `needsYouRows keeps only waiting, idle and finished sessions, waiting first`, `a waiting row's detail is the tool's name`, `an idle row's detail is Waiting for your next message`, `a session with no title is titled by the last part of its folder`, `canCopy is true only for Claude Code`, `allRows keeps stale and running sessions`, `emptyMessage: not granted, then no harness receiving or installed, then nothing needs you, in that order of precedence`.
- [ ] **Step 2: Write the failing end-to-end tests** in `glance.spec.ts`, with the repository's own `microapps/` folder:
  - `a first start shows the Needs you widget on the board`.
  - `a PermissionRequest fixture posted by the forwarding script shows as Waiting with the tool's name within 500 ms, and SessionEnd removes it`.
  - `a Stop fixture with a session_title shows as Idle with Waiting for your next message`.
  - `no tool input from the fixture is anywhere in the widget's text`.
  - `a title of <img src=x onerror=alert(1)> shows as those characters and adds no element`.
  - `Copy resume command puts claude --resume <sessionId> on the clipboard`.
  - `with no harness connected the widget says so, and its button opens settings`.
  - `the full page lists every session with its status, harness, origin and folder, stale ones marked`.
  - `with the sessions permission switched off the widget says access is switched off and shows no session`.
  - `the glance's files are loaded with no build step: the folder holds no generated file`.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Write the microapp to the approved mockup, with the session row, Needs you and status pill pieces of `components.css`.
- [ ] **Step 5:** Run `pnpm --filter lobby test` and `e2e`. Expected: PASS.
- [ ] **Step 6:** Commit with message `feat: the session glance as a microapp`.

### Task 27b: The glance's rows

**Taken out on 2026-12-09** by the product owner ([ADR 0051](../../adr/0051-no-session-glance-and-no-task-of-the-persons-own.md)): `rows.js` and `glance-rows.test.js` are deleted with the glance.

Split out of Task 27 on 2026-12-01: the part of the glance that decides what is shown, with nothing about how it looks. No page, no manifest and no stylesheet here.

**Files:**
- Create: `microapps/glance/rows.js`, `apps/lobby/test/glance-rows.test.js`

**Interfaces:**
- Consumes: nothing from another task. `rows.js` imports nothing, because a microapp's files cannot reach the app's code. It takes records in the shape of `SessionRecord` and a feed in the shape of the host's `SessionsFeed`: `{ granted, records, harnesses: [{ id, state }] }`, where `state` is `not-installed`, `installed-silent` or `receiving`.
- Produces, in `rows.js`, exactly what Task 27 lists for it:

```js
export const LABELS = { running: "Running", waiting: "Waiting", idle: "Idle", finished: "Finished", stale: "Stale" };
export function needsYouRows(records);  // waiting, then idle, then finished; newest first inside each
export function allRows(records);       // every session, newest first
export function emptyMessage(feed);     // one of the three sentences, or null when there are rows
```

A row is `{ key, title, status, label, detail, canCopy }`. `title` is the session's title, or the last part of its folder when it has none. `label` is `LABELS[status]`. `detail` is the waiting tool's name for a waiting session that has one, "Waiting for your next message" for an idle one, and empty otherwise. `canCopy` is true for a Claude Code session. The three sentences are "Nothing needs you", "No harness is connected" and "Lobby's access to your sessions is switched off for this microapp". Every function returns new objects and changes nothing it was given. Nothing here builds markup: a row's text is plain strings for the page to put in as text.

- [ ] **Step 1: Write the failing tests** in `glance-rows.test.js`: `needsYouRows keeps only waiting, idle and finished sessions, waiting first`, `inside one status the newest event comes first`, `a waiting row's detail is the tool's name, and empty when the record has none`, `an idle row's detail is Waiting for your next message`, `a session with no title is titled by the last part of its folder, and a folder that ends in a slash still gives a name`, `canCopy is true only for Claude Code`, `allRows keeps stale and running sessions, newest first`, `emptyMessage: not granted wins, then no harness that is installed-silent or receiving, then nothing needs you, and null when a row exists`, `a title of <img src=x onerror=alert(1)> comes back as those same characters`, `an empty list, and records with fields missing, give rows or an empty list and never throw`, `the input array and its records are not changed`.
- [ ] **Step 2:** Run `pnpm --filter lobby test glance-rows`. Expected: FAIL.
- [ ] **Step 3:** Write `rows.js`. Run the tests. Expected: PASS.
- [ ] **Step 4:** Run `pnpm --filter lobby typecheck` and `test`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: the glance's rows, what needs you and in what order`.

### Task 28: The settings view

**Prerequisite:** Task 11's mockup is approved.

**Built on 2026-12-02, in the running app, as Home was.** The product owner asked for a sidebar on the left and the section on the right, in Home's look, and approved page 8 of the early design draft (a microapp's permissions in settings). Where it differs from this task as written:
- The page has Home's bar, with the Home tab and a Settings tab; the tab's close, the Home tab and Esc close settings. The page reads the bar's size from a new settings call, `chrome()`, with `onFullScreen()`, as the board does.
- The sidebar holds Agents and Microapps. Agents has the Claude Code row (Codex and Cursor are not listed until their connectors exist) and the task model. The opens line is the sidebar's last line.
- Microapps lists every installed microapp; each opens its own page with its permissions and their switches, its folders, its tasks an hour, the programs it runs without asking, and Remove. Those parts of Task 65 are built here. Task 65 keeps Check for update and Review again, which lead to Task 64's review.
- The "Let my agent operate Lobby" switch is Task 29's and is not on the page yet.

**Split on 2026-12-02.** The view, its preload, every call and their tests are Task 28b, which leaves a bare page. This task replaces that page with the real one, to the mockup: the harness rows with the plan text and the confirm step, the model field, the opens line and the permission switches. Its tests are the ones below that a person's clicks drive. Where the lists below name `view.ts`, the preload or a test that Task 28b already has, they are Task 28b's and are not built again.

**From the reviews of Task 28b (2026-12-02).** Two things the page must do:

- Show a harness's status reason and the plan text as text, never as markup. Both can hold words that came from outside Lobby.
- Any widget, and since Task 26b any full page inside or outside, can open the settings view at any moment, over the whole window. So the confirm step of a harness row is never the first thing under the person's pointer when the view opens, and a click that landed while the view was opening confirms nothing. Pinned by a test.

**Files:**
- Create: `apps/lobby/src/main/settings/view.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/renderer/settings/index.html`, `settings.ts`, `settings.css`, `apps/lobby/test/e2e/settings.spec.ts`
- Modify: `apps/lobby/src/main/index.ts`, `apps/lobby/src/main/host/scheme.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/electron.vite.config.ts`, `apps/lobby/src/shared/ipc.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `SettingsView`, `window.lobbySettings` and the bare page from Task 28b; `SessionsService` and `openedDays` from Task 22; `Grants` and `MicroappRegistry` from Task 23; the scheme, `handleFor` and `openSettings` on both globals from Task 24.
- Produces:

```ts
// settings/view.ts
export interface SettingsView { open(): void; close(): void; isOpen(): boolean }
export function createSettingsView(deps: { window: BrowserWindow; sessions: SessionsService; registry: MicroappRegistry; grants: Grants; dir: string; today(): string }): SettingsView;
// window.lobbySettings, in the settings view only
interface SettingsApi {
  harnessStatus(): Promise<HarnessStatus[]>;
  onHarnessStatus(cb: (all: HarnessStatus[]) => void): () => void;
  harnessPlan(id: HarnessId): Promise<string>;
  harnessConnect(id: HarnessId): Promise<HarnessStatus>;
  harnessDisconnect(id: HarnessId): Promise<HarnessStatus>;
  taskModel(): Promise<string>;
  setTaskModel(model: string): Promise<void>;
  openedDays(): Promise<{ last14: number }>;
  microapps(): Promise<{ id: string; name: string; permissions: { name: PermissionName; on: boolean }[] }[]>;
  setPermission(id: string, name: PermissionName, on: boolean): Promise<void>;
  close(): void;
}
```

The view is a `WebContentsView` over the whole window with its own preload, served from `lobby-app://settings/` under a policy that allows only its own site. It exists only while open and is destroyed on close. Every settings call is registered with `handleFor("settings", ...)`, and a settings caller is that view's main frame while it is on `lobby-app://settings/`.

- [ ] **Step 1: Write the failing end-to-end tests** in `settings.spec.ts`, against a temp config folder and a temp settings file:
  - `the gear on the board opens settings, and Close destroys it: its process is gone`.
  - `Connect shows the plan text and installs only after the person confirms`, and `Disconnect removes the entries`, both asserted on the temp settings file.
  - `a harness row reads not connected, then connected with no event yet, then receiving after one posted event, without reopening settings`.
  - `the model field shows the saved task model, and a change is in config.json after a restart`.
  - `the opens line reads Opened on N of the last 14 days`.
  - `window.lobbySettings is undefined in the board's frame and in a widget's frame`, and a unit test beside `view.ts`: `every settings channel is registered for the settings caller only`.
  - `the settings page's globals hold no board call`, and `the board's hold no settings call`.
  - `a widget's openSettings shows the view and does nothing else`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement the view, its preload and its page to the approved mockup, with the settings row piece of `components.css`. Wire `openSettings` on both globals.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: The permission switches. This step can be dropped without changing anything else.** Add the failing tests, with the `sessions-probe` fixture of Task 24 as the microapp: `settings lists the probe with a sessions switch that is on`, `switching it off sends the probe's widget a feed that is not granted at once`, and `the switch is still off after a restart`. Add `a microapp's name that holds markup shows as characters in the list`. Build the list. Run the tests. Expected: PASS.
- [ ] **Step 6:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 7:** Commit with message `feat: the settings view`.

### Task 28b: The settings view, from the main process

Split out of Task 28 on 2026-12-02: the view, its preload and every call it offers, with a bare page that holds only the word "Settings" and a Close button. The real page, to the mockup, is Task 28.

**Files:**
- Create: `apps/lobby/src/main/settings/view.ts`, `view.test.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/renderer/settings/index.html`, `settings.ts`, `apps/lobby/test/e2e/settings-view.spec.ts`
- Modify: `apps/lobby/src/main/index.ts`, `apps/lobby/src/main/host/scheme.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/main/host/callers.ts`, `apps/lobby/electron.vite.config.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/test/e2e/built-app.spec.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `SessionsService` and `openedDays` from Task 22; `Grants` and `MicroappRegistry` from Task 23; the scheme, `handleFor`, `CallerSources` and `openSettings` on both globals from Task 24.
- Produces: `SettingsView`, `createSettingsView` and `window.lobbySettings`, exactly as Task 28 writes them.

The view is a `WebContentsView` over the whole window with its own preload, served from `lobby-app://settings/` under a policy that allows only its own site. It exists only while open and is destroyed on close. Every settings call is registered with `handleFor("settings", ...)`, and a settings caller is that view's main frame while it is on `lobby-app://settings/`. `harnessConnect` is the confirmed action: showing the plan text and asking first is the page's job, in Task 28. The settings preload is a second built file, and it too requires nothing but `electron`. The claude settings path comes from `LOBBY_CLAUDE_SETTINGS` when set, and no test leaves it unset.

- [ ] **Step 1: Write the failing tests.** In `settings-view.spec.ts`, against temp folders, calling `window.lobbySettings` inside the view's page from the main process:
  - `openSettings from the board shows the view over the whole window, and Close destroys it: its process is gone`.
  - `a widget's openSettings shows the view and does nothing else`.
  - `window.lobbySettings is undefined in the board's frame and in a widget's frame, and the settings view has neither lobbyBoard nor lobby`.
  - `harnessConnect changes the temp settings file only as harnessPlan said, and harnessDisconnect removes the entries`.
  - `onHarnessStatus fires when one posted event moves a harness from connected with no event yet to receiving`.
  - `setTaskModel is in config.json after a restart`, and `openedDays gives the count from opens.log`.
  - `microapps lists each installed microapp with the permissions it declares and whether each is on`.
  - `setPermission switches the probe's sessions permission off, its widget gets a feed that is not granted at once, and it is still off after a restart`.
  - `setPermission for a permission the microapp does not declare is refused and nothing is saved`.
  - `the settings page cannot leave lobby-app://settings/`.

  In `view.test.ts`: `every settings channel is registered for the settings caller only`. In `built-app.spec.ts`: `the settings preload requires nothing but electron`.
- [ ] **Step 2:** Run `pnpm --filter lobby test view` and `e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement the view, its preload, the calls and the bare page. Wire `openSettings` on both globals.
- [ ] **Step 4:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: the settings view and its calls, with a bare page`.

### Task 29: The Lobby connector

**Prerequisite:** `docs/experiments/08-agent-tools.md` starts with `Result: PASS`. If `Terminal:` says FAIL, this task is not built: report it. If `Desktop:` says FAIL, build it and have settings say that it covers terminal sessions.

**Split on 2026-12-01.** The tools, the connector's server and the two config fields are Task 31, which has no page and is built first. This task keeps the installer, the switch in settings, starting and stopping the server with that switch, and the end-to-end tests. Where the lists below name `tools.ts`, the tools' tests or the config fields, they are Task 31's and are not built again here.

**Split again on 2026-12-02.** The bridge, the installer, the switch as a service, the one-shot path and the config save are Task 29b, which has no page and is built first. This task keeps what needs settings and the running app: the calls on `window.lobbySettings`, the switch in the settings page, `start()` at Lobby's start, and the end-to-end tests. Its end-to-end tests start the app with a temp `CLAUDE_CONFIG_DIR` and the stand-in program of Task 29b, and one test proves that. Where the text below describes the installer editing a file, a backup beside it or `LOBBY_CLAUDE_MCP_CONFIG`, Task 29b's text replaces it.

**From the security review of Task 29b (2026-12-02).** One window is still open (threat-model row 49): after a hard crash, the bridge's address file stays until Lobby's next start, so a tool call in that window can reach a program that took the port, and its reply comes back as the result. Close it before the switch is offered, by having the bridge check that it reached Lobby before it sends the secret path (for example a per-start value the server proves it knows), or by moving the connector to a socket file in Lobby's own 0700 folder, which no other account can open. Prototype the choice and record what was seen.

**From the review of Task 31.** `sessions.ts` writes back its own copy of the config, loaded at start. That write would drop the connector's port and token, and the next `ensureConnectorAddress` would make new ones, so the address a harness holds would stop working. Close that first: every save keeps the connector's fields, pinned by a test that a task-model change after `ensureConnectorAddress` leaves both as they were.

**To re-plan before this task is built.** The terminal half of experiment 8 (`docs/experiments/08-agent-tools.md`, 2026-12-01) changes three things below, and the desktop half may change more:

- **Lobby does not edit the file.** Claude Code keeps user-scope servers in a file it rewrites and backs up itself while sessions run, and it has commands of its own that add and remove a server under a lock. So the installer runs the harness's own command, and the tests below that assume Lobby edits a file (the backup beside it, every other key byte-for-byte, `LOBBY_CLAUDE_MCP_CONFIG`) are replaced by tests against a temp configuration folder.
- **The entry is the command form.** The address form shows the secret in the harness's own listing and copies it into the harness's backups.
- **The bridge must survive Lobby starting late.** A session that started while Lobby was closed did not get the tools back in either form after more than about a minute. The bridge has to answer the opening exchange itself and look up Lobby's address at each call. Tested in experiment 8: a bridge that answered `initialize` and `tools/list` itself and re-read the address file at each call stayed connected with Lobby down, returned a tool error, and worked on the next turn once Lobby was up (10 s and 90 s late, and after a move to a new port); `claude -p` only, see "The bridge that answers the opening exchange itself" in `docs/experiments/08-agent-tools.md`.

**Files:**
- Create: `apps/lobby/src/main/connector/tools.ts`, `installer.ts`, a `.test.ts` beside each, `apps/lobby/test/e2e/connector.spec.ts`, `apps/lobby/test/fixtures/claude-code/mcp-config.json` (a scrubbed sample of the real file's structure, from Task 21)
- Modify: `apps/lobby/src/main/config.ts`, `config.test.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/src/main/settings/view.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/renderer/settings/settings.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `AgentConnector`, `AgentStatus` and `createAgentConnector` from Task 29b; `connectorTools`, `startConnectorServer` and `ensureConnectorAddress` from Task 31; `startMcpServer`, `McpTool` and `McpToolResult` from Task 20; `Commands` and `COMMAND_NAMES` from Task 23; `SurfaceHost` from Task 26b, so that `open_microapp` really opens a page; the settings view from Task 28; the six first lines of the result of Task 21.
- Produces:

```ts
// connector/tools.ts
export function connectorTools(): McpTool[];                 // one per name in COMMAND_NAMES, in that order
export function callConnectorTool(commands: Commands, name: string, args: Record<string, unknown>): Promise<McpToolResult>;
// connector/installer.ts, the same shape as the hook installer
export interface AgentInstaller { isInstalled(): Promise<boolean>; plan(): Promise<string>; install(): Promise<void>; remove(): Promise<void> }
export function claudeCodeAgentInstaller(opts: { configPath: string; supportDir: string }): AgentInstaller;
// config.ts: LobbyConfig gains
connectorPort?: number; connectorToken?: string;             // token: 64 hex chars; both absent until a switch is first turned on
// window.lobbySettings gains
agentStatus(id: HarnessId): Promise<{ on: boolean; reachable: boolean; reason?: string; covers: "terminal and desktop" | "terminal" }>;
agentPlan(id: HarnessId): Promise<string>;
agentConnect(id: HarnessId): Promise<void>;
agentDisconnect(id: HarnessId): Promise<void>;
```

The server is named `lobby` in the harness's configuration. A tool's name is its command's name, its description is one plain sentence, and its input schema is the command's input from Task 23's table. A tool's result is the command's `Result` as JSON text, with `isError` when it was refused. The server runs on `connectorPort` and answers only the path that ends in `connectorToken`. It listens only while at least one harness's switch is on.

The entry's form, the file and the way it is added are the ones the result of Task 21 names. Whatever the form, the entry is recognisable as Lobby's by one fixed marker, `install` is idempotent and, the first time only, keeps a copy of the file as it was beside it, as `<file name>.lobby-backup`, the way the hook installer does. `remove` takes out exactly Lobby's entry and nothing else, and a file that is not valid is left untouched with a plain message. The config path comes from `LOBBY_CLAUDE_MCP_CONFIG` when set, which is how tests stay off the real file.

- [ ] **Step 1: Write the failing unit tests.**
  - Tools: `connectorTools names the eight commands and nothing else`, `no tool's name or description mentions a harness, a setting or a permission`, `a refused command comes back with isError and its reason`, `a name outside COMMAND_NAMES is refused without reaching a command`, `list_microapps through the tool equals the command's own value`.
  - Installer, against the fixture and temp files: `install adds one entry and every other key of the file is byte-for-byte as it was`, `install twice leaves one entry`, `the first install keeps a backup of the file as it was, and a second install does not overwrite it`, `remove leaves the file equal to what it was before install`, `a missing file is handled as the result of Task 21 says`, `a file that is not valid JSON is left untouched and the error names no content`, `plan names exactly what install then adds`, `the secret is never on a command line`.
  - Config: `a config.json written before this task loads, and gets a connector port and token only when a switch is first turned on`.
- [ ] **Step 2: Write the failing end-to-end tests** in `connector.spec.ts`, with the MCP library's client as the agent:
  - `with the switch off nothing listens on the connector port`.
  - `turning the switch on shows the plan text, and installs and starts listening only after the person confirms`.
  - `the client lists eight tools, and add_widget through it puts the widget on the board the person is looking at`.
  - `open_microapp through it opens the page inside Lobby`.
  - `a request with the wrong token, an Origin header or a foreign Host gets no tool`.
  - `turning the switch off removes the entry and stops listening`.
  - `when the connector port is taken at start, which startMcpServer reports as EADDRINUSE, settings says the connector is not reachable and why, and the harness's file is not rewritten`.
  - `the switch is separate from the hooks switch: either can be on without the other`.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Implement the tools, the installer, the config fields and the switch in settings, "Let my agent operate Lobby".
- [ ] **Step 5:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 6:** Commit with message `feat: the lobby connector, the board's commands as the agent's tools`.

### Task 29b: The connector's bridge, installer and switch, from the main process

Split out of Task 29 on 2026-12-02, after the second terminal run of experiment 8 (`docs/experiments/08-agent-tools.md`, "The bridge that answers the opening exchange itself"). This is everything of the Lobby connector that needs no page and no harness file. It wires nothing into `index.ts`, the preload or settings: Task 29 does that. So after this task the switch exists as a service that only tests call.

**Prerequisite:** `docs/experiments/08-agent-tools.md` says `Terminal: PASS` and `Form: command`.

**Files:**
- Create: `apps/lobby/src/main/connector/bridge.ts`, `installer.ts`, `agent.ts`, a `.test.ts` beside each, `apps/lobby/src/main/connector/installer.live.test.ts`, `apps/lobby/test/fakes/claude-mcp.mjs`
- Modify: `apps/lobby/src/main/mcp/server.ts`, `server.test.ts`, `apps/lobby/src/main/connector/server.ts`, `server.test.ts`, `apps/lobby/src/main/config.ts`, `config.test.ts`, `apps/lobby/src/main/sessions.ts`, its test, `AGENTS.md`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `connectorTools`, `startConnectorServer` and `ensureConnectorAddress` from Task 31; `startMcpServer`, `McpTool` and `McpServerOptions` from Task 20; `Commands` from Task 23; `resolveProgram` from Task 12; `writePrivate` in `private-file.ts`; the five answers of experiment 8's second terminal run.
- Produces:

```ts
// mcp/server.ts: McpServerOptions gains
oneShot?(scope: string): boolean;   // true: a tools/call with no session id is answered at once, as one JSON reply, and makes no session
// connector/bridge.ts
export const BRIDGE_FILE = "lobby-bridge.sh";
export const BRIDGE_ADDRESS_FILE = "connector-address";
export const BRIDGE_DOWN = "Lobby is not running or not reachable";
export function bridgeScript(tools: McpTool[]): string;                              // pure: the whole script, the tool list inside it
export function writeBridge(supportDir: string, tools: McpTool[]): Promise<string>;  // the script's path; mode 0700; rewritten only when its text differs
export function writeBridgeAddress(supportDir: string, url: string | null): Promise<void>; // mode 0600; null removes the file
// connector/installer.ts
export interface AgentInstaller { isInstalled(): Promise<boolean>; plan(): Promise<string>; install(): Promise<void>; remove(): Promise<void> }
export function claudeCodeAgentInstaller(opts: { program(): Promise<string | null>; env: NodeJS.ProcessEnv; bridgePath: string }): AgentInstaller;
// connector/agent.ts
export interface AgentStatus { on: boolean; reachable: boolean; reason?: string; covers: "terminal and desktop" | "terminal" }
export interface AgentConnector {
  status(id: HarnessId): Promise<AgentStatus>;
  plan(id: HarnessId): Promise<string>;
  connect(id: HarnessId): Promise<void>;
  disconnect(id: HarnessId): Promise<void>;
  start(): Promise<void>;                                   // at Lobby's start: listens only if a saved switch is on, and starts no program
  close(): Promise<void>;
}
export function createAgentConnector(deps: { dir: string; commands: Commands; installers: Partial<Record<HarnessId, AgentInstaller>> }): AgentConnector;
// config.ts: LobbyConfig gains
agentOn?: HarnessId[];                                      // the harnesses whose "Let my agent operate Lobby" switch is on
```

**The bridge.** The harness starts it as a server that speaks MCP on its standard input and output, one JSON object per line. It is a `bash` script that Lobby writes into its own support folder, and it uses only what every Mac has: `/bin/bash`, `cat`, `printf`, `sed`, `awk` and `/usr/bin/curl`, with `PATH` set to `/usr/bin:/bin` at its top. It never calls `node`, `jq` or `python3`.

- It answers `initialize` itself, with the protocol version the client asked for, the `tools` capability and the server name `lobby`. It answers `ping` and `tools/list` itself, ignores a message with no `id`, and answers any other method with JSON-RPC error -32601.
- The tool list inside the script is `connectorTools()` as JSON, put there by `bridgeScript`. It is never copied by hand, and a test compares what the running script lists with `connectorTools()`.
- It finds `id` and `method` among the message's top-level keys only, with a scanner that tracks nesting and strings. The harness writes `id` after the nested `params`, and a first key found anywhere was the experiment's one failure.
- For `tools/call` it reads `connector-address` beside it at that moment and sends the line to that address with `curl`. The address reaches `curl` through a `-K` file descriptor and is never on a command line. It waits 2 seconds to connect and 120 seconds in all.
- When the address file is missing, `curl` fails or the reply is empty, it returns a tool result with `isError: true` and the text of `BRIDGE_DOWN`. It never returns a protocol error for that, so the harness keeps the server connected and the next call works once Lobby is up.
- Nothing from a message is ever run or expanded by the shell. A message reaches `awk`, `sed` and `curl` on their standard input only.

**The one-shot path.** Lobby's MCP server refuses a `tools/call` that carries no session id, and the bridge holds no session. So `startConnectorServer` passes `oneShot: () => true`: a `tools/call` posted to the connector's address with no session id is checked like any other request (the secret path, no `Origin`, the `Host`), answered with one `application/json` body holding the JSON-RPC result, and makes no session. Every other request is answered as before, and the replay of the recorded exchange passes unchanged. The approval tool's server does not set `oneShot`.

**The installer.** It never opens the harness's file. It runs the harness's own program, found by `resolveProgram("claude", env)`, with the environment it was given, a 10 second limit on each run, and no shell:

- `install` adds a user-scope server named `lobby` whose entry is the command form: the bridge's path and nothing else. No port and no secret is in it. If a server named `lobby` is already there and its command is the bridge's path, it does nothing. If one is there with any other command, it refuses with a plain message and changes nothing.
- `remove` takes the entry out only when its command is the bridge's path.
- `isInstalled` asks the program for the `lobby` entry and is true only for the bridge's path.
- `plan` is the text settings will show before the person confirms: the exact command line `install` runs, and the entry it adds.
- When the program is not found or a run fails, the error is one plain sentence that names no file content.

Step 1 settles the exact command lines from the installed program's own help, because experiment 8 read them from the help and never ran them.

**The switch.** `createAgentConnector` is the only owner of the connector's server.

- `connect(id)`, in this order: `ensureConnectorAddress`, start the server, `writeBridge`, `writeBridgeAddress`, `install`, then save `id` in `agentOn`. If the port is taken, nothing after that step runs, the harness's program is never started, and `status` says not reachable and why. If `install` fails, the server is closed again when no other switch is on, the address file is removed, and `agentOn` is unchanged.
- `disconnect(id)`: `remove`, take `id` out of `agentOn`, and when no switch is left on, close the server and remove the address file. If `remove` fails, the switch still goes off and the server still closes; the error names the command the person can run to take the entry out.
- `start()`: when `agentOn` is not empty, it starts the server, rewrites the bridge if its text differs, and writes the address file. It starts no program, so Lobby's start does not wait on the harness.
- `status(id)` reads `agentOn` and the server. It starts no program either. `covers` is the constant `"terminal"` until the desktop half of experiment 8 says PASS; Task 29 changes it then.
- An id with no installer is refused with "Lobby cannot connect an agent for this harness yet". Calls run one after another.

**The config save.** `sessions.ts` writes back its own copy of the config, loaded at start, which would drop `connectorPort`, `connectorToken` and `agentOn`. Every save there keeps what is on disk for those three fields.

**Tests never touch the real harness.** Unit tests use `test/fakes/claude-mcp.mjs`, a stand-in for the harness's program that understands only the three `mcp` commands of Step 1 and keeps its entries in a JSON file in a temp folder. The live test uses the real program with `CLAUDE_CONFIG_DIR` set to a new temp folder, runs only when `LOBBY_LIVE=1`, and refuses to run when that variable does not point inside the system's temp folder. It spends no model run. `AGENTS.md` names a temp `CLAUDE_CONFIG_DIR` as the installer's test seam, in place of `LOBBY_CLAUDE_MCP_CONFIG`, which no code reads.

- [ ] **Step 1: Settle the command lines.** Read `claude mcp add-json --help`, `claude mcp get --help` and `claude mcp remove --help` from the installed program. Write the three exact forms into a comment at the top of `installer.ts`: how the entry's JSON is passed, how user scope is named, and what `get` prints and exits with for a name that is there and one that is not. If the help offers no way to add a command-form entry at user scope, stop and report it.
- [ ] **Step 2: Write the failing unit tests.**
  - One-shot: `a tools/call with no session id on a one-shot scope gets one JSON reply and makes no session`, `the same request on a scope without oneShot is refused as before`, `a one-shot call with a wrong secret, an Origin header or a foreign Host gets no tool`, `the recorded exchange replays unchanged`.
  - Bridge, run under `/bin/bash` against a real `startConnectorServer` on loopback: `tools/list from the bridge equals connectorTools()`, `initialize echoes the protocol version asked for`, `a message with no id gets no reply`, `an id written after nested params is found`, `an "id" and a "method" inside params or inside a string are not taken for the message's own`, `a string id comes back as the same string`, `an unknown method gets -32601`, `tools/call through the bridge runs the command and returns its result as one line`, `with no address file a call returns BRIDGE_DOWN as a tool error and the next call works once the file is there`, `with the server closed a call returns BRIDGE_DOWN, and after it starts on another port and the address file is rewritten the next call works`, `arguments that hold $( ), backticks, quotes and a semicolon run nothing: the marker file they name is never made`, `the secret is in no command line while a call is held`, `the script holds no secret and no port`, `the script calls no node, jq or python`, `writeBridge makes the file 0700 and leaves an identical file untouched`, `writeBridgeAddress makes the file 0600 and null removes it`.
  - Installer, against the fake program: `install adds one lobby entry at user scope whose command is the bridge's path`, `install twice leaves one entry and runs no second add`, `a lobby entry with another command is left as it is and install refuses`, `remove takes out Lobby's entry and leaves every other entry as it was`, `remove leaves a lobby entry with another command alone`, `plan names exactly the command line install then runs`, `no secret and no port is in any argument, in the standard input or in the entry`, `a program that is not found gives one plain sentence`, `a run that takes longer than the limit is stopped and reported`.
  - Switch: `with no switch on nothing listens and start() starts no server`, `connect starts the server, writes the bridge and the address, installs, and saves the switch`, `a taken port: not reachable with the reason, and the harness's program is never run`, `a failed install closes the server again and saves nothing`, `disconnect removes the entry, closes the server and removes the address file`, `a failed remove still turns the switch off and names the command to run`, `start() with a saved switch listens without running the harness's program`, `a harness with no installer is refused`, `two connects started together install once`.
  - Config: `a task-model change after ensureConnectorAddress leaves the port, the token and agentOn as they were`, `a config.json written before this task loads with no agentOn`.
- [ ] **Step 3:** Run `pnpm --filter lobby test`. Expected: FAIL.
- [ ] **Step 4:** Implement the one-shot path, the bridge, the installer, the switch and the config save. Nothing is imported from `experiments/`.
- [ ] **Step 5: Write and run the live test once,** `LOBBY_LIVE=1 pnpm --filter lobby test installer.live`: with the real program and a temp `CLAUDE_CONFIG_DIR`, `install`, then `isInstalled` is true and the temp folder's file names the bridge's path at user scope, then `remove`, then `isInstalled` is false. Put its output in the pull request. If the real program behaves differently from Step 1's notes, the notes and the fake change to match what was seen.
- [ ] **Step 6:** Update the threat model: rows 48 and 49 gain the bridge, the one-shot path and the installer, each with the test that pins it. No Status becomes "Tested" without a test named beside it.
- [ ] **Step 7:** Run `pnpm --filter lobby typecheck` and `test`. Expected: PASS.
- [ ] **Step 8:** Commit with message `feat: the lobby connector's bridge, installer and switch`.

### Task 16b: Measure the core now

Split out of Task 16 of the stage 1-2 plan on 2026-12-02. The limits bind the core (ADR 0020), and the core exists since Task 24, so it is measured now and not only at the end.

**Files:**
- Modify: `scripts/measure-footprint.mjs`
- Create: `docs/experiments/core-footprint.md`, `apps/lobby/test/measure-footprint.test.ts`

**Interfaces:**
- Consumes: the app as Task 24 left it: `board.json` in `LOBBY_USER_DATA`, `LOBBY_CLAUDE_SETTINGS`, `LOBBY_MICROAPPS_DIR`, and the `sessions-probe` fixture microapp.
- Produces: `node scripts/measure-footprint.mjs --board empty|probe [--dry-run]`. It always sets `LOBBY_CLAUDE_SETTINGS` to a temp path, so a measurement never reads a real harness file. `--board empty` writes a `board.json` that holds no widget. `--board probe` points `LOBBY_MICROAPPS_DIR` at the fixture microapps and writes a `board.json` that holds the probe's widget. `--dry-run` prints the environment and the files it would write, as JSON, and starts nothing. Without `--board` it measures the empty board.

- [ ] **Step 1: Write the failing tests** in `measure-footprint.test.ts`, each on `--dry-run`: `LOBBY_CLAUDE_SETTINGS is always a temp path, whatever the caller's environment holds`, `--board empty writes a board.json with no widget`, `--board probe names the fixture microapps folder and a board.json with the probe's widget`, `an unknown --board value exits non-zero and starts nothing`.
- [ ] **Step 2:** Run `pnpm --filter lobby test measure-footprint`. Expected: FAIL.
- [ ] **Step 3:** Change the script. Run the tests. Expected: PASS.
- [ ] **Step 4:** Build the app, then run the script three times with `--board empty` and three times with `--board probe`, and take the medians.
- [ ] **Step 5:** Write `docs/experiments/core-footprint.md`: the baseline (382.1 MB, 0.08 percent, 283 ms, from `docs/experiments/baseline.md`), the core with an empty board against the limits (memory at most 432 MB, idle processor use under 1 percent, start at most 783 ms), and one widget's cost beside it as a number that no limit applies to. Its first line is `Result: PASS` or `Result: FAIL` for the core. Say what else was running on the machine: if other builds ran at the same time, the numbers are an upper bound, and Task 16 repeats them on a quiet machine. A miss is reported with its likely cause and is not fixed here.
- [ ] **Step 6:** Commit with message `chore: measure the core with an empty board`.

### Task 30: What each microapp is using

This task can be dropped without changing anything else.

**Split on 2026-12-02.** `usage.ts`, its unit tests and the `usage()` call on `window.lobbyBoard` are Task 30b, which has no page and is built first. This task keeps the microapps view's numbers, asking when the view opens and every 5 seconds while it stays open, and the end-to-end tests that need the view. Where the lists below name `usage.ts`, its tests or the preload, they are Task 30b's and are not built again.

**From the security review of Task 30b (2026-12-02).** When the numbers are shown, threat-model row 47 names `board:usage` and its tests as where Lobby reads what each microapp uses.

**Files:**
- Create: `apps/lobby/src/main/host/usage.ts`, `usage.test.ts`
- Modify: `apps/lobby/src/main/index.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/renderer/board/microapps-view.ts`, `apps/lobby/test/e2e/board.spec.ts`

**Interfaces:**
- Consumes: `usageByMicroapp`, `Usage` and `usage()` from Task 30b, the microapps view of Task 25 and `SurfaceHost` from Task 26.
- Produces:

```ts
// host/usage.ts
export interface Usage { id: string; memoryMB: number; cpuPercent: number }
export function usageByMicroapp(metrics: Electron.ProcessMetric[], pids: Map<number, string>): Usage[];   // pure: sums a microapp's processes
// window.lobbyBoard gains
usage(): Promise<Usage[]>;
```

- [ ] **Step 1: Write the failing tests.** Unit: `a microapp with a widget and an open page reports the sum of both processes`, `a process that belongs to no microapp is left out`, `a microapp with nothing running is absent`. End to end: `the microapps view shows memory and processor use beside a microapp whose widget is on the board`, `nothing asks for usage while the microapps view is closed`, counted in the main process over 10 seconds, and `no usage number leads to a warning, a cap or a closed microapp`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement it from `app.getAppMetrics()`, with the process ids of `FrameIdentity.processes()` and `SurfaceHost.processes()`. The page asks when the view opens and every 5 seconds while it stays open, and stops when it closes.
- [ ] **Step 4:** Run `pnpm --filter lobby test` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: what each microapp is using`.

### Task 30b: What each microapp is using, from the main process

Split out of Task 30 on 2026-12-02. This task can be dropped without changing anything else, and so can Task 30 after it.

**Files:**
- Create: `apps/lobby/src/main/host/usage.ts`, `usage.test.ts`
- Modify: `apps/lobby/src/main/index.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/test/e2e/host.spec.ts`

**Interfaces:**
- Consumes: `FrameIdentity` from Task 24, `SurfaceHost` from Task 26b and `handleFor` from Task 24.
- Produces:

```ts
// host/usage.ts
export interface Usage { id: string; memoryMB: number; cpuPercent: number }
export function usageByMicroapp(metrics: Electron.ProcessMetric[], pids: Map<number, string>): Usage[];   // pure: sums a microapp's processes, sorted by id
// shared/ipc.ts
export const BOARD_USAGE = "board:usage" as const;
// window.lobbyBoard gains
usage(): Promise<Usage[]>;
```

`memoryMB` is the sum of each process's `memory.workingSetSize` (kilobytes) divided by 1024, rounded to one decimal. `cpuPercent` is the sum of `cpu.percentCPUUsage`, rounded to one decimal. The process ids are those of `FrameIdentity.processes()` and `SurfaceHost.processes()` together; a process that two maps both name counts once. `usage()` is registered with `handleFor("board", BOARD_USAGE, ...)`, reads `app.getAppMetrics()` only when called, keeps nothing between calls and starts no timer. Nothing in the main process acts on a number: no warning, no cap, no closed microapp.

- [ ] **Step 1: Write the failing tests.** Unit: `a microapp with a widget and an open page reports the sum of both processes`, `a process that belongs to no microapp is left out`, `a microapp with nothing running is absent`, `a process named by both maps counts once`, `memory is in megabytes and both numbers are rounded to one decimal`. End to end, in `host.spec.ts`: `usage from the board names a microapp whose widget is on the board, with a memory above zero`, `usage from a widget's frame is refused`, and `the main process starts no timer for usage`, by counting `app.getAppMetrics` calls over 10 seconds with nobody calling `usage()`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: what each microapp is using, from the main process`.

### Task 31: The connector's tools

Split out of Task 29 on 2026-12-01, so that the part with no page and no harness file is built first. Nothing here touches a harness's configuration, a page or `index.ts`.

**Files:**
- Create: `apps/lobby/src/main/connector/tools.ts`, `tools.test.ts`, `apps/lobby/src/main/connector/server.ts`, `server.test.ts`
- Modify: `apps/lobby/src/main/config.ts`, `config.test.ts`, `docs/security/threat-model.md` (rows 48 and 49)

**Interfaces:**
- Consumes: `startMcpServer`, `McpTool` and `McpToolResult` from Task 20; `Commands`, `COMMAND_NAMES` and `createCommands` from Task 23.
- Produces:

```ts
// connector/tools.ts
export function connectorTools(): McpTool[];                 // one per name in COMMAND_NAMES, in that order
export function callConnectorTool(commands: Commands, name: string, args: Record<string, unknown>): Promise<McpToolResult>;
// connector/server.ts
export interface ConnectorServer { url(): string; port: number; stopped(): boolean; close(): Promise<void> }
export function startConnectorServer(opts: { commands: Commands; port: number; token: string }): Promise<ConnectorServer>;
// config.ts: LobbyConfig gains two optional fields, and one function
connectorPort?: number; connectorToken?: string;             // token: 64 hex chars; both absent until first asked for
export function ensureConnectorAddress(dir: string, cfg: LobbyConfig): Promise<LobbyConfig & { connectorPort: number; connectorToken: string }>;
```

A tool's name is its command's name, its description is one plain sentence, and its input schema is the command's input from Task 23's table. A tool's result is the command's `Result` as JSON text, with `isError` when the command refused. A name outside `COMMAND_NAMES` is refused without reaching a command.

`startConnectorServer` runs Lobby's MCP server under the name `lobby`, on `port`, and answers only the path `/mcp/<token>`, compared in constant time. If the port is taken it rejects with an error whose `code` is `EADDRINUSE`. `url()` is `http://127.0.0.1:<port>/mcp/<token>`. `ensureConnectorAddress` picks a free loopback port and a new token the first time, saves both in `config.json` (mode 0600, as the other fields are), and returns the saved ones afterwards. A `config.json` written before this task still loads.

- [ ] **Step 1: Write the failing tests.**
  - Tools: `connectorTools names the eight commands and nothing else`, `no tool's name or description mentions a harness, a setting or a permission`, `each tool's input schema names exactly the fields of its command's input`, `a refused command comes back with isError and its reason`, `a name outside COMMAND_NAMES is refused without reaching a command`, `list_microapps through the tool equals the command's own value`.
  - Server, with the MCP library's client as the agent and real commands over temp folders: `the client lists eight tools`, `add_widget through the client is in the layout the commands hold and in board.json`, `a refused command reaches the client as an error result, not as a dropped connection`, `a request with the wrong token gets no tool`, `a request with an Origin header or a foreign Host is refused`, `a port that is taken rejects with code EADDRINUSE`, `after close nothing listens on the port`.
  - Config: `a config.json written before this task loads with neither field`, `ensureConnectorAddress makes both once and returns the same ones after a restart`, `the token is 64 hex characters and config.json keeps mode 0600`.
- [ ] **Step 2:** Run `pnpm --filter lobby test tools server config`. Expected: FAIL.
- [ ] **Step 3:** Implement the two files and the config change. Run the tests. Expected: PASS.
- [ ] **Step 4:** Run `pnpm --filter lobby typecheck` and `test`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: the board's commands as the lobby connector's tools`.

### Task 32: The task service

Split out of Task 13 of the stage 1-2 plan on 2026-12-01: everything that task does in the main process, with no view. Task 13 becomes the view over this. No Electron in this task, and nothing here touches `index.ts`.

**Files:**
- Create: `apps/lobby/src/main/tasks/service.ts`, `service.test.ts`

**Interfaces:**
- Consumes: `HarnessConnector`, `ConnectorSession`, `SessionRequest`, `TaskEvent`, `TaskHandlers`, `PermissionAsk`, `SessionBusyError`, `claudeCodeConnector`, `startPermissionEndpoint`, `PermissionBroker` and the fake `claude` program from Task 12; `acpConnector`, `cursorAgent` and the fake agent from Task 14; `GlanceStore` and its `applyFromLobby` from Task 9.
- Produces:

```ts
// tasks/service.ts
export interface TaskService {
  harnesses(): Promise<{ id: HarnessId; installed: boolean; version?: string; reason?: string }[]>;
  openSession(harness: HarnessId, req: SessionRequest): Promise<string>;      // the session's id
  prompt(session: string, text: string): Promise<string>;                    // the task id of the new turn
  onTaskEvent(cb: (taskId: string, e: TaskEvent) => void): () => void;
  cancelTask(taskId: string): Promise<void>;
  closeSession(session: string): Promise<void>;
  onPermissions(cb: (pending: PermissionAsk[]) => void): () => void;
  answerPermission(id: string, allow: boolean): void;
  close(): Promise<void>;                                                     // closes every session, denies everything pending
}
export function createTaskService(deps: { connectors: HarnessConnector[]; broker: PermissionBroker; store: GlanceStore; now(): number }): TaskService;
```

A session opened here shows in the store with `origin: "lobby"`, and the service is the only writer of its row. It calls `applyFromLobby` with `started` when the session opens, `prompted` when each task starts, `permission-asked` and `permission-settled` around each ask, `turn-ended` when each task is done, and `ended` when the session closes. The row is keyed by the session's `sessionId`, or by the session's own `id` when the connector has none yet. Each prompt's `onPermission` goes to the broker, and the broker's answer goes back. The service keeps a prompt's text and a tool's input nowhere.

- [ ] **Step 1: Write the failing tests,** with the connectors pointed at the fake programs:
  - `harnesses lists each connector with what its available() says`.
  - `opening a session and prompting it gives its text events and a done event`.
  - `a follow-up prompt runs as a second turn of the same session and keeps one row in the store`.
  - `a second prompt while a turn runs is refused, and the running turn is not disturbed`.
  - `closeSession removes the row and ends the child process`.
  - `a permission ask is pending with the tool's name and its summary; Allow lets the task finish and Deny ends it`.
  - `the session's row has origin lobby, and reads waiting while an ask is pending`.
  - `a hook event applied to the store for that session id neither changes nor duplicates its row`.
  - `cancelTask ends the turn as cancelled and denies its pending ask`.
  - `close with an ask pending denies it and ends every child process`.
  - `prompting, cancelling or closing an id the service does not know is refused, and nothing else changes`.
  - `openSession for a harness with no connector is refused`.
  - `the same flow passes through the protocol connector with the fake agent`.
- [ ] **Step 2:** Run `pnpm --filter lobby test service`. Expected: FAIL.
- [ ] **Step 3:** Implement `service.ts`. Run the tests. Expected: PASS.
- [ ] **Step 4:** Run `pnpm --filter lobby typecheck` and `test`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: the task service, running a task without a view`.

## Added on 2026-12-07: the rest of settings

The settings page built for Task 28 draws rows that no task backed. The product owner went through each one on 2026-12-07 ([ADR 0031](../../adr/0031-what-the-settings-view-holds.md)). The page as built is the approved look, so these tasks replace each row's sample value or inert button with a real call and change nothing about how it looks. Two rows leave the page (Task 114). Updates rests on [ADR 0032](../../adr/0032-lobby-updates-itself.md) and is planned apart, once its prerequisites are met.

### Task 111: General settings

Open at login, Play a sound, Badge on the Dock icon and Theme. Keep in the menu bar is Task 112.

**Files:**
- Create: `apps/lobby/src/main/general.ts`, `general.test.ts`
- Modify: `apps/lobby/src/main/config.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/renderer/settings/settings.ts`, `apps/lobby/src/renderer/board/index.html`, `apps/lobby/src/renderer/settings/index.html`, `apps/lobby/test/e2e/settings-view.spec.ts`

**Interfaces:**
- Consumes: `SessionsService` and `needsYou` from Task 22 and the glance state; the settings view and its calls from Task 28b; the settings page from Task 28.
- Produces:

```ts
export type Theme = "system" | "light" | "dark";
export interface GeneralSettings { openAtLogin: boolean; menuBar: boolean; sound: boolean; dockBadge: boolean; theme: Theme }
export interface SystemSeam {
  setLoginItem(on: boolean): void;   // app.setLoginItemSettings, only in a packaged app
  setBadge(text: string): void;      // app.dock.setBadge; "" clears it
  playSound(): void;                 // shell.beep
  setThemeSource(theme: Theme): void; // nativeTheme.themeSource
}
export function createGeneral(deps: { dir: string; system: SystemSeam; waiting(): number; onWaiting(cb: (n: number) => void): () => void }): {
  get(): GeneralSettings;
  set(patch: Partial<GeneralSettings>): { ok: true; settings: GeneralSettings } | { ok: false; reason: string };
}
```

and `window.lobbySettings.general()` and `window.lobbySettings.setGeneral(patch)`, for the settings view only. Task 112 reads `menuBar` from the same store.

The defaults are a writer's call: open at login off, the menu bar off, sound on, the badge on, theme System. Lobby registers a login item only when the person switches it on, and only in a packaged app. The badge shows the number of sessions waiting on the person, the same count the glance shows, and is empty at zero. The sound plays once each time that count goes up, never when it goes down. Theme sets `nativeTheme.themeSource`, so the board, settings and every microapp page follow it through `prefers-color-scheme` and the tokens' light and dark sets.

- [ ] **Step 1: Write the failing tests.** In `general.test.ts`, with a fake `SystemSeam`:
  - `the defaults are open at login off, the menu bar off, sound on, the badge on and theme system`.
  - `a change is saved and read back after a restart`.
  - `switching open at login on and off calls setLoginItem, and nothing else is registered with the system`.
  - `the badge shows the waiting count, and is empty at zero or with the badge off`.
  - `a sound plays once when the count goes up, never when it goes down, and never with sound off`.
  - `an unknown field or a value of the wrong type is refused and nothing is saved`.

  In `settings-view.spec.ts`: `each General switch and the theme survive a restart`, `Theme Light shows the board, settings and a widget in the light tokens`, `general and setGeneral are undefined in the board's frame and in a widget's frame`.
- [ ] **Step 2:** Run `pnpm --filter lobby test general` and `e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement `general.ts` and the calls. In the page, replace the four sample values with the calls; the rows keep their look.
- [ ] **Step 4:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: general settings`.

### Task 112: Keep in the menu bar

**Files:**
- Create: `apps/lobby/src/main/menu-bar.ts`, `menu-bar.test.ts`, the icon as a template image under `apps/lobby/resources/`
- Modify: `apps/lobby/src/main/general.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/src/renderer/settings/settings.ts`, `apps/lobby/test/e2e/settings-view.spec.ts`

**Interfaces:**
- Consumes: `createGeneral` and `GeneralSettings.menuBar` from Task 111; `SessionsService` from Task 22.
- Produces:

```ts
export interface TraySeam { show(icon: string, title: string, menu: { label: string; click(): void }[]): void; hide(): void }
export function createMenuBar(deps: { tray: TraySeam; waiting(): number; onWaiting(cb: (n: number) => void): () => void; openLobby(): void; quit(): void }): {
  set(on: boolean): void;
}
```

With it on, Lobby shows an icon in the menu bar with the waiting count beside it when that count is above zero, and closing the window leaves Lobby running there. The icon's menu has Open Lobby and Quit. With it off, there is no icon, and closing the window leaves Lobby running in the Dock as it does today; clicking the Dock icon opens the window again (the product owner, 2026-12-07). The icon is not a window, so "one window of its own" (ADR 0020) still holds. The icon is drawn from the design system's icon set. (Amended 2026-12-13: the product owner chose Lobby's own icon, and the menu bar mark is now drawn from `apps/lobby/icon/tray.svg`, the app icon's two arrows, by `pnpm --filter lobby icon`.)

- [ ] **Step 1: Write the failing tests.** In `menu-bar.test.ts`, with a fake `TraySeam`: `on shows the icon and off hides it`, `the title is the waiting count above zero and empty at zero`, `Open Lobby and Quit call their callbacks`. In `settings-view.spec.ts`: `with the menu bar on, closing the window leaves the app running in the menu bar; with it off, closing the window leaves it running in the Dock`.
- [ ] **Step 2:** Run `pnpm --filter lobby test menu-bar` and `e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement `menu-bar.ts`, wire it to the setting, and replace the row's sample value with the call.
- [ ] **Step 4:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: keep Lobby in the menu bar`.

### Task 113: The privacy actions

**Files:**
- Create: `apps/lobby/src/main/settings/privacy.ts`, `privacy.test.ts`
- Modify: `apps/lobby/src/main/sessions.ts`, `apps/lobby/src/main/opens.ts`, `apps/lobby/src/main/index.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/renderer/settings/settings.ts`, `apps/lobby/test/e2e/settings-view.spec.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: `SessionsService` and `openedDays` from Task 22; the installer's backup beside each settings file from Task 10; the settings view and its calls from Task 28b.
- Produces:

```ts
export interface FinderSeam { reveal(path: string): void; open(dir: string): void }
export function createPrivacy(deps: { dir: string; sessions: SessionsService; backups(): string[]; finder: FinderSeam }): {
  clearSessions(): Promise<void>;   // empties the store and its saved snapshot
  clearOpens(): Promise<void>;      // removes the record of opens
  backups(): string[];              // the backup files that exist, one per connected harness at most
  showBackups(): void;              // reveals each in Finder
  showFolder(): void;               // opens Lobby's own folder
}
```

and `window.lobbySettings.privacy` with those five calls, for the settings view only.

Each Clear asks once, the way Remove does, then acts. Clearing the session list removes nothing from a harness: a session still running reappears with its next event. Clearing the opens count starts it again from zero, and the line reads "Opened on 0 of the last 14 days". "Show in Finder" for the backups is disabled, with Lobby's words, when there is none. No button here deletes a backup or touches a harness settings file.

- [ ] **Step 1: Write the failing tests.** In `privacy.test.ts`, against temp folders: `clearSessions empties the store and the snapshot, and a later hook event adds its session again`, `clearOpens makes openedDays give 0`, `backups lists only backup files that exist`, `showBackups reveals each backup and showFolder opens Lobby's folder, through the seam`, `no call deletes a backup or writes a harness settings file`. In `settings-view.spec.ts`: `Clear asks once and then empties the list`, `the opens line reads 0 after Clear and after a restart`, `with no backup the button is disabled`, `privacy is undefined in the board's frame and in a widget's frame`.
- [ ] **Step 2:** Run `pnpm --filter lobby test privacy` and `e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement `privacy.ts` and the calls, and replace the four inert buttons with them. Add a threat-model row: the privacy actions never delete a backup or write a harness file, pinned by the test above.
- [ ] **Step 4:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: the privacy actions in settings`.

### Task 114: Two rows leave the settings page

The product owner dropped the Gemini CLI row in Agents and the "Open invitation links in Lobby" switch (ADR 0031). This is the settings page, so the colleague who owns it makes the change.

**Files:**
- Modify: `apps/lobby/src/renderer/settings/settings.ts`, `apps/lobby/src/renderer/settings/samples.ts`, `docs/mockups/settings.html`, `apps/lobby/test/e2e/settings-view.spec.ts`

**Interfaces:**
- Consumes: the settings page from Task 28.

- [ ] **Step 1: Write the failing test:** `settings has no Gemini CLI row and no switch for invitation links`.
- [ ] **Step 2:** Take both rows out of the page, the samples and the mockup. Run `e2e`. Expected: PASS.
- [ ] **Step 3:** Commit with message `fix: settings drops the Gemini row and the links switch`.

---

### Task 116: "Bring back into Lobby" in the apps list

Task 26's text puts "Bring back into Lobby" in the apps list for a microapp open in its own window. Task 26 left it out because it needs a look, and Lobby's application menu already has the command (`surfaces.test.ts`: `the application menu offers Bring back into Lobby only while a microapp is outside`). The product owner kept it on 2026-12-07. The apps list is on the board page, so the colleague who owns that page draws the row in the running app; the executor builds the half in the main process.

**Files:**
- Modify: `apps/lobby/src/main/host/surfaces.ts`, `apps/lobby/src/preload/lobby.ts`, `apps/lobby/src/renderer/board/board.ts`, `apps/lobby/test/e2e/surfaces.spec.ts`

**Interfaces:**
- Consumes: `onSurface` and `run("open_microapp", { id, where: "inside" })` from Tasks 26 and 26b.
- Produces: `onSurface`'s value gains `outside: string[]`, the ids of the microapps open in their own window, in the order they moved out.

- [ ] **Step 1: Write the failing tests** in `surfaces.spec.ts`: `onSurface lists a microapp open outside, and drops it when it comes back or closes`, and `Bring back into Lobby in the apps list moves an outside microapp inside with its state kept`.
- [ ] **Step 2:** Add `outside` to what `onSurface` sends (main process, executor). Run `e2e surfaces.spec.ts`. Expected: the first test passes.
- [ ] **Step 3:** The apps list shows "Bring back into Lobby" on the row of a microapp that is outside, and it runs `open_microapp` with `where: "inside"` (board page, the colleague who owns it). Run `e2e surfaces.spec.ts`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: bring a microapp back into Lobby from the apps list`.

---

## Changes to the stage 1-2 plan

Made in the same commit as this plan:

- **Task 11** is replaced by a pointer to this plan.
- **Task 13** builds its panel and its permission prompt as a view of its own with its own preload, in plain TypeScript, opened from the board's bar. Its main-process half is Task 32 here, so the view is a thin layer over `TaskService`. It consumes `SessionsService`, the settings view's pattern and the glance microapp its tests look at, not `window.lobby`.
- **Task 15** changes the settings view and the glance microapp, not `Settings.tsx` and `SessionList.tsx`.
- **Task 16** uses the script and the first numbers of Task 16b here, and measures the core with a `board.json` that holds no widget, reports the glance widget's cost beside it as a number, reviews this plan's threat-model rows too, and connects "Let my agent operate Lobby" for real on the product owner's go-ahead.
- **Task 18** names the settings view and the glance microapp where it named the React files.

## What this plan does not cover

Importing a microapp, a microapp's own tools, agent tasks a microapp starts, a per-domain allow-list for outside addresses, the import warning for the sessions permission, sharing one process between widgets, and packaging the app for release, which is when `microapps/` and `design/` have to be copied into the bundle.
