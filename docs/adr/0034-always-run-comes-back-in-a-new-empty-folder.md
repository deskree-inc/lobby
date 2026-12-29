# 0034. "Always run" comes back, in a new, empty folder

- **Status:** Accepted, amended by 0038 (no "Show full command") and by [0109](0109-git-and-gh-in-a-microapps-command-run-on-windows.md) (Always on Windows)
- **Date:** 2026-12-06
- **Decided by:** the product owner, 2026-12-06, in chat: a microapp that measures the disk on every open asked every time, and they chose to bring Always back in the shape 0024's amendment named, and to have the dialog say plainly what a command is for. The rules for offering Always, the wording and the length of the microapp's words are the writer's calls.
- **Amends:** 0024 (its 2026-12-02 amendment, "Always is off")

## Context

0024 offered three answers to a direct command: Don't run, Run once and Always run this command. Its amendment switched Always off: a remembered command ran in the microapp's work folder, which the microapp can write without asking (an acting agent task, a Run-once command, the command's own output), and a program loads from its folder what no argument names, such as a config file, a `.git` folder or a script's interpreter. It named the sound shape: run each remembered command in a new, empty folder Lobby makes for that run.

With Always off, a microapp that keeps a view up to date, such as Footprint measuring the disk, shows the dialog every time it opens.

## Decision

- **Always is offered again.** The dialog has "Don't run" (the default), "Run once" and "Always run". Only Always is remembered: that exact program and arguments, for that install of the microapp, as before. Settings lists each one under its microapp, and forgetting one there makes it ask again. Switching `commands` off forgets them all.
- **A remembered command runs in a new, empty folder,** that first time and every time after: Lobby makes it in the system's temporary folder, outside every folder the microapp can write, and removes it when the command is done. Run once still runs in the microapp's work folder.
- **Always is offered only when what the command reaches by name is out of the microapp's hands:** an absolute program reached through no folder or link the microapp can write; no argument that names a folder the microapp can write (its data folder or a folder granted for writing, by path, by the path it really is, or from the home folder as `~/` or `$HOME/`); and no folder granted for writing that is the home folder, holds it, or lies in its hidden folders or its Library, where programs read their settings. A shell or an interpreter may be remembered: what it runs is its arguments, which the person read.
- **The microapp says what the command is for, and Lobby asks in a dialog of its own.** `run(argv, { purpose })` takes one line of at most 120 characters that finishes Lobby's sentence: "Footprint wants to run a command to measure disk space used by your projects." Under it, Lobby's own line "It runs with your account's access.", then "Show full command", which opens the program, each argument and the folder, every character that does not print as itself escaped. With no purpose the sentence is Lobby's ("… wants to run a command on this Mac.") and the command starts shown. The system alert could not fold the command away and clipped a long one, so this is a window of Lobby's own (`lobby-app://ask/`, a sheet on Lobby's window, with a preload that answers only that window): no microapp can draw it, read it or click it. "Don't run" has the focus; Escape and closing it are "Don't run"; the other buttons wait half a second after it shows, so a click meant for the microapp's page cannot land on one. One dialog shows at a time.
- **When Always is offered, the dialog says what it means:** "Always: it runs without asking from now on. You can stop it in Settings."

## Alternatives considered

- **Keep Always off.** Every open of a page like Footprint's asks. Turned down by the product owner.
- **A switch in Settings that lets a microapp run any command without asking.** Turned down: the dialog is the only place the person sees what runs, and such a switch would let a later version of the microapp run anything.
- **Keep 0024's list of programs Always is never offered for (shells, interpreters, git, find and the like).** With the empty folder, those programs no longer find anything the microapp left; the list would only keep out commands whose whole text the person read, such as a measuring script.
- **No words from the microapp.** The program and arguments alone do not say why; the person asked for a short, clear reason.
- **Keep the system alert, with the purpose as a first line.** Tried on 2026-12-06: the script filled the alert, and the reason was lost above it. Turned down by the product owner.

## Consequences

- After one Always, a remembered command runs whenever the microapp asks, for as long as `commands` stays on and the command does not change by a character.
- The sentence's purpose is the microapp's claim, and the command that runs is folded away under it. Lobby cannot check the claim, and most people will not open the command. Apps' own reasons in macOS's permission prompts work the same way.
- A remembered command can still read what it names by a path Lobby cannot see in the text, such as a path a script builds while it runs. The person approved that text; the dialog shows all of it.
- A remembered command that relied on files in the work folder finds an empty folder instead. A microapp that keeps files between runs names them, and then Always is not offered.

## Revisit when

A remembered command is seen doing something its text did not show, or microapps need commands whose arguments change every run.

## Amended by 0038 (2026-12-08)

"Show full command" is gone from every Run dialog, and the dialog no longer says why Always is not offered. Always is offered by the same rule. See [0038](0038-the-run-dialog-shows-the-purpose-not-the-command.md).
