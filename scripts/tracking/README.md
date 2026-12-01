# Tracking

Progress is tracked in GitHub milestones and issues, generated from the plan.

| What | Where it lives |
|---|---|
| The steps of a task | A plan file under `docs/superpowers/plans/`. `items.json` lists every plan under `plans`, and a task number appears in only one of them |
| Milestone, labels, blockers and "done when" for each task | `items.json` in this folder |
| Open or closed, and the evidence | The GitHub issue |

One milestone per stage of the design (section 8), plus one for the v1 success conditions. One issue per plan task, plus one per open decision and one planning issue per stage that is not planned yet.

## Commands

Run from inside the repository, with the `gh` program signed in.

```bash
node scripts/tracking/track.mjs status
```

Progress per milestone, and what is ready now: split into what waits on the product owner and what the executor can pick up.

```bash
node scripts/tracking/track.mjs check
```

Compares GitHub with the plan and with `items.json`, and exits non-zero on any difference. It reads the task list, the tasks that need the product owner and each task's `Consumes:` lines from the plan itself, so a wrong manifest is caught and not copied.

```bash
node scripts/tracking/track.mjs sync
```

Prints what would change. Add `--write` to make the changes. It creates and updates; it never opens, closes or deletes an issue, and it keeps boxes that were ticked on GitHub.

## Rules

- **Closing an issue:** close it with a comment that names the commit and the evidence, which is the test command's output or the result file's first line. Tick the "done when" boxes as each becomes true.
- **An experiment issue** also moves its decision record under `docs/adr/` to Accepted, or adds the record that supersedes it.
- **When the plan changes** (a task is added, renamed or re-planned), edit `items.json` in the same commit, run `sync --write`, then `check`.
- **Nothing private goes into an issue.** The repository is headed public: no person's name, home-directory path, private repository name, prompt text or captured tool input.
