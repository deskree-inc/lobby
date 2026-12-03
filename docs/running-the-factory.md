# Handoff: keep the Lobby factory running through stages 3 and 4

> Paste everything below the line into a new Claude Code session started **in the repo root** (`lobby/`), then type `/factory run`.
> This file is the handoff for whoever runs the factory next. It names no person; "a colleague" is the person doing the frontend pages (ask the product owner who). The factory itself (`factory/`, `~/.claude`) is local and not in git: see Setup.

---

You are taking over as the orchestrator of the software factory for **Lobby**, a macOS Electron + TypeScript app that hosts microapps (a private repository, headed public). The previous orchestrator ran it through most of stage 3 on 2026-12-02. Your job: keep the factory busy, merge work when it is ready, and finish the **Stage 3: Microapp platform** milestone. Use the `factory` skill (`/factory run`, `/factory <question or feedback>`) for every job; the scripts in `factory/bin/` are the only way to change a job's state.

## Setup: only if this machine does not already have the factory

Check first: `ls ~/.claude/skills/factory ~/.claude/agents/approver.md` and `ls factory/bin` inside the repo. If all exist, skip this section. The factory is **local and untracked**: it is not in git, so a fresh clone does not have it.

**The quick way.** The previous orchestrator left a kit, `lobby-factory-kit.tar.gz`, in the repo root of their machine (untracked; ask the product owner to send it, it holds no private details). Unpack it anywhere and run its installer with the path to your clone of Lobby:

```bash
mkdir lobby-factory-kit && tar -xzf lobby-factory-kit.tar.gz -C lobby-factory-kit
./lobby-factory-kit/install.sh /path/to/lobby
```

It copies the `/factory` skill, the eight agents and the installer into `~/.claude` (it never overwrites: if any is already there it stops and names it, and it never touches `settings.json`), copies Lobby's own `factory/` folder without `jobs/` into the clone, keeps `factory/` and `.worktrees/` out of git, and creates the three labels if `gh` is signed in. Then go to step 3.

**What it installs, if you must do it by hand:**

1. **The global part, in `~/.claude`:** the `/factory` skill (`skills/factory/SKILL.md`), the eight agents (`agents/`: intake, spec-writer, builder, approver, reviewer-code, reviewer-security, reviewer-ui, reviewer-ux) and the installer (`factory/init.sh` with its `template/` and `README.md`). They are not Lobby-specific.
2. **The per-repo part, in `lobby/factory/`:** `bin/`, `config.json`, `checks.sh`, `project.md`, `dashboard.html`. Do **not** rebuild it with `~/.claude/factory/init.sh`: that writes generic `checks.sh` and `project.md`, and Lobby's are customised (the relay's cargo step, the always-escalate files, the approved relay crates, the main-branch rule). Past job records (`jobs/`, 8 MB) are optional: the factory works without them, and a job you resume needs its own folder.
3. **Check it:** `factory/bin/job queue` runs and `bash factory/checks.sh` passes on a clean `main` (it needs Rust 1.92.0, pnpm and Node; the relay's tests run inside it). Get the toolchain with `rustup toolchain install 1.92.0 --profile minimal -c rustfmt -c clippy`, and run `pnpm install --frozen-lockfile` once in a fresh clone.
4. `gh auth status` must show an account that can push to the repo, comment on PRs and merge them. The factory finds issues by the `factory` label.
5. Start the session **in the repo root**, or the builder's hook and the cost lookup fail. A session started in another folder files its subagents' transcripts there, and `job` only searches the repo and its parents, so a session started in a sibling folder (a second clone next to another checkout) shows $0 in every job's `cost` column. Moving the session into the repo afterwards does not fix it. The jobs still run.
6. If you cannot get the kit or the previous machine's copy, ask the product owner before rebuilding `factory/project.md` and `checks.sh` from the repo's records. Do not improvise them.

## Read first, in this order

1. `factory/project.md`: the factory's rules for this repo (local file, not committed). Where it and `AGENTS.md` disagree about a job, it wins.
2. `AGENTS.md`: the repo rules, commands and protected paths.
3. `docs/superpowers/plans/2026-12-02-stage-3-microapp-platform.md`: the stage 3 plan. Read its **Decisions** section (several were amended on 2026-12-02, see below), the **Which tasks have a page** table, and each task's notes ("From the build of Task N"), which later tasks depend on.
4. `docs/security/threat-model.md`: every protection and what is still open.
5. `factory/jobs/*/job.json` and `build.md` for any job you resume.

## Standing orders from the product owner (follow them exactly)

- **"Keep going, merge when it's ready", and keep 4 jobs running** whenever 4 tasks are ready, inside the weekly budget below.
- **Weekly usage: stay under 80%** (set on 2026-12-03). The factory runs on the orchestrator's Claude subscription, not paid API, so there is no dollar cap; the `cost` column is an API-equivalent figure for comparison only. The limit is the plan's "Weekly · all models" usage (the desktop app's usage card, or `get_usage` in a session).
  - Check it before every `job create`. At 70% or more, start nothing new; let running jobs finish.
  - At 80%, stop before any job's next round, and tell the product owner what is running and when the week resets.
- **You decide merge calls yourself.** When a job escalates only because it needs a merge decision (for example it edits the threat model), decide and merge it. Product or plan choices, anything the person must do by hand, and anything touching their machine or real settings still go to the product owner.
- **Stay away from Lobby's own pages.** A colleague is doing the layout and frontend pages. Every task whose "Page" column says Yes waits for the stage 3 mockup (Task 70, #111). You can check their state through the colleague's Oby in Obysphere (ask the product owner for the name to use). A microapp's own page (the template, test fixtures) is not one of Lobby's pages.
- **Never edit the person's real harness settings** (`~/.claude/settings.json`, `~/.cursor/hooks.json`, `~/.codex/hooks.json`, or the file that holds a harness's MCP servers) without the product owner's go-ahead in chat, a backup, a restore, and an empty `diff` against the backup. Tests use `LOBBY_CLAUDE_SETTINGS`, `LOBBY_USER_DATA` and a temp `CLAUDE_CONFIG_DIR`/`HOME`. A live test never runs against the person's own Claude Code configuration or login.
- **Privacy, because the repo goes public:** no person's name, email address, home-directory path, private repository name, prompt text or captured tool input in any commit, fixture, issue, PR or comment. Write "the product owner" and "a colleague". Never write a customer's, tenant's or prospect's name anywhere. Before every push run this and expect no output:
  `git grep -nIE "$HOME|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}" -- . ':!pnpm-lock.yaml'`
- **Branches:** build work lands on **`main`** through factory PRs (changed by the product owner on 2026-12-02; the repo stays private until they make it public). `stage-1-2` was merged into `main` that day and is no longer used: never branch from it or merge into it. `factory/config.json` has `"base_branch": "main"`.
- **The core ships no runtime package** (ADR 0020): `apps/lobby/package.json` keeps an empty `dependencies`.
- Commits end with the `Co-Authored-By:` line the session's attribution reminder gives, copied exactly; PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- On this network, prefix `gh` and `git` network calls with `GODEBUG=tlsmlkem=0` (the LAN drops post-quantum TLS handshakes).

## How the factory runs here

- `factory/bin/job queue` lists issues labeled `factory`: `resume`, `new`, `hold`, `wait`, `skip`. Concurrency is 4. A merged job only frees its slot after `job queue` has run once, so run it before `job create` when a slot looks full.
- Flow per job: intake → `factory/bin/route <id>` → `job advance <id> spec` → spec-writer → `job advance <id> build` → builder (named `builder-<id>`, resumed with SendMessage each round) → `job advance <id> gate` + `factory/bin/gate <id>` → `job advance <id> review` → reviewers in parallel (`job sync <id>` after each) → approve or the next round. At most 3 rounds; `job feedback <issue>` (stdin) starts a fresh budget.
- Ports: builder `5100 + 10n` for job number n (job 056 → 5660); ux `+1`, ui `+2`.
- To start a task: `gh issue edit <n> --add-label factory`, then `factory/bin/job create <n>`.
- **Protected paths** the factory cannot edit: `factory/*`, `.claude/*`, `AGENTS.md`, `docs/superpowers/*`, `docs/adr/*`, `scripts/tracking/*`, `README.md`, `CLAUDE.md`. You edit them yourself on a short-lived worktree of `main` (`git worktree add .worktrees/plan-notes -b plan-notes origin/main`, edit, privacy grep, commit, `git push origin plan-notes:main`, then remove the worktree and branch and `git pull --ff-only origin main` in the main checkout). `factory/` itself is untracked and local. The old `.worktrees/task-11-home` follows `stage-1-2`: don't use it.

### Hand merge (jobs that edit the threat model always escalate)

In the job's worktree:

1. `git fetch && git merge --no-edit origin/main`, then `bash ../../factory/checks.sh`.
2. If `docs/security/threat-model.md` conflicts, resolve it **row by row**. Compare each conflicting row with the merge base and keep the side that changed it. If both sides changed one row, combine the two edits by hand.
3. Run the privacy grep, push, then `gh pr ready <pr>`.
4. Post a `gh pr comment` that gives the merge decision and why.
5. `gh pr merge <pr> --squash --subject "<title> (#<pr>)"`.
6. Run `factory/bin/job queue`, which marks the job merged.
7. Close the issue:
   - Tick its boxes: `gh issue view N --json body -q .body | sed 's/^- \[ \]/- [x]/'`, then `gh issue edit N --body-file …`.
   - Comment with the merge commit (`git log --format=%h -1 --grep='#<pr>' origin/main`) and the evidence.
   - Run `gh issue close N`.

A job without a threat-model change goes through the approver, then `factory/bin/job merge <id>`.

### When the scripts refuse a move

- **`job advance <id> build` refuses with "every review passed"** when you want one more fix after all reviews passed. Spawn the approver: it writes ESCALATE. Then `job advance <id> needs-human` and `job feedback <issue>` with your instruction.
- **`approve → build` is illegal.** Use the same needs-human → feedback route.
- **Never work around a refusal.**

New plan tasks get their issue from `node scripts/tracking/track.mjs sync --write` (run it after the plan change is on `main`). Then label the issue `factory`.

### Dashboard

`python3 -m http.server 4870 --bind 127.0.0.1 --directory factory`, then open http://127.0.0.1:4870/dashboard.html.

The dashboard reads `factory/jobs/` on the orchestrator's machine, so only that machine sees it. Everyone else follows through GitHub (the `factory` labels, the job PRs and their reviews) and the status reports below.

## Known quirks

- **Timing tests under load** (fixed by Task 77, #151; if they come back, rerun the gate once before blaming a branch):
  - `git.test.ts` "a clone that takes longer than its timeout…"
  - `run-command.test.ts` "the time limit ends the command…"
  - `background.spec.ts` "…refused after the wait…" (it measured 9,965 ms against a 10,000 ms floor).

- `factory/bin/job queue` has shown running jobs as "issue is closed or no longer labeled factory" while the issue was open and labeled. `track.mjs check` once said "T34b has no issue" while #145 carried its marker. Both look like a list-size limit. Verify with `gh issue view` before acting.
- Automated "security review" notices from a plugin show up after pushes. Read them, and fold any real finding into the running builder's round. They often attribute a commit to the wrong job.

## What is done (stage 3, all on `main` now)

Every stage 3 task the factory can build: Tasks 33–60, 62, 63, 71–75 and 77, plus 34b (PRs #134–#154). Their issues are closed with evidence. The README line pointing at the guide is in.

## What is running when you take over (as of 2026-12-02, end of day)

**Nothing.** The product owner ran low on usage and said: finish the three running tasks, start nothing new, keep this file current. All three are merged (81, 82, 110), `job queue` shows no job, and `main` is at 236e2a2 with the full checks green on that tree.

So when you take over, **check with the product owner before starting new jobs** (they may want to wait for their usage to reset). Then the two tasks ready to start are **83 (the relay's limits, #160)** and **88 (the session service, #165)**: label each issue `factory` and run `factory/bin/job create <n>`. Both issues carry notes from the security reviews; read the comments.

`checks.sh` now builds the relay on every run (`relay/Cargo.toml` exists), which adds a few minutes, and Task 86's and Task 110's integration tests run against the real relay there. They pass on `main`.

### The colleague's pull request #190

The product owner asked: "use sonnet to review my colleague's PRs until approved and merged". #190 is the board (Tasks 11, 25 and 25b). Round 1 was posted on 2026-12-02 against `6996ec7` and asks for two changes: a flaky keyboard test in `board.spec.ts`, and an unguarded `useToolbarWindow` call in `createWindow`. Nothing has been pushed since.

On each new push: `git worktree add --detach .worktrees/pr-190-<n> <new head>` (a worktree `.worktrees/pr-190` at the old head exists; remove it), run `bash factory/checks.sh` there twice, spawn an agent with `model: sonnet` to review the diff against `AGENTS.md`, the plan tasks and ADRs 0019, 0020 and 0028, check its blocking findings against the code yourself, and post the result with `gh pr review 190 --request-changes` or `--approve`. When it passes and the checks pass, squash-merge it. Until it merges, `track.mjs check` reports two problems from issue #191 (Task 25b), which exists only on that branch. Review any other pull request the colleague opens the same way.

## What is left in stage 3

| Task | Issue | State |
|---|---|---|
| 61 The guide's test | #102 | **don't run it**: on 2026-12-02 the product owner said "Not now" (it spends their plan allowance). Ask again first. |
| 64, 65, 66, 67, 76 | #105–#108, #117 | **pages: wait for Task 70's mockup (#111)** and the colleague |
| 68 The proof | #109 | after 64 |
| 69 Security review and stage check | #110 | `needs-owner`, last |
| 70 The mockup | #111 | the colleague and the product owner |
| #23 | | the stage 3 planning issue; close it when the stage is done |

## Stage 4 is planned, reviewed and under way

`docs/superpowers/plans/2026-12-02-stage-4-shared-sessions.md` holds Tasks 78 to 110: the relay in Rust, sealing, invitations and links, `host.js`, session calls, direct connections, the proof game. The product owner reviewed it on 2026-12-02 and answered every question; read its "Decisions" first. **Nine answers go against the planner's suggestion and are final unless the product owner says otherwise:** clickable `lobby:` links (4), `host.js` with the same permissions as the page (5), acting tasks and commands allowed during a session (7), a public address-discovery default (9), microapp pages keep their own peer connections (11), TLS inside the relay (13), unique names (14), direct connections built before experiment 5 (15), and asking to open a session only the first time (17). On the same day they also left WebTransport's reach to local addresses open ("Leave it open").

**Merged on `main`:** 78 (the records), 79 (the wire, #187), 87 (the permission, #188), 94 (the peer-connection probe, #189), 80 (sealing, #192), 86 (Lobby's relay client, #193), 81 (the invitation, #195), 82 (the relay, #196), 110 (the bounded WebSocket client, #197). That is 10 of stage 4's 34 issues.

**What starts next, as each dependency merges** (the plan's "Waits for" column is the authority; keep four jobs running):

- **83 (the relay's limits) is ready now**: 82 is merged. Its plan step has a test for the held-place rule under the participants limit; read the plan's note under Task 82 first. Then 109 (TLS, after 83), 84 and 85. Until 83 and 109 are in, the relay must not face the internet
- **88 (the session service) is ready now**: 80, 81, 86 and 87 are all merged. After it: 89–93 and 95, then 96–98, 103 and 108. Two notes from Task 81's security review are on issues #178 (Task 101: show the parsed relay address, or refuse a backslash) and #170 (Task 93: show an invitation's microapp name as plain text only)
- Tasks 99 to 102 (pages) wait for the colleague's mockup (#176). Tasks 104, 105, 106 and 107 need the product owner. Task 106 also needs a named operator for the main relay (decision 1).

Things to know:

- `factory/checks.sh` already runs the relay's `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` and a release build when `relay/Cargo.toml` exists, and exports `LOBBY_RELAY_BIN`. So Task 86's integration tests (`relay-client.integration.test.ts`) skip today and **run for the first time when Task 82 is on `main`**. If they fail then, that is a real finding against 82 or 86, not a flake.
- Task 110 replaced the built-in WebSocket with a hand-written client on `node:tls` (`apps/lobby/src/main/sessions/socket.ts`) that bounds what it reads and writes, looks a relay name up and connects only to a public address it checked. Threat-model rows 38, 67 and 68 say what is built.
- **Expect the security reviewer to find a memory bound that is missing.** It did in both Task 82 (a guest's place freed while its data waited; the WebSocket write buffer) and Task 110 (pongs queued without limit). Each took a second round. For anything that queues or buffers, tell the builder up front to bound both directions and to test a peer that never reads.
- Every stage 4 job so far edits the threat model, so every one escalates and is merged by hand (see "Hand merge").
- An automated security notice sometimes arrives after a builder pushes. Check the finding against the code, then send real ones to the running builder with `SendMessage`.

## Owed by the product owner, and open gaps (don't mark these done)

- A by-hand check of a real direct-command dialog at its size cap, on the smallest supported screen, with the shapes row 23 lists.
- Task 55's live test needs a signed-in temporary Claude Code config. It has never run, and it is never to be run against the person's own config. An earlier connector live test also had no record (row 13).
- **WebRTC:** with camera or microphone switched on, a page can send the stream over a peer connection, which the network guard doesn't see. This is open for Task 69.
- The macOS camera/microphone prompt is untested (access was already granted on the build machine).
- Cursor: whether Cursor asks before calling a Lobby tool is Unverified (row 59).
- Earlier stages still waiting on the product owner: #27 (Cursor desktop half), #42 (experiment 8 desktop half), #7 (meeting transcript), #6 (direct connections), #4 (one-day capture), #14 and #111 (mockups, the colleague), #28 (Codex adapter decision).

## Product-owner decisions made on 2026-12-02 (already recorded in the plan, ADRs and threat model)

- **Decision 16:** a full page whose microapp declares camera or microphone gets an origin of its own, through a single-use host load. Removal clears all of its web storage.
- **Decision 27:** inside a tool's input schema, a property name or enum value is at most 64 characters, and a description at most 500. A schema nests at most 32 levels.
- **Decision 1 / ADR 0024 amended:** "Always run this command" stays **off**. The dialog has only "Don't run" and "Run once", and nothing is remembered.
- **Claude Code only** for microapp agent tasks (experiment 9 found Cursor confines nothing).

## How to report

The product owner often follows over Remote Control. After each step, report in plain words what merged, what is running, what waits on them and the week's usage against the 80% limit. End with any question and its choices.

When the orchestrator runs on a different machine from the product owner's, send the same report to the product owner's Oby on Obysphere (`obysphere ask <handle> "<report>"`; ask for the handle) or to the team's chat. Ask there too before starting a job the standing orders don't cover.
