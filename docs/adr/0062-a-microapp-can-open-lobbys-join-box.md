# 0062. A microapp can open Lobby's join box, and never sees what is pasted in it

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** the product owner, 2026-12-15, in chat: joining a game should not be complicated; a Rocket guest presses J, as the host presses H, and pastes the invitation to join. An https link that hands the invitation to Lobby was tried the same day and dropped. How it is kept safe, and the parts marked below, are the writer's call.
- **Amends:** [0026](0026-how-a-shared-session-is-carried.md) and [0052](0052-a-page-copies-its-sessions-invitation-without-seeing-it.md) (a page never joins a session by itself)

## Context

A guest joined only in Lobby's settings, on the Shared sessions page's Join a session step. Since [0055](0055-the-relay-has-a-settings-page-of-its-own.md) that page is not in the sidebar: a guest reached it only through a `lobby:` link. A Rocket host copies the invitation from the game and sends it in a chat, where it shows as a code, and the guest had nowhere obvious to put it.

An invitation holds the session's key, so a page must never see one (0026, 0052).

## Decision

- **`window.lobby.shared.join()` shows Lobby's join box.** It is one of Lobby's own dialogs, in the window the first-open question and the permission asks use: `Join a session of <name>`, a field for the invitation, a field for the person's name (the one in Lobby's settings is filled in), the address notice when "Stay on the relay" is off, and Cancel and Join. *The product owner asked for the key and the paste; the box is the writer's call.*
- **The page never sees what is pasted.** The box is Lobby's window, its text goes to the main process, and the page learns only `{ ok: true }` or `{ ok: false, reason }` in fixed words. The page hears it joined through `current()` and `onChange`, as before.
- *Writer's call:* **only right after the person's click or key press in that frame**, read in the preload as `copyInvitation()` is, so a page cannot put the box up on its own. Not from a page loaded unseen for a tool call, nor from a host page.
- *Writer's call:* **only an invitation to the microapp that asked.** Another microapp's invitation is refused in the box. One box per microapp at a time, and none while it is in a session.
- *Writer's call:* **a refusal is said in the box,** with what the person typed kept, until they join or cancel. Every reason is Lobby's fixed words or the service's, none holding the invitation.
- *Writer's call:* **a host's copy that differs from the person's goes to Lobby's join page.** The box closes, and the invitation is handed over as a `lobby:` link's is (Task 108), so the normal review comes first. The box does not draw a review.
- *Writer's call:* **Join counts as having seen the address notice** when the box showed it, as Allow in the first-open dialog does for hosts (0048).
- *Writer's call:* **the box changes no setting.** The name typed is used for that join only, as on the join page; only the settings view changes the saved one.

## Alternatives considered

- **An https link to a page that hands the invitation to Lobby.** Built and dropped on 2026-12-15: it needs a host for the page, and a link opened while Lobby runs did not reach it on the test Mac.
- **Let the page read the pasted text and pass it to Lobby.** The page would hold the key.
- **Put the join step back in the sidebar.** Still a trip into settings, away from the game.

## Consequences

- A microapp can make Lobby show a dialog, only on the person's own click or key, and only one at a time. New row 84 of the threat model.
- The box does not show the relay an invitation names, as the join page does; the person trusts the invitation they paste. While Lobby joins, the box is closed and nothing says it is working (up to 30 s while the host answers).
- `join()` is new in `lobby.d.ts` and the guide. A microapp written for an earlier Lobby does not have it: check `typeof window.lobby.shared.join === "function"`.
- Rocket gains J to join.
- **Design section:** none.

## Revisit when

- A guest should join without pasting, for example from a list of sessions shared with them.
