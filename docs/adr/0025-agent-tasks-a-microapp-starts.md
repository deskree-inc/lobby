# 0025. Agent tasks a microapp starts

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the product owner, 2026-12-02, with decision 11 changed by the product owner the same day after experiment 9. One detail is the planner's call, open to correction; it is listed apart below.
- **Amends:** 0007 (its cap on tasks per hour)
- **Amended by:** 0051 (the person starts no task in the task view), 0083 (a microapp's task runs on the agent chosen in Settings: Claude Code, Grok Build or OpenCode), 0094 (a granted folder also reaches the microapp's own page)
- **Design section:** 6.4 to 6.7; decisions 2, 8, 9, 11, 15 and 23 of the stage 3 plan (`docs/superpowers/plans/2026-12-02-stage-3-microapp-platform.md`)

## Context

Stage 3 lets a microapp ask the person's agent to do work. The design says each task runs in the microapp's own empty folder unless the person grants one, is read-only unless the microapp declared and was granted acting tasks, shows in the session glance, and sits under a switch and an hourly cap (0007, 0016). Record 0022 settled that the grant of acting tasks is the go-ahead, with no dialog before each one.

The stage 3 plan asked what was still open: the cap's default, which harness a microapp's task runs on, whether such a task can reach microapps' tools, where its permission requests are answered, how long a task lives, and whether granted folders are built now. The product owner answered on 2026-12-02.

## Decision

- **No hourly cap by default.** In the product owner's words: "no cap by default but there might be a setting". The person can set a cap per microapp in settings, from 1 to 100 starts in a rolling hour. Starts are counted whether or not a cap is set, and the count survives a restart.
- **A microapp's task runs on Claude Code only** (decision 11, as changed on 2026-12-02). Cursor stays available for tasks the person starts in the task view.
- **"Read-only by default" holds** for every microapp's task, because every one runs on Claude Code.
- **A task is one turn:** one prompt, one answer, then the session closes.
- **Its permission requests are shown in the task view,** each saying which microapp started the task. Only the person answers them. The microapp receives the task's text and its end, never a request.
- **Tasks Lobby starts get microapps' tools, both kinds.** A task the person starts in the task view gets the board commands and every installed microapp's tools. A task a microapp starts gets microapps' tools too, within the limit below. Either way, each call goes through Lobby's own permission prompt and is answered in the task view.
- **Granted folders are built in stage 3.** The manifest declares each folder it wants, with a reason and whether it wants to change files there. The person grants each one with a folder picker in settings, and each has its own switch. A microapp's task runs in its own folder plus the granted folders that are switched on, passed to Claude Code with `--add-dir`. A folder switched off is left out of the next task.
- **How a harness takes an extra folder was found by prototype, not assumed** (experiment 9, [its result](../experiments/09-extra-folders.md)). Claude Code takes one with `--add-dir`, and with Lobby's isolation flags a folder not granted stays out of reach.

The planner's call, open to correction:

- **A microapp's task gets only the tools of microapps it declared** under "using another microapp's tools" and was granted, and never the board commands.

### Decision 11 changed after experiment 9

The product owner first answered, on 2026-12-02, that a microapp's tasks run on Claude Code or Cursor, with Lobby saying in plain words what a Cursor task inherits: the person's own Cursor MCP servers, rules and command allowlist. The planner's call was a choice per microapp in its settings page, Claude Code by default. "Read-only by default" would then have held on Claude Code only, because a Cursor task runs allowlisted commands without asking.

Experiment 9 then found that a Cursor task is confined to no folder. In its agent mode it read and edited a folder outside its working folder, and it read a folder it was not given, in read-only mode too, with no permission request. Cursor's protocol mode has no way to take an extra folder. So a microapp's own folder and its granted folders could not be kept as the edge of a Cursor task.

On 2026-12-02, after that result, the product owner changed decision 11: a microapp's tasks run on Claude Code only.

### What this adds up to

The product owner accepted this on 2026-12-02, knowing it. With no cap by default and the import grant as the go-ahead (0022), **a microapp granted acting tasks can start any number of them, with no ask before each task.**

What still stands in front of it:

- **The permission starts off.** In the import review, "agent tasks that can act" is a strong permission, shown with a strong warning and switched off until the person turns it on (0023).
- **Claude Code asks before each change,** and only the person answers, in the task view.
- **The switch stops it at once.** Switching acting tasks off cancels the microapp's running tasks and denies their pending requests (0016, 0022).
- **A task stays in its own folder plus the folders the person granted and left on,** because Claude Code is the only harness a microapp's task runs on.
- The person can also set a cap, and each task shows in the session glance under the microapp's name.

## Alternatives considered

- **A cap by default,** as 0007 and design 6.6 had it, with the number left to the builder. Turned down by the product owner: the cap is the person's own setting, and the switch is the stop.
- **Claude Code or Cursor, chosen per microapp.** The first answer to decision 11. Turned down by the product owner after experiment 9, because a Cursor task cannot be kept to its folders.
- **No microapps' tools in a microapp's task.** Simplest. Turned down by the product owner, who wants both kinds of task to reach them.
- **A long-lived session per microapp.** Cheaper for a microapp that asks often. Not chosen: one turn is easy to see, to count and to cancel.
- **Granted folders in a later stage.** Turned down by the product owner.

## Consequences

- A microapp with agent access can spend plan allowance until the person switches it off or sets a cap. The threat model's row 30 and its note on plan allowance say so (plan Tasks 37 and 53).
- A microapp's settings page offers no choice of harness, and no microapp's task inherits the person's Cursor setup.
- Experiment 9 showed that `--add-dir` gives an acting session's shell the folder too, so a folder granted only to read is kept read-only by the session's mode, not by the flag. Plan Task 73 builds granted folders for Claude Code on that result.
- The threat model's rule 8, rule 10 and rows 11, 22 and 30 are updated by the plan's Tasks 53, 55 and 73, which build this. Task 56 keeps the cap, and Task 66 shows these tasks in the task view.

## Revisit when

Cursor gains a way to keep a task to its folders, a microapp is seen starting tasks the person did not expect, people ask for a cap by default, or the planner's call above is corrected.

## Amended by 0051 (2026-12-09)

The task view no longer starts a task of the person's own, and Cursor is not offered there: it only shows the asks of the tasks microapps and drafts start, and opens by itself when one arrives. "Cursor stays available for tasks the person starts in the task view" and "a task the person starts in the task view gets the board commands" no longer apply. A microapp's task no longer shows in a glance under its name; see [0051](0051-no-session-glance-and-no-task-of-the-persons-own.md).
