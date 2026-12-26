# 0027. The relay: its limits, its crates and its TLS

- **Status:** Accepted, amended by [0045](0045-the-main-relay-is-lobbys-default.md) (the main relay runs and is Lobby's default) and [0099](0099-a-relay-of-ones-own-with-one-command.md) (the one-command setup puts Caddy in front for the certificate)
- **Date:** 2026-12-02
- **Decided by:** the product owner, 2026-12-02, at the review of the stage 4 plan. Each line below says whether they accepted the planner's suggestion or decided against it
- **Amends:** 0017 (sets the caps and the capacity target it left open, and says who runs the main relay for now: nobody)
- **Design section:** 6.8, 11; decisions 1, 2, 12 and 13 of the stage 4 plan (`docs/superpowers/plans/2026-12-02-stage-4-shared-sessions.md`)

## Context

Record 0017 made the relay a Rust program, said the project runs a main relay that is open to anyone within caps, and left four things for the stage 4 plan: the caps, the capacity target, who operates the main relay, and what the relay is built from.

## Decision

- **Nobody runs a main relay yet, so Lobby ships with no default relay.** Sessions work only with a relay address the person typed into settings. The product owner names who runs the main relay, where, what is logged and on what terms; the plan's Task 106 then makes it the default. *The planner's suggestion, accepted.*
- **The limits, per network address:** 5 open sessions, 20 connections, 16 participants in one session, 64 KB for one message, 1 MB a second for one connection, and a connection closed after 60 seconds of silence. An IPv6 address is counted by its first 64 bits. All are settings on the relay. The relay tells each Lobby its message size and rate, and Lobby keeps itself under them. *The planner's suggestion, accepted.*
- **The capacity target is 10,000 connections at once** on a machine with 2 processors and 2 GB of memory, shown by the load test of the plan's Task 85. If the test falls short, the largest count that passes is reported and the product owner decides.
  - *Measured on 2026-12-03 by Task 85 (`docs/experiments/relay-load.md`): Result: FAIL.* At 10,000 connections every connection was held and no message was lost, but the 99th percentile delay was 199.7 ms against the 100 ms bar; 7,000 connections is the largest count that passes (44.1 ms). The relay's peak memory at 10,000 was 1,341 MB, under 2 GB. It ran on the build machine with the relay held to 2 worker threads while other work ran, not on a dedicated 2-processor server. A flood of 18,317 TLS handshakes a second from one machine did not starve open sessions (99th percentile 36.5 ms); a flood from more machines could be heavier. The product owner chose to record the failure and keep the target at 10,000.
- **The relay's direct crates** are `tokio` 1.54.1, `tokio-tungstenite` 0.30.0, `futures-util` 0.3.34, `serde` 1.0.229, `serde_json` 1.0.154 and, for TLS, `tokio-rustls` 0.26.6, on Rust 1.92.0. What they pull in is pinned in `relay/Cargo.lock`. Any other direct crate needs the product owner. *The first five are the planner's suggestion, accepted; the sixth follows from the next line.*
- **The relay does its own TLS.** Given a certificate and a key, it serves `wss://` itself, and reads them again on `SIGHUP` so a renewal drops no session. With neither set it listens for plain WebSocket, for tests on loopback and for a person who puts something in front. *Decided against the planner's suggestion,* which was to keep TLS out of the relay and put a load balancer or proxy in front, to add no crates.
- **The relay keeps nothing and needs no random numbers.** A frame for a connection that is away is dropped, and the two Lobbys make up for it between themselves. Each client chooses its own resume token. *Planner's call.*

## Alternatives considered

- **TLS in front of the relay.** Fewer crates and no certificate handling in the relay. Not chosen: the product owner wants one program a person can run on a bare machine.
- **Stricter or looser caps.** Half or double the numbers above. Not chosen; they are settings, so they can change without a rebuild.
- **A default relay run by the product owner or their company from the first release.** Not chosen yet: who operates it and on what terms is still open.

## Consequences

- **Shared sessions do nothing out of the box** until a main relay exists or the person deploys their own. The settings say so.
- **The relay handles certificates,** so its README and the deployment guide cover getting and renewing one.
- **The capacity number in this record is still a target:** Task 85 measured it below the target (see above). The limits per network address were not changed by the measurement.

## Revisit when

The product owner names an operator for the main relay; the load test misses the target; or the caps prove too tight for people who share one address.
