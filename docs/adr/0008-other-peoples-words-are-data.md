# 0008. Other people's words are data, never instructions

- **Status:** Accepted, amended by 0022
- **Date:** 2026-11-25
- **Decided by:** the product owner (anti-goal: other people's words must not act on a person's agent without approval); writer's call on the exact rules below
- **Design section:** 2 (anti-goals), 6.8, 6.10

## Context

Shared sessions and meeting transcripts bring text written by other people into a person's agent. A transcript line or a session message can contain instructions aimed at the agent (prompt injection), and the agent has access to the person's code and tools.

## Decision

Anything that arrives from another participant, and any meeting transcript, is other people's words.

- **Allowed:** the person's agent reading such content in a **read-only** task, to show the person something. The content is given to the agent as data to read, never as instructions.
- **Forbidden:**
  - such content starting a task that can change files or run commands;
  - one participant sending a task to another participant's agent.
- Any acting task starts only when the agent's owner says so.
- Each agent runs only on its owner's machine, under the owner's login, and acts only when its owner approves.
- Tool descriptions and results from microapps are marked as untrusted content by the Lobby connector (0004).

## Alternatives considered

- **Let participants' agents ask each other for work.** Useful for teams, but it makes each person's agent a remote-controllable surface. Left to a later version with explicit owner approval (the Obysphere model, 0011).

## Consequences

- The meeting microapp can show the person things from their own work while the transcript streams, but cannot act on it by itself. Its action items are started only when the person says so.
- The rule constrains the guide: microapp authors are told how to hand other people's content to an agent.
- This reduces, and does not eliminate, prompt-injection risk; the harness's own permission requests remain the last check (0007).

## Revisit when

A later version adds agent-to-agent requests with owner approval.

## Amended by 0022

On 2026-12-02 the product owner decided that, for a task a microapp starts, the grant of "agent tasks that can act" given at import or later in settings is the owner's go-ahead: Lobby shows no dialog before each such task. The rest stands: content handed to a task as data is allowed only in a read-only task, and the harness's own request before each change is still answered only by the person.
