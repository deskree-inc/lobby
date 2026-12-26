# 0026. How a shared session is carried

- **Status:** Accepted, amended by 0035 (where the shared-session warning shows, and the permission's words), by [0048](0048-hosts-see-the-address-notice-too.md) (a host sees the address notice too), by [0052](0052-a-page-copies-its-sessions-invitation-without-seeing-it.md) (a page copies its session's invitation without seeing it), and by [0062](0062-a-microapp-can-open-lobbys-join-box.md) (a page can open Lobby's join box, and never sees what is pasted in it), and by [0064](0064-a-joiner-is-not-shown-the-address-notice.md) (a joiner is not shown the address notice), and by [0097](0097-a-microapp-connects-directly-to-others-under-a-switch.md) (a page has a peer connection of its own only under a switch)
- **Date:** 2026-12-02
- **Decided by:** the product owner, 2026-12-02, at the review of the stage 4 plan. Each line below says whether they accepted the planner's suggestion or decided against it
- **Amends:** 0005 (how a session is sealed, joined and hosted) and 0006 (direct connections are built before experiment 5)
- **Design section:** 6.8, 6.9, 6.11; decisions 3 to 11, 14, 15 and 17 of the stage 4 plan (`docs/superpowers/plans/2026-12-02-stage-4-shared-sessions.md`)

## Context

Records 0005 and 0006 said what a shared session is: a host whose machine runs the microapp's `host.js`, a relay that only connects people, an invitation that carries the key, and direct connections with the relay as the fallback. They left open how each of those is built. The stage 4 plan asked the product owner seventeen questions, and this record holds the answers about the session itself. Record 0027 holds the answers about the relay.

## Decision

- **Sealing uses the engine's own encryption** (AES-256-GCM and HKDF from `crypto.subtle`), with no package. Each sender seals each receiver's messages of each kind under a key of its own, with a counter the receiver checks. *The planner's suggestion, accepted.* The way the pieces are put together is this project's own and is read line by line in the stage's security review.
- **An invitation is one line of text, `lobby:join#…`, and also a link.** Lobby registers itself with macOS as the program for `lobby:` links when it is a packaged app. A link only fills in the join step: nothing connects, imports or opens until the person presses Join. *Decided against the planner's suggestion,* which was pasted text only, because registering changes a setting on the person's machine and lets any web page open Lobby.
- **`host.js` has the same permissions as the microapp's page.** It runs in a page of the microapp's own that nobody sees, with the same sandbox and an opaque origin, and is the same caller as that page: an agent task, a direct command and the microapp's outside addresses are its to use if the person switched them on. It gets no camera, no microphone and no tool of its own, as no page but a full page does. *Decided against the planner's suggestion,* which gave it only the session's calls and the microapp's own state, because `host.js` reads everything other people send.
- **Shared sessions are a permission,** `shared-sessions`, strong, so it starts off for an imported microapp. *The planner's suggestion, accepted.*
- **A microapp in a session keeps its acting tasks and its direct commands.** Lobby does not refuse them while a session is open. The import review warns in its strongest words when a microapp asks for shared sessions together with acting tasks or commands. *Decided against the planner's suggestion,* which refused acting work during a session because Lobby cannot tell whose words reach it.
- **A microapp that was never published travels through the session,** sealed, and is staged like a dropped folder: nothing runs until the guest approves the normal review. *The planner's suggestion, accepted.*
- **The address-discovery service has a public default,** `stun:stun.l.google.com:19302`. The person can change it or empty it, and it is contacted only while a direct connection is being made. *Decided against the planner's suggestion,* which was no default, because the company that runs that service sees the address of each person who connects directly.
- **Removing someone is not a ban.** A removed guest still holds the invitation. Lobby says so where the host removes someone. *The planner's suggestion, accepted.*
- **A microapp's page keeps its own peer connections.** Lobby does not take `RTCPeerConnection` or `WebTransport` away from a page. *Decided against the planner's suggestion,* which removed them because Lobby's network guard never sees such a connection.
- **Names are unique in a session,** compared without regard to case. *Decided against the planner's suggestion,* which let two guests share a name.
- **Direct connections are built now,** before experiment 5 has run across two networks. *Decided against the planner's suggestion,* which waited for it. Record 0006 stays Proposed until a session has run across two networks (Task 105 of the plan).
- **Opening a session asks the first time only.** After the person's yes, that microapp opens sessions without asking until its switch goes off, it is updated, or it is removed. *Decided against the planner's suggestion,* which asked every time.

## Alternatives considered

Each line above marked "decided against" names the alternative: it is what the planner suggested. They are kept here because several are stricter, and the product owner may want them back.

## Consequences

- **Other people's words can reach work that changes files.** A microapp, or its `host.js`, that the person gave both shared sessions and acting tasks or commands can be steered by what participants send it. Lobby's guards are the person's own switches, the prompts of the harness and of Lobby, and the rule that content handed over as `data` reaches only a read-only task. The threat model lists this as not defended.
- **A page with the camera or microphone can send what it captures to another machine** through a peer connection Lobby does not see. The camera's and the microphone's words say so.
- **A company outside the project sees addresses** of people who connect directly, unless they change the setting or stay on the relay.
- **After the first yes, a microapp can make Lobby contact the relay by itself.** Lobby itself still never does.
- **Any web page can open Lobby at the join step.** It can do nothing more.
- **Stage 4 gains two tasks:** invitation links (108) and the relay's own TLS (109, record 0027).

*Note, 2026-12-02, after the probe of the plan's Task 94 (`docs/experiments/10-peer-connections.md`):* the probe showed that the same gap reaches inward as well as outward. `WebTransport` from a microapp's page to a name it was granted can reach an address on the person's own machine or network, because Lobby's check that refuses local addresses is never asked for it. The product owner was asked about this separately and decided to leave it open, as part of the decision above on a page's own peer connections. It is narrow: something on that address has to speak HTTP/3 with a certificate the page trusts, and Lobby's own local endpoint does not.

## Revisit when

A session across two networks has run (then 0006 becomes Accepted, or direct connections move to the later list); a microapp is seen acting on a participant's words; or the project runs an address-discovery service of its own, which should then replace the public default.

## Amended by 0052 (2026-12-10)

A page can now offer its session's invitation, through `shared.copyInvitation()`, and still never sees it. The main process puts the invitation on the clipboard, only right after the person's click or key press in that frame, and only for the host's own widget or page. The call resolves with `{ ok }` and a reason, never with the invitation. A page that sets `"sessionControls": "page"` shows its session's controls itself, and Lobby's bar then shows no session button for it. See [0052](0052-a-page-copies-its-sessions-invitation-without-seeing-it.md).

## Amended by 0097 (2026-12-26)

The line "A microapp's page keeps its own peer connections" no longer holds for `RTCPeerConnection`: a page has one only under a switch of its own, `peer-connections`. What it says of `WebTransport`, and the note after Task 94's probe, stands. See [0097](0097-a-microapp-connects-directly-to-others-under-a-switch.md).
