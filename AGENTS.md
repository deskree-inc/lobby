# Lobby: notes for coding agents

Lobby is a desktop app that sits beside an AI coding harness, shows which agent sessions need the person, and hosts microapps. **Stage 2 is being built:** the Electron shell is in `apps/lobby`, and the experiments' results are in `docs/experiments/`. The repository also holds the design, the plans, the decision records and the tracking script.

## Start here

1. [README.md](README.md) for what Lobby is.
2. [docs/architecture.md](docs/architecture.md) for the parts, where they run, who owns each piece of state, and what is not settled.
3. The plan for the task you are doing. There are four: [stages 1 and 2](docs/superpowers/plans/2026-11-25-lobby-stage-1-2.md); [the widget board](docs/superpowers/plans/2026-12-01-widget-board.md), which holds Task 11, Tasks 19 to 32, Tasks 111 to 114 and Task 116; [stage 3, the microapp platform](docs/superpowers/plans/2026-12-02-stage-3-microapp-platform.md), which holds Tasks 33 to 77; and [stage 4, shared sessions and the relay](docs/superpowers/plans/2026-12-02-stage-4-shared-sessions.md), which holds Tasks 78 to 110 and Task 115 and was reviewed by the product owner on 2026-12-02. Task 36 of stage 3 was cleared ahead of that plan and keeps [a file of its own](docs/superpowers/plans/2026-12-02-stage-3-state-store.md). The task's issue links to the right one. Read that plan's Global Constraints and its "Who runs what" table before any task.
4. `node scripts/tracking/track.mjs status` to see which task is ready. Take only a task it lists as ready.

## Commands

These work today, from inside the repository with `gh` signed in:

```bash
node scripts/tracking/track.mjs status         # progress per milestone, and what is ready
node scripts/tracking/track.mjs check          # GitHub issues against the plan; exits non-zero on any difference
node scripts/tracking/track.mjs sync           # prints what would change; add --write to change it
```

These exist once plan Task 7 has landed:

```bash
pnpm --filter lobby dev                        # run the app
pnpm --filter lobby samples                    # run the app on your own sample microapps in apps/lobby/samples (not in git); --fresh starts over
pnpm --filter lobby test                       # unit tests
pnpm --filter lobby test state                 # one test file, by name
pnpm --filter lobby e2e                        # end-to-end tests of the built app
pnpm --filter lobby typecheck
pnpm --filter lobby cli create <folder> --id <id> --name "<name>"   # a new microapp from the template
pnpm --filter lobby cli check <folder> [--json] [--tools]                # check a microapp folder; --tools opens its page
```

## Rules that must hold

- **Real harness settings files.** Never edit `~/.claude/settings.json`, `~/.cursor/hooks.json`, `~/.codex/hooks.json` or the file that holds a harness's MCP servers without the product owner's go-ahead in chat first, a backup, a restore, and an empty `diff` between the restored file and the backup. Tests never touch them: they use temp folders through `LOBBY_CLAUDE_SETTINGS` and `LOBBY_USER_DATA`. Lobby never opens the file that holds Claude Code's MCP servers: from Task 29b its entry is added and removed with the harness's own `claude mcp` command, tested against a stand-in program and, in one opt-in live test, against the real program with `CLAUDE_CONFIG_DIR` and `HOME` set to new temp folders.
- **Nothing private, anywhere it is kept.** The repository is headed public. No person's name, email address, home-directory path, private repository name, prompt text or captured tool input in a commit, a fixture or an issue. Write "the product owner". Before every push, run this and expect no output:

  ```bash
  git grep -nIE "$HOME|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}" -- . ':!pnpm-lock.yaml'
  ```

- **Branches.** Build work lands on `main` (the product owner, 2026-12-02): each task on a branch of its own, merged into `main` through a pull request. The repository stays private until the product owner makes it public, so everything on `main` still follows the rule above. The old `stage-1-2` branch was merged into `main` and is no longer used.
- **The harness login is not Lobby's.** Lobby never sees, reads or stores a harness login, key or token. Claude Code is reached by starting the installed `claude` program, never through the Claude Agent SDK. A Lobby hook never returns a decision.
- **The core ships no runtime package.** Lobby's own pages are plain TypeScript with no framework, and `apps/lobby/package.json` ends with an empty `dependencies`: the MCP library leaves in Task 20 and React in Task 24. Never add a runtime package without a decision record first (ADR 0020).
- **The board page is unprivileged.** Only the settings view can connect a harness or change a setting, with one exception: on the person's click, a microapp may ask for a permission its manifest declares in Lobby's own dialog, and Allow turns that switch on (ADR 0037). The main process checks which frame sent every call, and no check treats one microapp differently from another (ADR 0019).
- **Experiments are throwaway.** Code under `experiments/` is never imported by `apps/lobby`. Tests replay the fixtures the experiments captured, so no test asserts a message shape nobody has seen.

## Keeping the records in step

- **Issues.** When a task's last step is committed, tick its issue's "done when" boxes and close it with a comment naming the commit and the evidence. See [scripts/tracking/README.md](scripts/tracking/README.md).
- **Plan changes.** If a task is added, renamed or re-planned, change `scripts/tracking/items.json` in the same commit, then run `sync --write` and `check`.
- **Releases.** The pull request that raises Lobby's version also writes what is new in it, for the people who use Lobby, in `docs/releases/<version>.md` ([how](docs/releases/README.md)). A release stops without it (ADR 0103).
- **Decisions.** Never edit a decision away. Write a new record under [docs/adr/](docs/adr/README.md), mark the old one amended or superseded, and update the index. Say whether the product owner decided it or it was a writer's call.
- **Security.** A change to a protection updates its row in the [threat model](docs/security/threat-model.md) in the same commit.
