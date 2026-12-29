Result: FAIL for name lookups, and for `WebTransport` to a domain switched off while its page is open. PASS for every request.

# What gets out of a microapp whose network switches are off?

**Question:** with every domain switched off, or none declared, can a microapp reach the network, or make Lobby look up an outside name?

**Answer:** it can make no request and open no connection. Before [ADR 0110](../adr/0110-a-microapps-document-names-where-it-may-connect.md) it could have any name looked up, and could go on using `WebTransport` to a domain until its page was loaded again.

## When and on what

Run on 2026-12-29 by the writer, on main at `d9c538c` (Lobby 0.1.17), Electron 45.5.0 (Chromium 156), on Linux (x64, under Xvfb), from the built app. Not run on macOS or Windows, nor on a packaged Lobby.

## How it was run

In a network namespace with no way out. In it, a name server of the test's own answered every made-up name with a public documentation address (TEST-NET-3) held by the same machine, where servers for TLS, HTTP and UDP wrote down what arrived. So Lobby's own checks saw a public address, and no packet left the machine.

Two test microapps, one that declares the camera and one that does not, tried each way from a widget and from a full page, each with a name of its own. The same page in a bare Electron window, with no policy and no guard, was the control: a way that gave nothing there says nothing about Lobby.

## What was seen

| What the page tried, switches off | Control | Lobby 0.1.17 | With ADR 0110 |
| --- | --- | --- | --- |
| `fetch`, `XMLHttpRequest`, `sendBeacon`, `fetchLater`, `EventSource`, `WebSocket`, `ping` | arrives | nothing | nothing |
| Images, SVG images, styles, fonts, cursors, audio, video, posters | arrives | nothing | nothing |
| Scripts, module imports, frames, `object`, `embed`, forms, new windows | arrives | nothing | nothing |
| `prefetch`, `preload`, `modulepreload`, speculation rules, a compression dictionary, a notification's icon | arrives | nothing | nothing |
| `WebTransport`, and address discovery (STUN, TURN) by name | arrives | nothing | nothing |
| `dns-prefetch` link, also in a `srcdoc` frame | name looked up | **name looked up** | nothing |
| A link under the pointer, or pressed, with `x-dns-prefetch-control` on | not tried | **name looked up** | nothing |
| Leaving the page for a web address | not tried | nothing, and the page stays | nothing, and the page is loaded again |
| `preconnect`, workers from another address, artwork, a manifest, an icon link | nothing | nothing | nothing |

| A domain switched off while the page is open | Lobby 0.1.17 | With ADR 0110 |
| --- | --- | --- |
| The next `fetch`, image, `WebSocket`, beacon | refused | refused |
| A new `WebTransport` connection | **packets arrive** | refused |

The guard looks a name up only after it has checked the switch, so a refused request causes no lookup.

## What was not tried

- macOS and Windows, with this method. The engine is the same, but each system resolves names in its own way. `lookups.spec.ts` was run on macOS later that day, and passed.
- `host.js` and a page loaded unseen for a tool call. They are served by the same handler with the same headers.
- How much a real name server passes on: lookups are cached, and some networks filter them.
