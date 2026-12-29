# 0024. How a direct command is approved

- **Status:** Accepted, amended by 0034 (Always is back, in a new, empty folder) and 0038 (the dialog shows the purpose, not the command) and by [0109](0109-git-and-gh-in-a-microapps-command-run-on-windows.md) (git and gh on Windows)
- **Date:** 2026-12-02
- **Decided by:** the product owner, 2026-12-02
- **Amends:** 0016 (settles its open question of how a direct command is approved)
- **Design section:** 6.4, 6.6; decisions 1 and 24 of the stage 3 plan (`docs/superpowers/plans/2026-12-02-stage-3-microapp-platform.md`)

## Context

Record 0016 lets a microapp run a command on the person's machine without the agent, as a permission of its own that is off by default and shown with the strongest warning. No harness prompt stands in front of such a command, so Lobby has to ask the person itself. Record 0016 left open how: every time, once per exact command, or by a list the person sets for that microapp. It is the riskiest thing a microapp can do.

Asked on 2026-12-02, the product owner said: "should be ask every time, allow for the rest or always, depends on the user, the ask once and saved or keep asking everytime".

## Decision

- **Direct commands are in stage 3.**
- **Lobby asks before every run by default,** in a macOS dialog that names the microapp and shows the program, each argument and the folder as plain text. It has three buttons:
  - **"Don't run"**, the default;
  - **"Run once"**;
  - **"Always run this command"**, which is remembered for that microapp and that exact program, arguments and folder.
- **The person chooses per command whether it keeps asking or is asked once and saved.** A remembered command runs without the dialog. The same program with one argument changed, or from another folder, asks again.
- **Settings lists each microapp's remembered commands** and can forget each one.
- **Switching the direct-command permission off forgets every remembered command** of that microapp and ends any that is running. Switching it on again starts from nothing remembered.
- **A command runs in the microapp's own work folder** (`microapp-data/<id>/work/`), started as a program with its arguments and never through a shell, with only `HOME`, `PATH`, `USER` and `LANG` in its environment.
- Its output and its run time are capped, and nothing of its output is written to disk or logged.

## Amended 2026-12-02: "Always" is off

The security reviews of Task 54 showed that a remembered command can be made to run code the person never saw. It runs in the microapp's work folder, which the microapp can write after the person said Always, and the program can load from that folder what no argument names: a config file, a `.git` folder, or a script's interpreter. One review demonstrated it. No list of program names closes this. The sound shape would run each remembered command in a new, empty folder that Lobby makes for that run.

Shown both choices, the product owner decided on 2026-12-02: "Leave it off". So:

- **The dialog has two buttons, "Don't run" (the default) and "Run once".** Every run is asked about. Nothing is remembered.
- **"Always run this command" is not offered,** and settings has no list of remembered commands to show. The code behind it stays switched off by one constant, `OFFER_ALWAYS`, for a later decision.
- **A command is started with `spawn`, never through a shell,** as the leader of a process group of its own, so its time limit and the switch can end what it starts.
- The other points of the Decision above stand. Bringing Always back is a new decision, and should take the empty-folder shape.

## Alternatives considered

- **Ask every time, with no way to remember.** Safest. Turned down by the product owner, who wants the person to choose, per command, between being asked every time and being asked once.
- **A list of allowed commands the person writes for each microapp.** Most flexible. Not chosen: it asks the person to write command lines before anything has asked them anything.
- **Remember a program and allow any arguments.** Fewer dialogs. Not chosen: changing one argument can change everything a program does.

## Consequences

- A command the person chose to always run runs without asking for as long as the permission stays on. That is the person's choice, made per command, and it is shown and can be taken back in settings.
- Text a microapp got from other people can still reach a command's arguments; Lobby cannot tell. What Lobby enforces is what it can see: content handed over as `data` never reaches a command, and any command the person has not remembered is asked in the dialog (0016, confirmed 2026-12-02).
- Lobby's folder gains `always-run.json`, mode 0600, holding the remembered program, arguments and folder for each microapp, and no output.
- The plan's Task 54 builds this and Task 65 lists the remembered commands. The threat model's row 23 is updated there.

## Revisit when

People are seen always-running commands they would not have approved one by one, a microapp needs a command whose arguments change every run, or `host.js` (stage 4) asks for direct commands, which 0016 still leaves open.

## Amended by 0038 (2026-12-08)

The dialog no longer names the program, each argument or the folder: it shows the microapp's purpose, "It runs with your account's access." and the answers. See [0038](0038-the-run-dialog-shows-the-purpose-not-the-command.md).
