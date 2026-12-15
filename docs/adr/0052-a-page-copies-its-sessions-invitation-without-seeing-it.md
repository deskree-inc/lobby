# 0052. A microapp's page can copy its session's invitation, without ever seeing it, and show its session's controls itself

- **Status:** Accepted, amended by [0062](0062-a-microapp-can-open-lobbys-join-box.md) (a page can open Lobby's join box, and never sees what is pasted in it)
- **Date:** 2026-12-10
- **Decided by:** the product owner, 2026-12-10, in chat: a game's Copy invitation and quit belong beside its own mute button, not only in Lobby's bar. How it is kept safe (the click, the host only, the clipboard written in the main process) is the writer's call.
- **Amends:** [0026](0026-how-a-shared-session-is-carried.md) (no call gives a page or `host.js` the invitation)

## Context

Until now the only way to copy a session's invitation was Lobby's own: the session button in the bar above the page, or Settings. The guide said so in as many words: no call gives a page or `host.js` the invitation. That keeps the invitation, the one key to a session, out of every microapp's reach.

A game puts its controls in its own corner: mute, quit, and the invitation that brings a friend in. Sending the person up to Lobby's bar for one of them breaks that. `leave()` already lets a page end its session; copying the invitation is the one control a page cannot offer.

What has to hold is the reason for the old rule: a microapp must never read the invitation, keep it, or send it anywhere.

## Decision

- **`window.lobby.shared.copyInvitation()`.** It puts the invitation of the microapp's session on the clipboard and resolves `{ ok: true }`, or `{ ok: false, reason }` with Lobby's own words. It never resolves with the invitation or any part of it.
- **The main process writes the clipboard.** The invitation goes from the session service to the clipboard, as the bar's Copy invitation does; nothing that crosses to the page holds it.
- **Only on the person's click.** The preload sends the call only right after the person clicked or pressed a key in that frame (`navigator.userActivation.isActive`, read where the page cannot reach it), as `openPage` and `showFolder` do. Otherwise it resolves with a reason and nothing is asked of the main process. A page cannot fill the clipboard on its own.
- **Only the host's own frames.** The main process checks the sending frame as for every `lobby:shared-*` call: the microapp's widget or page, never its host page or a background page. A guest's Lobby holds no invitation and is told so.
- **`"sessionControls": "page"` in `lobby.json`.** It says the page shows its session's controls itself. While that microapp's page is in front and in a session, Lobby's bar shows no session button and opens no session row; the tab keeps its session mark, so the person still sees the session is on. It needs `"sharedSessions": true`. A manifest field, not a call: it is read once at install, shows in the review like every other field, and a page cannot turn Lobby's controls off halfway through a session.

## Alternatives considered

- **Give the page the invitation as text.** Simplest for the page, and the end of the rule that the invitation never reaches a microapp: a page could send it to `host.js`, keep it in its state or put it in a tool's answer. Refused.
- **A call that hides the bar's button.** A page could hide it mid-session, after the person had seen it. Refused for the manifest field.
- **No click needed.** The clipboard is the person's. A page that could overwrite it at any moment could replace what they just copied. Refused.

## Consequences

- A page can offer Copy invitation beside its own controls, and with `sessionControls` it is the only place its session's controls are. A page that sets the field and shows no leave button leaves the person only Settings, or closing the page, to end the session; the guide says what the field asks of the page.
- The clipboard holds the invitation after the click, as it does after the bar's Copy invitation; where it goes from there is the person's choice.
- The threat model's row 64 names the new channel; `apps/lobby/src/main/host/library.test.ts` pins it.
