# 0092. A microapp shows a screen under a switch of its own, and macOS's picker chooses it

- **Status:** Accepted
- **Date:** 2026-12-18, written down on 2026-12-23
- **Decided by:** the person who asked for Standup room's note taker asked for screen sharing in its call. Accepted by the product owner, 2026-12-23, by asking for it to be fixed and merged after a review of the pull request. The permission's shape is a writer's proposal, and so is closing a page that goes round the picker, added from that review.

## Context

Standup room holds a call between the people in a shared session, and a person in it wants to show their screen. A microapp could not: Lobby's session refuses every web permission request but `media`, the camera and the microphone (ADR 0016; threat-model rows 18 and 29), so `display-capture` was refused, and Electron hands a page no screen unless the app chooses one for it.

## Decision

- **A `screen` permission.** A microapp declares `screen` in `permissions`. Its switch is strong, off until the person turns it on, and can be asked for in place (ADR 0037). Its label is "Show your screen" and its words are "macOS asks which screen or window each time. It can send the picture to other machines."
- **Only a full page, and only the picture.** `screenDecision` in `apps/lobby/src/main/host/media.ts` allows `display-capture` to a full page's main frame whose microapp has the switch on. A widget, a frame inside the page, the host page and a page loaded unseen are refused. A request that asks for sound too is refused whole.
- **macOS's picker chooses, every time.** The session's display handler is set with `useSystemPicker`. Each `getDisplayMedia` opens macOS's own picker, and the person picks a screen or a window, or cancels. Lobby never lists screens or windows and never picks one: where the picker is missing, its handler answers with nothing and the request fails.
- **A page that goes round the picker is closed.** Chromium still has an older way to ask, `getUserMedia` with `chromeMediaSource: "desktop"`, which records the whole screen and opens no picker. Electron asks Lobby about both with the same `display-capture` request, so the request cannot be told apart. What follows can: for `getDisplayMedia`, Electron comes to choose the screen before the answer's callback returns. When it does not, Lobby closes the page outright, at once. On Electron 45.5.0 the page was gone within 3 ms, and the first picture would have reached it after about 26 ms. If a later Electron chose any later, every screen request would close its page: it fails shut, and `media.spec.ts` would say so.
- **A switch of its own.** The camera's and the microphone's switches give no screen, and `screen` gives neither of them.
- **Switching it off closes the page.** Electron cannot stop a stream it has granted, so the microapp's open full page is closed, as for the camera and the microphone.
- **The page has its own origin.** The full page of a microapp that declares `screen` is served with its site as its origin, as one that declares the camera or the microphone is, because the browser engine needs it before it asks.

## Alternatives considered

- **Taking the older call out of the page**, by replacing `getUserMedia` before the page's scripts run. A page could take a fresh copy of it from an empty frame of its own.
- **Under the camera's switch.** One switch fewer, but a person who allowed the camera has not agreed to show their screen.
- **A picker of Lobby's own.** It would work on Windows, Linux and older macOS, but Lobby would have to read every window's title and picture to draw it, and macOS would ask the person to let Lobby record the screen. macOS's picker shows the person the choice in a place they already know, and gives Lobby only what they picked.
- **The Mac's sound with the picture.** Nobody asked for it, and it is a second thing to explain under one switch.
- **No switch, the picker alone.** The picker already asks each time, but a microapp the person never allowed could then open it whenever it liked.

## Consequences

- A microapp shows a screen only on macOS 15 or later. On an older macOS, on Windows and on Linux `getDisplayMedia` fails, and the microapp has to say so.
- While the switch is on and the person has picked something, the page can send that picture to other machines over a peer connection of its own, which Lobby never sees (ADR 0026; threat-model rows 63 and 98). The switch's words say so.
- The microapp guide has a section "Showing a screen", and the threat model has row 98.
- Tests: `apps/lobby/src/main/host/media.test.ts` (the rule, and the handlers on a stand-in session). `test/e2e/media.spec.ts` runs the older call in the real app and finds the page closed with no picture. No end-to-end test shows a screen, because a test cannot drive macOS's picker. Standup room uses it on the branch's build; it has not been run in a packaged, signed Lobby, so whether macOS asks anything more of Lobby there is not known.

## Revisit when

- A microapp needs to show a screen on Windows, Linux or a macOS before 15: that needs a picker of Lobby's own.
- A microapp needs the sound of what is shown.
- Electron's use of macOS's picker changes: it is marked experimental today.
