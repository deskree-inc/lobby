# 0005. Shared sessions go through a self-hosted TypeScript relay

- **Status:** Accepted, amended by 0017 and 0026
- **Date:** 2026-11-25
- **Decided by:** the product owner (a relay in v1, self-hosted on a VM or container host of the person's choice, so that a multiplayer microapp works from the start); writer's call on every relay detail below
- **Design section:** 5.2, 6.8, 6.9

## Context

The product owner wants a microapp, such as a small game, to open a session that other people join without its author running a server. This decision moved several times: Obysphere first (see 0011), then no sharing at all, then a self-hosted relay in v1.

## Decision

- **The host** is whoever starts the session. Their Lobby runs the microapp's `host.js`, which holds the session's state. The session ends when the host leaves.
- **The relay** is a small server in this repository that only connects people: it forwards messages and stores nothing. Every Lobby connects outward to it, so nobody changes their router.
- **An invitation** carries the relay's address, the session, the microapp and its version, where to import it from if published, and the key protecting the session. The key travels only in the invitation and never reaches the relay.
- The relay is **TypeScript over WebSockets in a container**, a **single process with sessions in memory**. The messages between Lobby and the relay are written down as a specification, so it can be rewritten in another language without changing Lobby or any microapp.
- **Self-hosted:** a person or team runs their own on a virtual machine or any host that keeps one long-lived container. The project runs no relay for everyone in v1.
- **An access key** set by whoever runs the relay limits who can open sessions. A participant needs only the invitation.
- **The relay cannot read a session.** Messages are encrypted between participants with the invitation's key, using an established library.
- Lobby reconnects and rejoins on its own when a connection drops. With no relay configured, sessions are unavailable and everything else works.
- Capacity target: 1,000 simultaneous connections on a small virtual machine, checked by a load test when the relay is built. A target, not a measurement.
- A participant needs the microapp installed at the host's version. If it is unpublished, the host's Lobby sends the folder through the encrypted session, and nothing runs until the person approves the import the normal way (0007).
- No accounts: a participant is a chosen display name, and anyone holding the invitation can join. The host sees who is in and can remove someone.
- Data stays on each person's machine; a joiner receives the host's copy once; there is no central storage and no reconciliation of divergent edits in v1.

## Alternatives considered

- **A relay on one provider's edge platform (for example Cloudflare Durable Objects).** Cheap when idle, but ties every self-hoster to that provider.
- **The host's machine serves the session with no relay.** Across the internet machines still need a meeting point and a fallback, so a relay is needed anyway (see 0006).
- **Each microapp brings its own server.** Every author runs and pays for a server and re-does joining and encryption. A hosted publish-and-subscribe service fits games poorly (message size cap). It stays available as an escape hatch through declared network domains.
- **Go or Rust for the relay.** Holds more connections per machine with less memory, which only matters if the project one day runs a relay for everyone. TypeScript shares a language, toolchain and message definitions with Lobby, and the relay's work is waiting on the network.

## Consequences

- Every microapp gets sharing without its own server, so an agent can generate a multiplayer microapp as just a folder.
- Someone has to deploy and operate the relay, an internet-facing service. The access key limits who can use it.
- Hosts that run short-lived functions do not fit: Vercel Functions close a WebSocket at their maximum duration, and Cloud Run after at most 60 minutes. A plain VM or long-lived container is the recommended home.
- Through the relay every message takes one extra hop: fine for a shared panel or a turn-based game, too slow for a fast action game (see 0006).
- Without accounts, anyone who obtains an invitation can join that session.

## Revisit when

The project wants to run a relay for everyone (then reconsider the language and accounts), the load test misses the target, or accounts become necessary.

## Amended by 0017

Two parts of the decision above are no longer current. Since 2026-11-26 the relay is written in Rust, not TypeScript, and the project runs a main relay that Lobby uses by default. People can still deploy their own, and a self-hosted relay keeps its access key. The rest stands: the host's machine runs `host.js`, the relay only connects people and stores nothing, and it cannot read a session.

*Note, 2026-12-02:* record 0026 says how a session is sealed, joined and hosted, as the product owner decided at the review of the stage 4 plan. Among its decisions: `host.js` has the same permissions as the microapp's page, and a microapp in a session keeps its acting tasks and commands.
