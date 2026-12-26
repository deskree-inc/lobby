Result: PASS

# Does the Connection-Allowlist header stop a microapp's own peer connection?

**Question:** Chromium 152 added the `Connection-Allowlist` response header, which blocks WebRTC unless it says `webrtc=allow`. Does it hold on Lobby's `lobby-app://` addresses, in its sandboxed pages, and is there a way round it?

**Answer:** it holds. With it, no packet of a peer connection left any kind of page a microapp has, or a frame made inside one. With `webrtc=allow` in the same header, everything worked as before.

ADR [0097](../adr/0097-a-microapp-connects-directly-to-others-under-a-switch.md) rests on it. [Experiment 10](10-peer-connections.md) is what it was compared with.

## When and on what

Run on 2026-12-26 by the writer, on Electron 45.5.0, on Linux (x64, under Xvfb, Chromium's sandbox on), from the built app. Not run on macOS or Windows.

## How it was run

The same build in three forms: no header, `webrtc=block`, and `webrtc=allow`. In each, experiment 10's probe ran from its four pages. Then a second probe, from a widget and from a camera page, gave the page UDP sockets of the test's own on this machine's network address and counted what arrived. No test reached another machine.

One thing about that Linux machine: a page whose permission checks Lobby refuses never finished gathering its addresses, so experiment 10's probe, which waited for that, timed out with no header too. It was changed to go on after two seconds, and then the unchanged Lobby gave experiment 10's results.

## What was seen

| What the page tried | No header | `webrtc=block` | `webrtc=allow` |
| --- | --- | --- | --- |
| A data channel to a second page: widget, full page, camera page, unseen page | works from all four | none opens | works from all four |
| A video track to a second page, from the same four | works from all four | no media arrives | works from all four |
| A question to an address-discovery (STUN) server of its choosing | packets arrive | nothing arrives | packets arrive |
| A relay (TURN) server of its choosing | packets arrive | nothing arrives | packets arrive |
| A far end the page made up, with its own text as the connection's name | packets arrive, with the text in clear | nothing arrives | packets arrive, with the text in clear |
| The first of these from an iframe with `srcdoc` | packets arrive | nothing arrives, and the page's process ends | packets arrive |
| The same from an empty iframe of a camera page | packets arrive | nothing arrives, and the page's process ends | packets arrive |
| An iframe from a `blob:` or `data:` address, or a new window | does not run | does not run | does not run |

- **The page is not told.** It can still make the object, an offer and a description. `connectionState` stays `new`.
- **The ended process.** When a frame inside a page made a peer connection under `webrtc=block`, the page's process ended each time, with the reason `killed` and exit code 3, which is Chromium's code for a process it ends over a message it did not expect. The board and another microapp's widget, each in a process of its own, went on.
- **`WebTransport` is unchanged.** An address that was not granted is refused by the page's policy. To a granted name that led to 127.0.0.1, datagrams still arrived, in all three forms.
- **A list that names only the granted domains does more than block peer connections.** A page that navigated to another microapp's address got the engine's error page in place of being kept where it was. With `"*://*:*/*"` on the list, everything but peer connections was as with no header.

## With Standup room

Two Lobbys and the real relay on that one machine, with Chromium's made-up microphone and Standup room 1.2.0 (its address-discovery server taken out, its companions and speech left undeclared):

| Lobby | Standup room | The call |
| --- | --- | --- |
| Unchanged | 1.2.0 | connects, sound arrives on both sides |
| With ADR 0097 | 1.2.0 | never connects: "Connecting to 1 of 1…" |
| With ADR 0097 | declares `peer-connections`, switch on | connects, sound arrives on both sides |
| With ADR 0097 | declares it and asks for it in the call | both allow it in Lobby's dialog, both pages load again, the call connects |

## What was not tried

- macOS and Windows.
- Another machine across a network.
- A shared screen in the call: the picker needs macOS.
