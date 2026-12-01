# Experiment results and the gate decision

Plan Task 6, written 2026-11-30. Part B (stage 2) needs experiments 3 and 4. Tasks 14 and 15 also need experiment 6. Experiments 1, 2 and 5 inform stages 3 to 5.

| # | Question | Result | Fallback that now applies | Design sections affected |
|---|---|---|---|---|
| 1 | Meeting transcript from a launched `claude` | Not run yet (plan Task 5, needs the product owner) | None yet | 6.10 |
| 2 | A Lobby-supplied tool call inside a sandboxed page ([02](02-sandboxed-tools.md)) | **PASS** in both variants with nothing loosened. Stage 3 variant: `view` | None. Network blocking was shown for `connect-src 'none'` only; a per-domain allow-list is still to be built and tested in stage 3 | 6.3, 6.5, 6.6 |
| 3 | "Needs you" hooks in the terminal and the desktop app ([03](03-hooks.md)) | **FAIL** for the desktop app's idle event. Terminal: every event. Desktop: prompt, tool and stop events, no `idle_prompt`; `PermissionRequest` not tested | "The glance covers terminal sessions only, and the product owner is told" (design 7). See the decision asked below | 6.2, 9 |
| 4 | Permission routing from a launched `claude` ([04](04-permission-routing.md)) | **PASS**. Loopback HTTP MCP server works as the prompt tool. Isolation flags: `--restricted` | None. `--restricted` removes the command tools; see the decision asked below | 6.6, 6.7 |
| 5 | Direct connections between home networks | Not run yet (plan Task 4, needs the product owner) | None yet | 6.8 |
| 6 | Cursor hooks and protocol mode | Not run yet (plan Task 5b, needs the product owner) | None yet. Blocks Tasks 14 and 15 only | 6.2, 6.7 |

## Scrubbing check (step 2)

`grep -rn "$HOME" apps/lobby/test/fixtures` printed nothing on 2026-11-30.

## The connector contract (step 2a)

The rule: keep the one-shot contract if a resumed follow-up costs 70% or more of a fresh one in **both** time and money.

| Follow-up | `duration_ms` | Cost of this run |
|---|---|---|
| Fresh, given the summary in its prompt | 3,659 | $0.0447 |
| Resumed with `--resume` | 4,191 | $0.0161 |
| Resumed against fresh | **115%** | **36%** |

Time passes the 70% line; money does not. **The contract becomes a session with turns:** `openSession(req)` returning an object with `prompt(text, handlers): TaskHandle` and `close()`. Tasks 12 to 14 are re-planned before they start.

The numbers are one sample each, run in order, so the cache favoured the later runs. The gap in money (36% against a 70% line) is wide enough that a second sample is unlikely to flip it. `--resume` works together with `-p` and `--restricted`.

## What else the results change in stage 2

From the plan's "How results change Part B" table:

| Result | Change |
|---|---|
| Experiment 3 fails for the desktop app | Task 11 labels the glance "terminal sessions only", unless the product owner decides otherwise (below). |
| Experiment 3 shows no event between an approval and the end of a long command | A session keeps showing as waiting while an approved command runs (29.7 s in the test). Reported to the product owner before Task 11. |
| Script hooks slow a 20-tool run by more than 10%, or `async` refused | Did not happen: +1.6% (median 14,547 ms against 14,318 ms with no hooks), inside run-to-run noise, and `async: true` was accepted on every event. Task 10 stays as planned. |
| Experiment 4 passes only with a stdio server | Did not happen: the loopback HTTP server works. Task 12's endpoint stays as planned. |

Findings that are not in that table but change the build:

- **A rejected permission prompt sends no event** (experiment 3). Task 8 must clear "waiting for permission" on the next event of any kind.
- **A stopped approval endpoint still ends the run with `result: success`** and nothing written (experiment 4). Task 12 has to detect its own endpoint stopping.
- **A deny reply needs a `message` field** (experiment 4). The reply fixtures carry it.
- **Desktop payloads carry `session_title`** (experiment 3), the one field that tells them from terminal payloads.

## Decisions for the product owner

1. **Desktop sessions in the glance.** Either the glance says "terminal sessions only", as the design's fallback says, or a desktop session that has sent `Stop` counts as waiting for the person. A two-minute rerun of experiment 3's desktop half in a mode that asks would also settle whether the desktop app sends `PermissionRequest`.
2. **Commands in acting tasks.** `--restricted` is the only flag that keeps the login and keeps the person's rules, hooks and instructions out. It also removes `Bash` and the other command tools, so a task Lobby launches can read, search, edit and write but not run a command. Options: accept that for v1; or test whether `--tools` adds `Bash` back under `--restricted` (a short follow-up run); or use `--setting-sources project`, which keeps commands but keeps auto-memory and the working folder's own project settings.
3. **The model.** Under `--restricted` a task runs on the default model, not the person's chosen one; in the test that was about five times the cost per edit. Whether Lobby passes `--model` is open.
4. **The approval wait.** While an approved command runs, the glance cannot tell it from a session still waiting. Adding `PreToolUse` to the hook list would close that gap at the cost of one more event per tool call.
