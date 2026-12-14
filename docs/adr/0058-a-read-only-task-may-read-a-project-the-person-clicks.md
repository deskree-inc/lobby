# 0058. A read-only task may read a project the person clicks

- **Status:** Accepted
- **Date:** 2026-12-13
- **Decided by:** the product owner, 2026-12-13, in chat, for the Architecture map microapp: pick a project from a panel listing every project the person's agents worked in, filter it by Claude Code or Codex, and see that project's map, with no folder to pick in settings. Writer's calls are marked below.
- **Amends:** [0040](0040-the-project-list-reads-every-agents-past-sessions.md) (each folder on the list now keeps which agents ran there)

## Context

A microapp's agent task reads only its own work folder and the folders the person picked for it in settings (`folders` in `lobby.json`). The page never learns those folders' paths. A microapp that maps whichever project the person chooses from Lobby's project list therefore could not point its agent at that project. Granting a parent folder, such as the person's whole projects folder, works today, but the agent can then read every project under it, and projects outside it cannot be mapped.

Lobby's project list (0036, 0040) already holds every folder a session ran in, from the hooks and from Claude Code's and Codex's past session files, but it did not keep which agent ran there.

## Decision

- **A new permission, `agent-projects`:** "Read your projects with your agent", "Your agent reads the project you click in this app and answers. It never changes it." Its weight is strong, and like every declared permission it is off at first sight until the person turns it on or allows it in Lobby's dialog (0037). *Writer's call:* a permission of its own rather than `sessions` with `agent-read`, so that no microapp already holding those two gains the right to read every project without being asked again.
- **`window.lobby.agent.run` takes `project`,** a place's `folder` from `sessions.projects()`. Lobby gives the task that folder, read-only, beside the microapp's work folder and its granted folders. A task with `project` is refused, before the gate counts it, when:
  - `agent-projects` is off: "Reading your projects is switched off for this microapp";
  - the task can act: "A task that can act cannot be given a project.";
  - the folder is not a place on Lobby's project list, as read at that start, is gone, or is Lobby's own folder, inside it or around it: "That folder is not a project on Lobby's list."
- *Writer's call:* **only right after a click or key press in the microapp's frame,** read in the preload where the page cannot reach it, as for `openPage` and the servers calls: "A task that reads a project starts only right after a click or key press." A microapp cannot go through the person's projects on a timer.
- *Writer's call:* the task still needs `agent-read`, and the gate's cap counts it like any other task.
- **`sessions.projects()` answers under `agent-projects` too,** not only under `sessions`, since a microapp that reads projects needs their list. It still gives only folders, never a session's title or status.
- **Each project carries `harnesses`:** the agents that ran in any of its places, in the order Claude Code, Codex, Cursor. Lobby records the harness a hook names, and Claude Code or Codex for a folder named by that agent's past session files. Kept in `projects.json` beside the folders.
- Switching `agent-projects` off cancels the microapp's running tasks, as switching `agent-read` off does.

## Alternatives considered

- **Grant a parent folder through `folders`.** Works with no change to Lobby, but the agent can read every project under that folder, and none outside it.
- **`sessions` and `agent-read` together allow it.** Not chosen: it widens what an already-granted pair allows, without the person being asked.
- **Lobby's own dialog for each project, the first time.** Not chosen for now: the person already chose the project with their click, and the switch says what the microapp may do. Revisit if a microapp is seen to word its buttons to mislead.
- **The page reads the project itself** (a file list and counts with no agent). Not chosen: a new way for a page to read the disk, with its own rules, for numbers the agent can count.

## Consequences

- A microapp with `agent-projects` and a click can have its agent read any project on Lobby's list, including files such as `.env`, and the agent's answer reaches the page. With a `network` host on, the page could send it on. The click, the strong switch and the read-only task are the defences; threat-model row 78.
- `Project` in `lobby.d.ts` gains `harnesses`, and `agent.run`'s request gains `project`.
- The Architecture map microapp in Lobby's public microapps repository is the first to use it.

## Revisit when

A microapp needs to write in a project, or a project must be read without a click (a scheduled refresh).
