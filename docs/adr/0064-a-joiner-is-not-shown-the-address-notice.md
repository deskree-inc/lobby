# 0064. A joiner is not shown the address notice

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** the product owner, 2026-12-15, in chat: remove the address notice from joining entirely, after being told that joiners would then never be told that the others in the session and the address-discovery service can see their network address, and offered showing it once instead. Keeping the host's notice and the permission's words is the writer's call.
- **Amends:** [0026](0026-how-a-shared-session-is-carried.md) and [0048](0048-hosts-see-the-address-notice-too.md) (a joiner is told about direct connections before joining)

## Context

With "Stay on the relay" off, which is the default, Lobby showed the address notice every time a person joined a session: in Lobby's join box (0062) and on Settings' join page. `join` refused unless the page said the person had seen it. A Rocket guest saw a yellow warning on every join.

## Decision

- **Joining shows no address notice.** Neither the join box nor Settings' join page shows it, and `join` no longer takes or checks a "saw the notice" flag.
- **What stays:** the `shared-sessions` permission's words, which the person approves when adding the microapp, still say that the others and, unless they stay on the relay, the discovery service see their network address. A host still sees the notice once before the first session they open with relay-only off (0048). "Stay on the relay" still keeps a person off direct connections.

## Alternatives considered

- **Show it once to joiners, as to hosts.** Offered and not chosen.

## Consequences

- A joiner who never reads the permission's words connects directly without being told at join time that their network address is shown. Threat model row 35 says so.
- Lobby's join box and join page are one callout shorter.

## Revisit when

People are surprised that others saw their address, or the project runs its own address-discovery service (0017).
