# 0093. A closing page runs its unload handlers, for up to a second

- **Status:** Accepted
- **Date:** 2026-12-19, written down on 2026-12-23
- **Decided by:** the person who asked for Standup room's note taker asked that closing the host's tab end the meeting. Accepted by the product owner, 2026-12-23, by asking for it to be fixed and merged after a review of the pull request. How Lobby closes a page is a writer's proposal.

## Context

Lobby ended a full page by closing its contents outright, so nothing the page had set up for its own closing ran. A page could not end what it had started: when Standup room's host closed the tab, the meeting stayed open for everyone else in it.

## Decision

- **A full page closes as a browser tab does.** `destroy` in `apps/lobby/src/main/host/surfaces.ts` closes the page's contents with `waitForBeforeUnload`, so its `beforeunload`, `pagehide` and `unload` handlers run. This holds however the page ends: the person closes its tab or its window, a switch that closes it is turned off, or Lobby's window closes.
- **The person waits for nothing.** The page's tab, view and window go at once, and it is no longer an open page: the microapp can be opened again straight away.
- **One second, then it is closed outright.** A page whose contents are not gone after `CLOSE_MS` (1,000 ms) is closed without asking again.
- **It is never asked to stay.** Every `will-prevent-unload` is overridden: a `beforeunload` handler that asks to stay is ignored, and no dialog shows.
- **Its calls are still the microapp's.** Until its contents are gone the page is still known by its recorded frame, so what it calls on `window.lobby` while closing is answered as that microapp's, under the same switches, also when Lobby's window itself has closed. Nothing new is sent to it: an agent's tool call goes to the microapp's widget, or to a page loaded for the call.

## Alternatives considered

- **Wait until the handlers finish.** A page could then keep running for as long as it liked after the person closed it.
- **A closing call of Lobby's own**, such as `window.lobby.onClose`. One more thing to learn, where the web's own events already say it.
- **Lobby ends a shared session's meeting itself when the host's page closes.** It would cover this one case, and Lobby would have to know what closing means to each microapp.

## Consequences

- For up to a second after it is closed, a page runs unseen. A camera, microphone or screen stream it holds flows until its contents are gone, so switching one of those off ends the capture within a second, not at once (threat-model rows 29, 98 and 99).
- A page that crashes runs no handler, and one still open when Lobby quits may not get its second. A microapp must not keep the only copy of anything for that moment.
- The microapp guide says so under "A widget, a page, and the sizes".
- Tests: `apps/lobby/src/main/host/surfaces.test.ts`, on stand-ins for Electron's contents. `test/e2e/surfaces.spec.ts` saves a page's last word as its tab closes, and on macOS as Lobby's window does. Standup room uses it on the branch's build to end its meeting.

## Revisit when

- A microapp needs longer than a second to end what it started.
- A page is found to do in that second what the person would not expect.
