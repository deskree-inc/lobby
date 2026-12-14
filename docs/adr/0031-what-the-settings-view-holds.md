# 0031. What the settings view holds

- **Status:** Accepted, amended by [0055](0055-the-relay-has-a-settings-page-of-its-own.md) (the relay's rows on a Relay page of their own)
- **Date:** 2026-12-07
- **Decided by:** the product owner, 2026-12-07, in chat, row by row. Which task builds each row, and the order, are the writer's calls.
- **Amends:** 0017 (Lobby also contacts a relay when the person clicks Check again)
- **Design section:** 6.1 of [the widget board design](../superpowers/specs/2026-12-01-widget-board-design.md)

## Context

The widget board design says settings holds the harness rows, the "Model for tasks Lobby runs" field and "Opened on N of the last 14 days". The stage 3 and stage 4 plans add the microapp rows, the lobby command and the session settings.

The settings page built for Tasks 11, 25 and 28 (merged on 2026-12-04) draws more than that, on sample values with buttons that do nothing. No design, plan or record named those rows, so on 2026-12-07 the product owner went through each one.

## Decision

The page as built is the approved look for every row below. These rows are kept and get tasks:

- **General:** Open at login; Keep in the menu bar; Play a sound; Badge on the Dock icon; Theme (System, Light, Dark). Tasks 111 and 112.
- **Privacy:** Clear the session list; Clear the opens count; Show the agent settings backups in Finder; Show Lobby's folder in Finder. Task 113.
- **Shared sessions:** the relay's Reachable line with "Check again", and the "Open now" list with End for a session the person hosts and Leave for one they joined. Task 115.
- **Updates:** the version line, "Check now", "Check for updates automatically" and "What's new". Lobby updates itself in v1. How it does so is [0032](0032-lobby-updates-itself.md), and its tasks are planned once that record's prerequisites are met.

These rows are taken out of the page (Task 114):

- The Gemini CLI row in Agents. No Gemini connector is planned.
- The "Open invitation links in Lobby" switch. Lobby always handles `lobby:` links (Task 108).

## Alternatives considered

- **Keep only what a plan already named, and take the other rows out.** Offered to the product owner. Turned down: they wanted the page as drawn to work.
- **Leave Updates out of v1 and show only the version.** Recommended by the writer, because nothing for packaging, signing or an update channel exists yet. Turned down by the product owner.

## Consequences

- Stage 2 gets four more tasks and stage 4 gets one, so both milestones have more open issues than before 2026-12-07.
- A setting that changes how Lobby starts or shows itself (open at login, the menu bar icon, the Dock badge) is tested through a seam. No test registers anything with the system, the same rule Task 108 follows for links.
- Updates rests on 0032, which is Proposed: it waits on an Apple Developer Program account and on the repository being public.

## Revisit when

A row turns out to be unused, or the menu bar icon conflicts with "one window of its own" in 0020.
