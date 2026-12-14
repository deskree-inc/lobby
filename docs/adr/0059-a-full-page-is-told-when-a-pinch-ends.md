# 0059. A full page is told when a trackpad pinch over it ends

- **Status:** Accepted
- **Date:** 2026-12-13
- **Decided by:** the product owner, 2026-12-13, in chat, asked for the Architecture map microapp: its zoom should let go when the fingers do, as a page does in Safari, with the lightest change that does it. The form it takes is a writer's call, marked below.

## Context

A microapp's page gets a trackpad pinch as wheel events with Ctrl held, one for each small step. Nothing a page receives says that the fingers lifted. A page that zooms something therefore has to guess the lift from a pause in the steps. The guess is late when the fingers lift while moving, and wrong when they stop and stay down: the zoom let go while still held, or came back twice.

[Experiment 11](../experiments/11-trackpad-phases.md) measured what Electron's main process can see. `input-event` on a page's `webContents` reports `gesturePinchBegin`, `gesturePinchUpdate` and `gesturePinchEnd`, and the end reached a test page a median of 0.2ms after the main process saw it. The same event says nothing useful about a two-finger pan: a wheel event there carries no distance and no phase, and the lift before a glide is never reported.

## Decision

- **`window.lobby.onPinchEnd(cb)`.** Lobby's main process listens for `gesturePinchEnd` on each full page it makes, and sends that page a message that carries nothing. The page's callback gets no argument. It returns a function that stops it, as a shared session's `onMessage` does.
- **No permission.** The message says only that a pinch over the page's own view has just ended, which the page could already work out, late, from its own wheel events.
- *Writer's call:* **full pages only, and macOS only.** A widget is a frame on the board's page, so the board's `webContents` would have to pass the message on by frame; no widget zooms today. Other systems send no such gesture.
- *Writer's call:* **only the end is passed on.** The begin and each update are already visible to the page as the wheel steps themselves.
- *Writer's call:* **nothing for the two-finger pan.** Telling a page when two fingers lift needs macOS's own scroll phases, which Electron does not pass on; reading them means native code, which Lobby has only for its window's title bar (`native/window-style`). The Architecture map does without: its pan gives against a spring while it is pushed, and comes back as the push dies away.

## Alternatives considered

- **Leave it to the page.** Not chosen: the page cannot know, and every microapp that zooms would carry its own guess.
- **Pass every input event on.** Not chosen: more than is needed, and a stream of messages for each gesture.
- **Native code that reads the scroll phases,** added to `native/window-style`, for the pinch and the two-finger pan both. Not chosen for now: more compiled code to keep, and a message for every touch, lift and glide, for something the page can do without.

## Consequences

- `LobbyLibrary` in `lobby.d.ts` gains `onPinchEnd`. A microapp built against it should check that the function is there, since an older Lobby has none, and fall back to a pause in the steps.
- No protection changes and nothing new is disclosed, so the threat model gains no row.
- The Architecture map microapp in Lobby's public microapps repository is the first to use it.

## Revisit when

- A widget needs it, or a microapp needs the lift of a two-finger pan: then the scroll phases, read in `native/window-style`.
