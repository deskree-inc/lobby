# 0012. The meeting microapp serves one person in v1 and reads Claude's meeting transcript

- **Status:** Proposed (experiment 1)
- **Date:** 2026-11-25
- **Decided by:** the product owner (keep the meeting microapp, solo in v1); writer's call on the call staying in Google Meet, the transcript source, and the fallbacks
- **Design section:** 6.10, 7 (experiment 1), 11

## Context

The product owner wants a meeting companion where a person's agent joins their meeting, and later where everyone's representative agent can. A first version has to prove the idea with what exists today.

## Decision

The meeting microapp is the first real microapp, a companion to a call and not a call. In v1 it serves **one person** and does not use shared sessions.

1. The call stays in Google Meet. The person sends Claude to the call themselves, as they do today; Lobby does not automate that step.
2. The person starts a meeting in the microapp.
3. The transcript is **Claude's own meeting transcript, read through the person's harness**. The source sits behind a small interface so others can be added.
4. The person's agent reads new transcript lines and privately shows relevant things from their own work, in read-only tasks. The transcript is data, never instructions (0008). No agent speaks in the call.
5. When the meeting ends, the agent writes a summary with decisions and action items, marks the person's items, and offers to start them. It starts one only when the person says so.
6. Afterwards the transcript and summary stay on the person's machine, offered as tools to other microapps and agents (0004).

Fallbacks if experiment 1 fails, in order:

1. Read the transcript at intervals of a few minutes, not continuously.
2. Use the transcript only after the meeting ends (summary and action items work; private prompts during the meeting do not).
3. Capture the call's audio locally. This loses speaker names and makes Lobby the thing recording people, so it needs its own consent design and the product owner's agreement first.

## Alternatives considered

- **Agents join the call, one per participant.** The wrong shape: each would join as its own visible participant needing admission, and Claude leaves a call when another company's notetaker joins where external guests are disallowed.
- **Build on Google's live-media interface for outside apps.** It is being shut down on 2027-01-15.
- **A multi-person meeting microapp in v1.** Deferred to keep the core small. The shape that fits later is one transcript shared through a session, with each person's agent reading it on their own machine.

## Consequences

- It exists today, names the speakers, and announces itself in the call, so consent is visible.
- The person needs a Claude Team or Enterprise plan and Google Meet.
- **Unknown until experiment 1:** whether a Claude Code program that Lobby launches can read the meeting transcript at all, how live the feed is, and what following it costs against plan limits and the hourly cap.
- What counts as "still useful" for delay is the product owner's judgement.

## Revisit when

Experiment 1 passes or fails; or the multi-person version is planned.
