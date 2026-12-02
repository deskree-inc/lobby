# 0021. Every board action is a command, and the Lobby connector ships in stage 2

- **Status:** Accepted
- **Date:** 2026-12-01
- **Decided by:** the product owner (Lobby is AI native: whatever the person can do by clicking, their agent can do for them; named commands; the agent connection pulled into stage 2). The details the writer proposed are listed apart below.
- **Design section:** 6.5 and 8 of the Lobby design; sections 6.11 and 6.12 of [the widget board design](../superpowers/specs/2026-12-01-widget-board-design.md)

## Context

The Lobby design already had a Lobby connector: one MCP server named for Lobby, added to each harness's configuration, through which the person's agent calls microapps' tools. It was planned for stage 3, with the rest of the microapp platform.

On 2026-12-01 the product owner said the default and main idea is that everything happens inside Lobby, seamlessly, and that Lobby is AI native. Asked whether that meant named commands now or the agent connection now, the answer was both.

## Decision

- **Every action the board offers is a named command in the main process.** The board's buttons and drags call those commands, and nothing on the board changes state any other way. So the agent's path and the person's path are the same code.
- **The commands of stage 2:** list microapps, read the board, add a widget, remove a widget, move or resize a widget, open a microapp (inside, or outside when asked), close a microapp, and bring Lobby forward.
- **The Lobby connector moves from stage 3 into stage 2.** In stage 2 its tools are those commands and nothing else. A microapp's own tools join it in stage 3, under the rules the Lobby design already sets.
- **An experiment comes first** (experiment 8), because nothing has yet shown a session started outside Lobby loading a server from the person's own harness configuration. If the desktop app does not load it, the connector covers terminal sessions and the product owner is told.

Details the writer proposed. The product owner approved them with the design on 2026-12-01 without discussing each one, so they are open to correction:

- **What is not a command:** connecting or disconnecting a harness, changing any setting, switching a microapp's permission, installing or removing a microapp, and reading session status. An agent can do nothing the person could not undo with a click.
- **The harness's own permission prompt stands in front of every call,** and Lobby adds no approval of its own.
- **A separate switch per harness in settings,** "Let my agent operate Lobby", off until the person turns it on. Seeing the person's sessions and being operated by their agent are different things to agree to.
- **The server listens only while a switch is on.**
- **The file that holds a harness's MCP servers is a real harness settings file.** It is never edited without the product owner's go-ahead in chat, a backup, a restore and an empty `diff`, and tests never touch it.
- **The wire form of Lobby's server follows a recording.** The widget board design says the hand-written server answers "as plain JSON replies". Experiment 4 recorded the real `claude` program waiting on an event stream with a keep-alive every 15 seconds. So the plan first records what the merged server answers the real program and the new server reproduces that, request by request (planner's call, 2026-12-01).

## Alternatives considered

- **Named commands now, the agent connection in stage 3.** The smaller step, and the one the writer recommended. Turned down by the product owner, who wanted the agent able to operate the board from the start.
- **Let the agent drive the screen as a person would.** No commands to design. Turned down: it is slow, it breaks when the look changes, and it would reach settings.
- **One switch for hooks and the agent together.** Simpler settings. Turned down: a person may want the glance without letting an agent rearrange their board.

## Consequences

- Stage 2 is larger. It now holds the commands, experiment 8 and the connector, on top of the board.
- An agent that was steered by something it read can rearrange the board or open a microapp. The harness's prompt stands in front of each call, no command reaches settings, permissions or a harness, and everything a command does can be undone with a click. From stage 3, opening an imported microapp is running a stranger's page, and this is looked at again then.
- The approval tool and the connector are served by the same small server (0020), so a mistake there affects both.
- The agent cannot read session status in stage 2. That belongs to the glance and reaches an agent only when microapps' own tools arrive.

## Revisit when

Experiment 8 fails for the terminal, a command turns out to do something a click cannot undo, or imported microapps arrive and "open a microapp" has to be looked at again.

## What stage 3 changes about the connector (2026-12-02)

The product owner answered the stage 3 plan's questions on 2026-12-02. This record's decision stands. Three things change around it:

- **Microapps' tools join the connector,** as the decision above said they would. A microapp's tools reach sessions outside Lobby only while its "tools for outside sessions" switch is on, which is off by default for every microapp, shipped or imported. Each tool is named `<microapp id>__<tool name>`, and a microapp's name, description and tool text reach the agent marked as written by its author, `list_microapps` included (decisions 7, 28 and 29; plan Task 49).
- **The board commands stay as they are for imported microapps** (decision 13). "Open a microapp" opens an imported one the same way as a shipped one. No command was taken away or given an approval of its own.
- **One more tool, `start_microapp_draft`** (decision 17; plan Task 74). It hands the person's own agent a new draft folder and the microapp guide. It installs nothing: the folder is reviewed in settings like a dropped one, and installing stays a click there (0023).

Tasks Lobby starts also reach the connector's tools from stage 3, each call asked through Lobby's own permission prompt (0025).
