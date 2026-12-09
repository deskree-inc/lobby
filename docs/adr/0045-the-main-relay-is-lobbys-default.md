# 0045. The main relay runs, and it is Lobby's default

- **Status:** Accepted
- **Date:** 2026-12-09
- **Decided by:** the product owner, 2026-12-09, in chat: Deskree runs the main relay in Azure, at a Deskree subdomain, `relay.lobby.deskree.com`, with a certificate from Let's Encrypt and no email given to it. The terms, the logging and the retention are theirs too, recorded in [main-relay.md](../relay/main-relay.md) (issue #183). The machine's size and region are the deployer's call.
- **Amends:** [0027](0027-the-relay-its-limits-and-its-tls.md) ("Nobody runs a main relay yet, so Lobby ships with no default relay")
- **Design section:** 6.8, 11; Task 106 of the stage 4 plan

## Context

Record 0027 left the main relay unrun until the product owner named an operator, and kept Lobby without a default relay until then. Shared sessions did nothing until a person typed in a relay of their own. The product owner has now named the operator and the terms, and the relay is deployed.

## Decision

- **The main relay is `wss://relay.lobby.deskree.com`.** Deskree runs it as one Azure Linux virtual machine (Arm, 2 processors, Central US) running the relay's own container, with the relay doing its own TLS on port 443 and the certificate renewed by itself. It has the default limits, no access key, and `LOBBY_RELAY_TRUST_FORWARDED` unset. *The deployer's call on the machine and region; the rest is the product owner's.*
- **It is Lobby's default relay.** With no relay set, Lobby uses the main relay. A relay the person types into settings still replaces it. *Task 106, as 0027 said.*
- **The default changes nothing about when Lobby connects.** Lobby still opens no socket to any relay until a session is opened or joined, or the person clicks Check again in settings.

## Alternatives considered

- **Keep no default,** and have each person type the address. Not chosen: 0027 kept no default only because no main relay ran.
- **A managed container host** in place of a virtual machine. Not chosen for now: it would have to keep exactly one replica running and leave idle WebSockets open ([deploy.md](../relay/deploy.md)), and a virtual machine does both with nothing extra.

## Consequences

- **Shared sessions work out of the box,** through a relay run by Deskree. Deskree sees what any relay operator sees: network addresses, times and sizes, never a session's contents.
- **The main relay is one machine.** If it is down, sessions through it fail until it is back, and a person can type in their own relay meanwhile.
- **Its capacity was measured below the 0027 target** (7,000 connections pass). Deskree watches its load and records any change of limits in `main-relay.md` first.

## Revisit when

The main relay moves, changes operator or terms, or its load nears what the load test held.
