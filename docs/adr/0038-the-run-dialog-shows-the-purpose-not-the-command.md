# 0038. The Run dialog shows the purpose, not the command

- **Status:** Accepted, amended by [0043](0043-the-run-dialog-marks-the-purpose-and-folds-the-command.md) (the purpose is marked as the microapp's, and the command is folded in when Always is offered)
- **Date:** 2026-12-08
- **Decided by:** the product owner, 2026-12-08, in chat, reviewing the Footprint mockup: "lets not show unnecessary 'Show command' there", then, asked whether for Footprint or for every microapp, "Every Run dialog". Keeping the size bound and the settings list as they are is the writer's call.
- **Amends:** 0024 (the dialog shows the program, each argument and the folder); 0034 (the dialog's "Show full command")

## Context

Since 0024 the dialog before a direct command named the program, each argument and the folder, and since 0034 they sat folded under "Show full command", open when the microapp gave no purpose. Reviewing the Footprint mockup, the product owner found the folded command noise: the person decides from the sentence, and a raw command tells most people nothing they can judge.

## Decision

The Run dialog, for every microapp, shows only:

- its sentence: "<microapp> wants to run a command to <purpose>.", or "<microapp> wants to run a command on this Mac." when the microapp gave no purpose;
- "It runs with your account's access.", at 14px;
- Don't run, Run once and, when it is offered, Always run.

It never shows the program, its arguments or the folder, and no longer says why Always is not offered.

**What is given up.** The person no longer sees what runs before saying Run once or Always. The microapp's purpose is all they judge by, and a purpose can say something other than what the command does: Lobby cannot check it.

**What still holds.** The `commands` switch, off at first sight; Don't run as the focused default, Escape and closing as Don't run, and the answers held back half a second; Always only for an exact command whose program the microapp cannot write, remembered character for character, so any change asks again; a remembered command in a new, empty folder each time; the caps on arguments, size and time; and settings' list of remembered commands, where each one's program and arguments can still be read and forgotten. The bound on how much a command may be stays, so that list stays readable.

## Alternatives considered

- **"Show full command" kept for every microapp** (0034): the product owner judged it unnecessary.
- **Hidden only for shipped microapps:** turned down by the product owner, "Every Run dialog".
- **The program's name alone:** says little more than the purpose, and invites the same reading of a command most people cannot judge.

## Consequences

- Threat model rows 23 and 71 say the dialog shows the purpose only, and name the gap above.
- The microapp guide tells authors the purpose is all the person reads.

## Revisit when

- A microapp is seen giving a purpose that hides what its command does.
- People ask to see the command before saying Always.
