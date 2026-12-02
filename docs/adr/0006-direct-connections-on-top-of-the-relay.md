# 0006. Direct peer-to-peer connections on top of the relay

- **Status:** Proposed (experiment 5), amended by 0026
- **Date:** 2026-11-25
- **Decided by:** the product owner (direct connections in v1 so a fast action game works, where each player sees the others move); writer's call on the details
- **Design section:** 6.8, 7 (experiment 5), 11

## Context

Through the relay every message takes an extra hop, which is too slow for a fast action game. The product owner wants to be able to generate such a game in v1.

## Decision

- Lobby tries a **direct connection first** between each participant's machine and the host's, using the web engine's built-in peer-to-peer data connection (WebRTC data channels). The relay is the meeting point where machines exchange addresses.
- **The relay is the fallback.** When a network blocks direct connections that participant stays on the relay and everything still works, more slowly. No separate fallback server.
- **Star shape:** every participant connects to the host, not to each other.
- **Two kinds of message.** A microapp sends each message **reliably** (always arrives, in order) or **fast** (may be dropped when late). Positions go fast; scores and joins go reliably. On the relay fallback fast messages are still delivered, without the speed benefit.
- Finding a machine's public address uses a standard address-discovery service. A public one is the default and the address is a setting, so a team can run its own beside the relay.
- Sessions stay encrypted with the invitation's key on both paths.
- A direct connection shows each machine the other's network address. Lobby says so when a person joins, and a **setting keeps a person on the relay only**.
- Design target: eight players per session, to be measured.

## Alternatives considered

- **Relay only** (the position just before this decision). Simpler and nothing exposed, but the product owner wants a fast action game, which the extra hop rules out.
- **The host's machine serving the session with no relay.** Rejected in 0005: machines still need a meeting point and a fallback.

The design did not weigh a mesh between all participants. The star shape follows from the host running `host.js`.

## Consequences

- Fast games become possible; the proof microapp tests this with a real game across two networks.
- How smooth a game feels depends on the players' connections and the game's own code. The guide includes a smoothing pattern.
- The host's machine and connection set the player limit.
- **If experiment 5 fails:** v1 ships on the relay alone, direct connections move to the later list, and the product owner is told, because the fast game depends on them.

## Revisit when

Experiment 5 passes (move to Accepted) or fails (apply the fallback above).

*Note, 2026-12-02:* the product owner decided to build direct connections before experiment 5 has run across two networks (record 0026). This record stays Proposed until a session has run across two networks. The address-discovery service has a public default, which the person can change or empty.
