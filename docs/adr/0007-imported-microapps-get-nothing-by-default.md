# 0007. Imported microapps get nothing by default

- **Status:** Accepted, amended by 0016 and 0025
- **Date:** 2026-11-25
- **Decided by:** writer's call, on the product owner's anti-goals (an imported microapp must not prompt a person's agent in their code without approval; no unseen use of the plan allowance)
- **Design section:** 2 (anti-goals), 6.6

## Context

Microapps can be written by anyone, including a person's own agent, and imported from a git URL. They can ask the person's agent to do work, and that agent can read and change code.

## Decision

- A microapp declares what it wants in the manifest, and the person approves that at import.
- Its page runs **sandboxed**, with network access only to the domains it declared.
- Its agent tasks run in the microapp's own empty folder unless the person grants a repository or folder.
- Its agent tasks are **read-only by default**. A microapp that wants tasks that change files or run commands must declare that, and the person approves it at import.
- Approval at import **never replaces the harness's own permission requests**. When a task wants to edit a file or run a command, Lobby shows the request to the person, and only the person answers it. A microapp can never answer a permission request.
- An imported microapp **stays at the version imported**. It updates only when the person asks, and if its permissions or tools changed the person approves again.
- Every agent task a microapp starts appears in the session glance. Each microapp has an on/off switch for agent access and a cap on tasks per hour.
- A local program is not sandboxed like a page, so when local programs are built, importing one shows a stronger warning. In v1 such an import is refused (0001).
- Lobby never runs a build at import (0001).

## Alternatives considered

The design did not compare alternatives; the rules follow from the anti-goals. They rule out, by construction, letting import approval stand in for the harness's own permission requests, and updating an imported microapp without the person asking.

## Consequences

- Adding a microapp has friction at import by design.
- Routing the harness's permission requests to Lobby is unverified for the launched Claude Code program (0003, experiment 4).
- A runaway microapp can still use plan allowance up to the hourly cap; the cap and the switch are the guard.

## Revisit when

A signed or reviewed microapp channel exists, or the sandbox is shown to be too tight or too loose in use.

## Amended by 0016

Approval is no longer only at import. Since 2026-11-26 each microapp has a page in settings where every permission it holds has its own switch, changeable at any time, and running commands directly is a permission of its own beside acting agent tasks. The rest stands: an imported microapp gets nothing by default, and import approval never replaces the harness's own permission requests.

## Amended by 0025 (2026-12-02)

The product owner decided on 2026-12-02 that a microapp's agent tasks have no hourly cap by default. The person can set one per microapp in settings, from 1 to 100 in a rolling hour. "Nothing by default" still holds for the permission itself: agent tasks stay off until the person switches them on. See [0025](0025-agent-tasks-a-microapp-starts.md).
