# 0017. The relay is written in Rust, and the project runs a main relay

- **Status:** Accepted, amended by 0027 and 0031
- **Date:** 2026-11-26
- **Decided by:** the product owner (a relay language that holds many connections, and they chose Rust; the project runs the main relay; people can deploy their own in their own cloud; the main relay is open to anyone running Lobby, with limits). Writer's call on the rules marked below.
- **Amends:** 0005 (the relay's language, and who runs it) and 0010 (TypeScript throughout)
- **Design section:** 2, 4, 6.8, 10, 11

## Context

Record 0005 made the relay a small TypeScript server that each person or team hosts themselves, with no relay run by the project in v1. It noted that Go or Rust would hold more connections per machine, and that this would only matter if the project one day ran a relay for everyone. The product owner now expects the project to run the main relay, so that most people never deploy anything, while keeping the choice to deploy one's own.

## Decision

- **The relay is written in Rust.** It is the one part of Lobby that is not TypeScript.
- **The project runs a main relay.** Lobby uses it by default.
- **Anyone can deploy their own**, on a virtual machine or any host that keeps one container running, in their own cloud, and point Lobby at it in settings. The relay still uses no service tied to one cloud provider.
- **The main relay is open to anyone running Lobby, with no sign-in.** It caps sessions, players and traffic per network address. There are still no accounts in v1.
- Writer's calls, to be confirmed when stage 4 is planned:
  - **Lobby contacts a relay only when the person opens or joins a session**, never at start and never in the background. This keeps the no-telemetry rule of 0010 true now that a default relay exists.
  - **A self-hosted relay keeps the access key of 0005**, so whoever runs one can limit who opens sessions on it. The main relay has no key.
  - **The written specification of the messages is the contract.** Lobby and the relay no longer share a language, so both are tested against the same recorded messages.
  - **The relay ships as one static program and one small container image**, so deploying it is the same on every cloud.

Everything else in 0005 stands: the host's machine runs `host.js`, the relay only connects people and stores nothing, sessions are encrypted with a key that travels only in the invitation, and the relay cannot read them.

## Alternatives considered

- **Go.** One small static program, simple to write and review, and it holds tens of thousands of connections on a small machine. Recommended by the writer, because the relay only forwards small messages and the extra headroom rarely matters. The product owner chose Rust.
- **Keep TypeScript.** One language and one toolchain for the whole project, and message definitions shared as code. Fewer connections per machine, which matters once the project runs the relay for everyone.
- **Require sign-in on the main relay.** Stronger against abuse, but it adds accounts to v1, which the design left out.

## Consequences

- **Two toolchains.** Contributors to the relay need Rust, and the message definitions can no longer be shared as code.
- **The project operates an internet-facing service:** its cost, its uptime and its abuse. Who operates it, where, and under what terms is not decided.
- **The project sees metadata for everyone on the main relay:** network addresses, times and sizes. It never sees session contents. People who do not want that deploy their own.
- **An open relay can be abused up to its caps.** The relay cannot tell Lobby from another program speaking the same messages. The caps are the only guard, and their numbers are not set.
- **The capacity target changes.** Record 0005's target of 1,000 connections on a small virtual machine was for a self-hosted relay. The main relay's target is set, and load-tested, when stage 4 is planned.
- **The address-discovery service** that direct connections need (0006) can now be run by the project beside the main relay, instead of relying on a public one.
- Stage 4 grows: a Rust relay, per-address caps, a deployment guide for people's own clouds, and running the main relay.

## Revisit when

Stage 4 is planned (set the caps and the capacity target), the main relay is abused beyond what caps can stop (then reconsider sign-in), or its running cost becomes a problem.

*Note, 2026-12-02:* record 0027 sets the caps and the capacity target, names the relay's crates, puts TLS inside the relay, and says that nobody runs a main relay yet, so Lobby ships with no default.

*Note, 2026-12-07:* record 0031 adds one more time Lobby contacts a relay: when the person clicks Check again on the Shared sessions page of settings. The check sends one ping and closes, never at start and never in the background (threat-model row 73). The rule above still holds for everything else.
