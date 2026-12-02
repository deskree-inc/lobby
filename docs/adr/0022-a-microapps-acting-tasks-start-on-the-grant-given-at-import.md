# 0022. A microapp's acting tasks start on the grant given at import

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the product owner
- **Amends:** 0008 (its rule "any acting task starts only when the agent's owner says so", for tasks a microapp starts)
- **Design section:** 6.6, 6.8; question 10 of the stage 3 plan (`docs/superpowers/plans/2026-12-02-stage-3-microapp-platform.md`)

## Context

Record 0008 says any acting task starts only when the agent's owner says so. Stage 3 lets a microapp start agent tasks, and a microapp can declare tasks that change files or run commands ("agent tasks that can act"), which the person approves at import and can switch off at any time (0016). The stage 3 plan asked whether the person must also say yes before each acting task a microapp starts, in a dialog that names the microapp and shows the prompt.

## Decision

- **The grant of "agent tasks that can act", given at import or later in the microapp's settings page, is the person's go-ahead.** Lobby shows no dialog before each acting task a microapp starts.
- Everything else in 0008 stands:
  - Content a microapp hands an agent task as data, which may be other people's words, is allowed only in a read-only task. An acting task that carries data is refused.
  - One participant never sends a task to another participant's agent.
  - The harness's own permission request before each change is still shown to the person in Lobby, and only the person answers it (0007).
- The switch takes effect at once: switching "agent tasks that can act" off cancels the microapp's running acting tasks and denies their pending requests (0016).

## Alternatives considered

- **A dialog before each acting task**, naming the microapp and showing the prompt. Recommended by the planner, as the literal reading of 0008. Turned down by the product owner: the grant already says the person allows this microapp to act, and the harness asks before each change.

## Consequences

- A microapp that holds the acting grant can start acting tasks without the person seeing each prompt. The guards are the grant and its switch, the optional hourly cap, the harness's request before each change, and the task's row in the session glance.
- A microapp can still put other people's words into its own prompt; Lobby cannot tell. Refusing `data` in acting tasks keeps the honest path honest, and the guide tells authors to hand other people's words over as data (0008).
- The threat model's rule 10 and row 22 are updated by the stage 3 plan's Task 53, which builds this.

## Revisit when

A microapp is seen starting acting tasks the person did not expect, or shared sessions (stage 4) bring other people's words to a microapp that holds the acting grant.
