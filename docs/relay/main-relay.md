# The main relay

The main relay is the relay Lobby uses for shared sessions when the person has not typed in a relay of their own. Anyone can still run their own relay and use it instead ([deploying a relay](deploy.md)).

The product owner decided the answers below on 2026-12-09 (issue #183).

## Who runs it

Deskree, the company behind Lobby, runs the main relay. Whoever Deskree names deploys it, from the same image and the same guide as anyone else ([deploy.md](deploy.md)). It gets no special build and no special code path in Lobby.

## Where it runs

It runs in Azure, as **one** instance that stays running, as [deploy.md section 2](deploy.md#2-where-to-run-it) requires:

- **The shape:** one Azure Linux virtual machine (Arm, 2 vCPU, Central US) running the relay's container, built from `relay/Dockerfile`, with the relay doing its own TLS ([deploy.md section 5](deploy.md#5-the-relays-own-tls)). It runs with the default limits, no access key, and `LOBBY_RELAY_TRUST_FORWARDED` unset (below). There is no load balancer, no second copy, and no scaling to zero.
- **A managed container host:** acceptable only if it keeps exactly one replica running at all times, passes WebSocket upgrades through, and closes no connection that is busy or idle for less than the relay's 60 seconds. Every new revision ends the sessions the old one held.
- **Its address:** `wss://relay.lobby.deskree.com`, on port 443. The relay does its own TLS with a Let's Encrypt certificate that renews by itself. Lobby uses this address when the person has saved no relay of their own (`MAIN_RELAY` in `apps/lobby/src/main/sessions/settings.ts`), and still contacts it only when a session is opened or joined, or the person clicks Check again in settings.

## How it is set up

- **No access key.** The main relay is open to anyone ([ADR 0017](../adr/0017-rust-relay-and-a-main-relay-run-by-the-project.md)), and the caps per network address are what hold off a flood ([ADR 0027](../adr/0027-the-relay-its-limits-and-its-tls.md)).
- **The limits keep their defaults:** 5 sessions, 20 connections, 16 participants in a session, 64 KB a message, 1 MB a second and 60 seconds of silence per address. The load test held 7,000 connections inside its delay target on 2 worker threads ([relay-load](../experiments/relay-load.md)). Deskree changes a limit only by recording it here first.
- **`LOBBY_RELAY_TRUST_FORWARDED` stays unset,** because nothing sits in front of the relay to set the header.

## What is logged, and for how long

- **The relay's own log:** it writes only that it started, certificate reloads, and one line when a session opens and when it ends, with the time and a participant count ([what it logs](../../relay/README.md#what-it-logs)). No line carries a network address, a session id, a token or any message's bytes. Nothing is written to disk.
- **Network addresses:** held in the relay's memory only while they count toward the caps, and dropped once an address holds nothing. They are not logged.
- **Azure's own records:** Deskree keeps the machine's platform and connection logs to aggregate counts and errors, and does not turn on any record of connecting addresses.
- **Retention:** what is kept is kept for **7 days**, then deleted.
- **Contents:** session contents are sealed end to end with a key that travels only in the invitation. Neither the relay nor Deskree can read them ([deploy.md section 9](deploy.md#9-what-the-relays-operator-can-and-cannot-see)).

## The terms

By using the main relay, a person accepts that:

- it is **free**, and offered as is, with **no promise of uptime** or of how long a session lasts;
- the **caps per address** apply, and a connection over them is refused or closed;
- Deskree may **block an address that abuses it**, or change the limits, by recording the change here;
- anyone who wants other terms can **run their own relay** and type its address into Lobby's settings.
