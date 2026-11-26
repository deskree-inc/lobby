# 0011. Use nothing from Obysphere in v1

- **Status:** Accepted
- **Date:** 2026-11-25
- **Decided by:** the product owner ("we don't need to include things from Obysphere yet")
- **Design section:** 3, 5.2, 10

## Context

Obysphere is a team product that already provides a shared space where each person has a representative agent: identity, a live directory, channels, owner approval before an agent answers, and optional end-to-end sealing. It was first chosen for v1 as the way people reach each other.

## Decision

v1 uses nothing from Obysphere: no identity, presence, channels or asking each other's agents. People reach each other only through Lobby's own relay (0005). Reusing Obysphere stays on the later list.

## Alternatives considered

- **Reuse Obysphere for identity, presence, channels and asking each other's agents.** The security-sensitive half already exists and already enforces owner approval. It is store-and-forward and not real time, so it suits a meeting panel and not a game.

## Consequences

- No accounts or verified identity in v1; a participant is a chosen display name (0005).
- Lobby does not depend on a second product's availability or release cycle.
- Agent-to-agent requests, which Obysphere handles with owner approval, are not available (0008).
- A later integration for presence and asking each other's agents stays possible.

## Revisit when

Accounts or verified identity are wanted, or the team meeting microapp for several people is planned.
