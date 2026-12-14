# 0013. The harness test order is Claude Code, then Cursor, then Codex

- **Status:** Accepted, amended by 0042 (Codex moves past v1) and 0051 (Lobby no longer starts a Cursor task)
- **Date:** 2026-11-26
- **Decided by:** the product owner (the order, and showing Cursor sessions in the glance in a limited form)
- **Amends:** 0002 (which harness is tested second) and 0009 (which harnesses the glance covers)
- **Design section:** 6.2, 6.7, 8

## Context

The design said v1 is tested on Claude Code and Codex, with Cursor as an untested entry in the protocol connector and left out of the session glance. When the plan was written, Codex was not installed on the build machine and had no login there, while Cursor's agent was installed and signed in. The product owner then set the order of importance: Claude Code first, Cursor second, Codex last.

## Decision

| Harness | Route | Order | Session glance |
|---|---|---|---|
| Claude Code | Launch the unmodified program (0003) | First, tested | Full: running, waiting, idle, finished |
| Cursor | Agent Client Protocol (`agent acp`) | Second, tested | Limited: running or finished only |
| Codex | Agent Client Protocol, through its adapter | Last, added once it is installed | Full, once the person trusts Lobby's hook inside Codex |

- Stage 2 builds and tests the protocol connector and the glance with Cursor. Codex is added afterwards and does not hold up the stage check.
- A Cursor session shows only as running or finished, because Cursor's hooks have no event for "waiting for approval". The settings panel says so.
- Lobby never listens to a Cursor hook event on which a script that prints nothing blocks the action (`preToolUse`, `beforeShellExecution`, `beforeMCPExecution`, `beforeReadFile`, `subagentStart`). Lobby's hook never returns a decision, so it stays off the events that expect one.
- A Cursor task runs on the person's existing login. Lobby never passes a key or token to it, and never selects an "always allow" answer to a permission request.

## Alternatives considered

- **Install Codex and keep the design's order.** Keeps the design as approved, and Codex has an approval event for the glance. Turned down by the product owner in favour of the harness they rank second.
- **Cursor for tasks only, not in the glance.** A smaller stage 2. Turned down: a Cursor session finishing is still something the person wants to see.

## Consequences

- A sixth experiment (plan Task 5b) comes before the Cursor tasks: which hook events are safe to listen to, whether hooks fire for the command-line agent and for protocol-mode sessions, and what a protocol-mode permission request looks like. Cursor's documentation leaves all three unstated.
- Cursor's hooks file has a different shape from Claude Code's, so the hook installer handles two shapes. The forwarding script is unchanged, because every harness's hooks can run a command.
- Cursor's hook payloads carry the person's email address and a transcript path. Neither is stored, and both are scrubbed from fixtures.
- In protocol mode Cursor loads the person's own MCP configuration. If the experiment confirms that a person's servers or rules apply to a task Lobby starts, that is reported before the connector is built, because the trust rules of 0007 assume a microapp's task gets nothing the person did not grant.
- Cursor's terms are silent on this use and allow suspension at any time (design section 11). Written confirmation before a public launch is still required.

## Revisit when

Experiment 6 fails for hooks (Cursor leaves the glance) or for protocol mode (Codex becomes the second tested harness), or Cursor ships an approval event.

## Cursor's limits accepted (2026-12-01)

Experiment 6 found two things Lobby cannot change about a Cursor task it starts: the task loads the person's own Cursor MCP servers and rules although Lobby sends none, and a command on the person's own Cursor allowlist runs without a permission request, in a read-only task too. So rule 8 of the threat model (a task Lobby starts gets nothing the person did not grant) does not hold for Cursor. The product owner accepted both on 2026-12-01. Lobby offers Cursor and says in plain words what a Cursor task inherits (threat model row 11).

## Amended by 0051 (2026-12-09)

Lobby no longer offers Cursor: the task view starts no task of the person's own, so the last sentence of the section above no longer applies. Lobby starts no Cursor task, and the limits accepted above reach only Cursor sessions the person starts outside Lobby. See [0051](0051-no-session-glance-and-no-task-of-the-persons-own.md).
