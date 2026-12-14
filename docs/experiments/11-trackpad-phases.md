Result: RECORDED

# What a page can learn about a trackpad gesture

**Question:** a page that pans and zooms something itself gets a trackpad gesture as `wheel` events, one for each step. None says the fingers lifted, so the page cannot tell a stretch still held from one let go. Can Electron's main process see the lift and pass it on?

**Answer:** for a pinch, yes, exactly. For a two-finger pan, no: that takes macOS's own scroll phases, read in native code.

Run on 2026-12-13 by the writer, with the product owner's own fingers on a MacBook trackpad, in Electron 45.5.0 on macOS. The kit is in [experiments/11-trackpad-phases](../../experiments/11-trackpad-phases/README.md). ADR [0059](../adr/0059-a-full-page-is-told-when-a-pinch-ends.md) rests on it.

## How it was run

A window with a sandboxed page that prevents the default on every `wheel` event, as a map does. The main process listens for `input-event` on the page's `webContents` and sends each `mouseWheel` and `gesture*` event to the page, which stamps it on arrival beside its own `wheel` events. The page asked for seven gestures in turn: a slow pan held still and then lifted; a flick left to glide out; a flick stopped by a touch; two fingers rested and lifted without moving; a slow pinch held still and then lifted; two quick pinches let go while moving, one in and one out; and a pinch that turns into a pan without a lift. 2,731 rows were kept: 932 pan steps, 265 pinch steps and 8 pinches from begin to end.

## What was seen

**A pinch.**

- `input-event` reports `gesturePinchBegin`, `gesturePinchUpdate` and `gesturePinchEnd`: 8 begins and 8 ends for 8 pinches.
- The end reached the page a median of 0.19ms after the main process saw it (2.43ms at most).
- Fingers lifted while still moving: the end came 0.4 to 21ms after the last step. Fingers that stopped first and then lifted: 72 to 336ms after it. So a pause in the steps does not say the fingers lifted, and the end event does.
- Steps came 8.3ms apart (median), and reached the page 4.1ms after the main process saw them (median; 9.1ms at most), since the browser hands wheel events to a page in time with its frames. The end is not held back that way, so the last step of a pinch can reach the page just after its end.

**A two-finger pan.**

- For `mouseWheel`, `input-event` gives only `type` and `modifiers`: no distance and no phase.
- The main process sees a few wheel events the page never gets. Matched by time against the page's own steps, they are the touch, the end of a glide, and a lift that no glide follows, which comes 100ms late. The lift before a glide is not reported at all.
- So nothing the main process sees says when two fingers lift. macOS's own scroll phases would, and reading them takes native code.
- A glide only slows: a step was never more than a tenth bigger than the one before, and it paused only once its steps were down to 3px. The gaps between a glide's last steps reached 67ms.

## What it changes

- Lobby tells a full page what the fingers did: `window.lobby.onTrackpad` (ADR 0059). The pinch's end is passed on from `input-event`. The two-finger scroll's touch, lift and glide come from Lobby's native add-on, since nothing here showed them.
- A version of the Architecture map that went without the scroll's words was tried first: past an edge its pan gave against a spring while pushed and came back as the push died away. The product owner found a slow two-finger drag did nothing in it, and it was dropped for the add-on.

## What this does not show

- One trackpad, one person, one machine. A mouse wheel, a Magic Mouse and other systems were not tried.
- `before-mouse-event` was not tried.
- The add-on's scroll phases were not recorded with this kit.
