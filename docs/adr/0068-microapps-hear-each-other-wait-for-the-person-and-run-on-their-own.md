# 0068. Microapps hear each other, wait for the person, and run on their own

- **Status:** Accepted
- **Date:** 2026-12-17
- **Decided by:** the product owner, 2026-12-17, in chat: asked for the Lobby changes that let microapps take part in agent work instead of only showing it (events between apps, a tool call that waits for the person, follow-up turns, a page that stays alive in a shared session, a project for `host.js`, background wakes with notifications, a preview of a local server), and asked that they be reviewed, tested and merged. The names, limits and words below are the writer's call.

## Context

Three microapps were proposed that Lobby could not carry: a desk where agents ask the person questions without stopping, a radio where agents on different Macs say what they are editing, and office hours where teammates ask the host's agent about a project over a shared session. Each hit a limit of the library: an app could only pull from another, never hear it; a tool call had 30 s and could not wait for the person; an agent task was one turn; a tool served from the unseen page heard nothing from a shared session; `host.js` could not give a task a project, since a project needs a click; nothing ran unless a widget or page was open, and nothing could tell the person; and `openLink` opens only `https`.

## Decision

- **Events.** A manifest lists the events it publishes under `events` (at most 16 names). `window.lobby.events.publish(event, data)` sends a JSON value of at most 64 KB, at most 20 a second, to every frame of the publisher and of each microapp whose `uses` entry for the publisher names that event, while its `uses:<publisher>` switch is on, read at each publish (`apps/lobby/src/main/host/events.ts`). A `uses` entry may now name `events` with no `tools`. The switch's label says what it covers. Nothing is stored.
- **A tool that waits.** A tool with `"waits": true` has an hour instead of 30 s (`TOOL_WAIT_TIMEOUT_MS`). The bridge's `curl --max-time` goes from 120 s to 3720 s so an outside agent's call is not cut first. A background page stays while a call waits on it, as before.
- **Follow-up turns.** `agent.run({ ..., keep: true })` leaves the task's session open after a completed turn; `agent.followUp(taskId, { prompt, data }, onEvent)` is a new turn on it, admitted by the same gate and counted against the same hourly cap; `agent.end(taskId)` closes it. A kept session closes after 10 minutes with no turn, on a failed or cancelled turn, on a switch-off, and a microapp keeps at most 3.
- **A page kept in a session.** While a microapp is in a shared session, Lobby keeps its page loaded unseen (read every 2 s), and shared, agent and event pushes reach that page as they reach a widget. `window.lobby.surface()` tells a frame where it runs, so an app does a job in one place.
- **A project for host.js.** `shared.open({ project })`, right after a click, under `agent-projects` and for a folder on Lobby's list, lets `host.js` pass that project to a read-only `agent.run` with no click for as long as the session lasts; `host.project()` reads it. Any other project from a host page is refused in the main process.
- **Notifications and wakes.** Two new permissions. `notifications` (normal weight): `window.lobby.notify({ title, body })` shows a macOS notification whose title is always the microapp's name, at most 6 in ten minutes, and a click opens its page. `background` (strong weight, off at first sight): a manifest's `"wake": { "every": n }` (5 to 1440 minutes) wakes the open widget or page every `n` minutes through `onWake`, or loads the page unseen for one minute.
- **Preview windows.** `window.lobby.preview.open(port, path)`, right after a click, opens `http://127.0.0.1:<port><path>` in a window of Lobby's own, for a port in `local` with the `local` switch on: sandboxed, no preload, an in-memory session of its own, navigation held to that origin, no new windows, no permissions, Lobby's own title, at most 4 per microapp, closed when `local` goes off or the app is removed.

## Not built

- **`sessions.send(key, text)` and `sessions.focus(key)`.** Lobby has no channel into a terminal session the person started: a Lobby hook never returns a decision, and Lobby never types into another app. Claude Code's channels (an MCP server pushing `notifications/claude/channel`) are the one supported way, but during their research preview a channel that is not on Anthropic's allowlist loads only when the person starts `claude --dangerously-load-development-channels server:lobby`, and Lobby's bridge is a request-and-answer script that holds no connection to push on. Until channels leave the preview, a microapp reaches a running agent through a tool the agent calls, which can now wait for the person. Focusing a terminal session would need Lobby to find the terminal that runs it, which it does not know.

## Alternatives considered

- A per-call permission dialog for each event. Refused: the `uses` switch already names the other app, and an event carries no more than a tool result could.
- Keeping events for a frame that opens later. Refused: a queue needs limits and a store, and an app can read current state with a tool when it starts.
- Showing a preview in a frame inside the microapp's page. Refused: the page would then sit beside a loopback page it could script or overlay; a window of Lobby's own keeps them apart.

## Consequences

- A microapp with an event listed can make every listening app's page do work 20 times a second at most. A listener treats each value as the publisher's words.
- A waiting tool holds its caller's turn, and one outside session's calls to Lobby go one at a time through the bridge.
- A kept page and a woken page cost a renderer process each while they live.
- New threat model rows 86 to 90.

## Revisit when

Claude Code's channels leave the research preview, or a harness offers another supported way to put text into a running session.
