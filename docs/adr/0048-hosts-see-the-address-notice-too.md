# 0048. A host sees the address notice too, and the permission's words name everyone who sees the address

- **Status:** Accepted, amended by [0064](0064-a-joiner-is-not-shown-the-address-notice.md) (the joiner's notice is gone; the host's stays)
- **Date:** 2026-12-09
- **Decided by:** the product owner (asked on 2026-12-09, from the security review of Task 97, #213)
- **Amends:** [0035](0035-shorter-permission-words.md) (the `shared-sessions` words) and [0026](0026-how-a-shared-session-is-carried.md) (who is told about direct connections before they happen)

## Context

With direct connections on, which is the default, a shared session shows a person's network address to the other end and to the public address-discovery service, as well as to the relay. Lobby told only the person joining, with a notice before `join`. A host with relay-only off showed their address to every guest they accepted, and to the discovery service, with no notice. The `shared-sessions` permission's words and the guide's chapter said only the relay sees the address.

## Decision

- **A host sees the address notice once.** Before the first shared session a person opens with relay-only off, Lobby shows the same address notice the joiner sees, in its own dialog. Once the person has seen it, it isn't shown again. With relay-only on, no notice is needed, as for joiners.
- **The words name everyone who can see the address.** The `shared-sessions` permission's words, and the guide's chapter on shared sessions, say the relay sees the person's network address and, unless they stay on the relay, so do the other people in the session and the address-discovery service.

## Alternatives considered

- **Correcting the words only, with no notice for hosts.** Not chosen: the host is the one most exposed, since every accepted guest sees their address.
- **Showing the notice on every open.** Not chosen: the person has already been told, and the setting to stay on the relay is one click away.

## Consequences

- A host's first open with relay-only off asks once more than before.
- The permission's words are longer than 0035's other entries.
- Threat model row 35 covers the host's notice beside the joiner's.

## Revisit when

The project runs its own address-discovery service (0017), which would change who sees the address and so the words.
