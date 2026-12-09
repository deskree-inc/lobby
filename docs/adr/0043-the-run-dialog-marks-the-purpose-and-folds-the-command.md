# 0043. The Run dialog marks the purpose as the microapp's, and folds the command in when Always is offered

- **Status:** Accepted
- **Date:** 2026-12-09
- **Decided by:** the product owner, 2026-12-09, in chat, on issue #281: "B and C". Asked how the command should appear for C, they chose "Folded" (a "Show command" disclosure, closed at first). The exact wording of the lines is the writer's call.
- **Amends:** [0038](0038-the-run-dialog-shows-the-purpose-not-the-command.md) (the dialog never shows the command)

## Context

Since 0038 the Run dialog shows only "<microapp> wants to run a command to <purpose>.", "It runs with your account's access." and the answers. An automated security review of `main` flagged two problems, and 0038's own "Revisit when" covers both:

- "Always run" remembers an exact program and its arguments and later runs it with no dialog, yet the person agrees to it without ever seeing what is remembered.
- The microapp's purpose finishes Lobby's own sentence, so an imported microapp can describe a harmful command in harmless words, and it reads as if Lobby said it.

## Decision

- **B. The purpose is marked as the microapp's claim.** With a purpose the dialog reads "<microapp> wants to run a command." and, on the next line, "It says: <purpose>.", escaped as before. With no purpose it reads "<microapp> wants to run a command on this Mac." as before. "It runs with your account's access." stays.
- **C. The command can be seen before Always.** When "Always run" is offered, the dialog has a "Show command" disclosure, closed at first, that holds the program and each argument, escaped as 0024 and 0034 showed them. The folder is not shown, because a remembered command runs in a new, empty folder (0034). When Always is not offered, the dialog stays as 0038 has it, with no command and no disclosure.

Everything else 0038 kept still holds: "Don't run" is the focused default, the answers are held back for half a second, the size bound applies, and Settings lists remembered commands.

## Alternatives considered

- **A. Keep 0038 as it is:** turned down by the product owner.
- **D. Show the command for imported microapps only:** 0038 had already turned down hiding the command for shipped microapps only, and the product owner didn't pick it.
- **The command in plain view whenever Always is offered:** offered, and the product owner chose "Folded" instead, which keeps the dialog as short as 0038 made it.

## Consequences

- Threat model rows 23 and 71 describe the new lines and the disclosure. The microapp guide tells authors their purpose appears after "It says:".
- Built by factory job 094, issue #281.

## Revisit when

- People open "Show command" rarely enough that it adds nothing, or often enough that it should be open by default.
