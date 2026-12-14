# 0059. A full page is told what the fingers on the trackpad did

- **Status:** Accepted
- **Date:** 2026-12-13
- **Decided by:** the product owner, 2026-12-13 and 2026-12-14, in chat, asked for the Architecture map microapp: its pan and zoom should stretch, hold and let go as a page does in Safari, including under two fingers resting on the trackpad, with the lightest change that does it. The form it takes is a writer's call, marked below.

## Context

A microapp's page gets a trackpad gesture as wheel events, one for each small step: a pinch with Ctrl held, a two-finger pan without. Nothing a page receives says that the fingers landed or lifted, or that the steps it is getting are the glide macOS adds after a flick and no longer the fingers. A page that pans or zooms something itself therefore has to guess. Three rounds of guessing on the Architecture map each failed in a way the product owner could feel: a stretch that came back while the fingers still held it, one that waited after they had left, one that came back twice, and a slow drag past an edge that did nothing.

[Experiment 11](../experiments/11-trackpad-phases.md) measured what Electron's main process can see. For a pinch, `input-event` on a page's `webContents` reports `gesturePinchEnd`, and it reached a test page a median of 0.2ms after the main process saw it. For a two-finger pan it reports wheel events with no distance and no phase, and the lift before a glide not at all. macOS itself says all of it, in each scroll event's phase, and Lobby already has a small native add-on of its own for the window's title bar (0028).

## Decision

- **`window.lobby.onTrackpad(cb)`.** Lobby calls `cb` with one word: `"touch"` and `"lift"` as the two fingers of a scroll land and lift, `"glide"` and `"glide-end"` as the glide after a flick starts and ends, `"pinch-end"` as a pinch's fingers lift. It returns a function that stops it, as a shared session's `onMessage` does.
- **The pinch's end comes from Chromium.** The main process listens for `gesturePinchEnd` on each full page it makes.
- **The scroll's words come from the add-on.** `native/window-style` gains `watchScrollPhases`, which watches Lobby's own scroll events and passes on only the word: no distance, no place, no window.
- **Each word goes only to the page the scroll is over.** The add-on does not say where a scroll is. The main process takes a touch as the start of a new scroll with no page; that scroll's next wheel event over a full page names the page and tells it of the touch; the lift and the glide follow to that page. A scroll over the board, settings or a widget names no page, and no microapp hears of it.
- **No permission.** A page already receives every step of a gesture over it. The words add when the fingers were on the trackpad while it did.
- *Writer's call:* **one call for all five words** and not a call for each, so a page has one thing to check for and one listener.
- *Writer's call:* **full pages only, and macOS only.** A widget is a frame on the board's page, so the board's `webContents` would have to pass each word on by frame; no widget pans or zooms today. Other systems send no such phases.
- *Writer's call:* **Lobby still opens without the add-on.** Then a page gets `"pinch-end"` and none of the scroll's words. A page must not wait for a word that may never come: the Architecture map counts a pause in the steps as the lift until the first scroll word arrives.

## Alternatives considered

- **Leave it to the page.** Not chosen: the page cannot know, and every microapp that pans or zooms would carry its own guess. The map's guesses are the evidence.
- **Only the pinch's end,** which needs no native code. Built first, on 2026-12-13, and not enough: the two-finger pan was still a guess.
- **Pass every input event on.** Not chosen: more than is needed, and a stream of messages for each gesture.
- **A permission.** Not chosen: it would put a switch in front of how a page moves under the fingers, for words that say nothing the page's own wheel events do not nearly say.

## Consequences

- `LobbyLibrary` in `lobby.d.ts` gains `onTrackpad` and the type `TrackpadMoment`. A microapp built against it should check that the function is there, since an older Lobby has none.
- The add-on has a second job, and must be rebuilt (`pnpm --filter lobby build:native`) for the scroll's words to come.
- A microapp's full page learns when fingers rest on the trackpad during a scroll over it, and when they leave: threat-model row 79.
- The Architecture map microapp in Lobby's public microapps repository is the first to use it.

## Revisit when

- A widget needs it, or a word is seen to reach a page the scroll was not over.
