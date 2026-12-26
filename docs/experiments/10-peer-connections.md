Result: RECORDED
widget / peer connection: works, an offer is created and set as the local description; webRequest: not seen; guard: not seen
widget / data channel: works, the channel opens to a second page on this machine and one message arrives; webRequest: not seen; guard: not seen
widget / media track: works, a canvas track reaches the far end, whose track event fires and which receives media bytes; webRequest: not seen; guard: not seen
widget / WebTransport: to https://127.0.0.1:<port>/ refused by the page's policy (connect-src), and to the granted name mapped to 127.0.0.1 the policy allows it, datagrams reach the loopback socket and the handshake fails with WebTransportError (source session), as no HTTP/3 server answers; webRequest: not seen; guard: not seen
full page / peer connection: works, an offer is created and set as the local description; webRequest: not seen; guard: not seen
full page / data channel: works, the channel opens to a second page on this machine and one message arrives; webRequest: not seen; guard: not seen
full page / media track: works, a canvas track reaches the far end, whose track event fires and which receives media bytes; webRequest: not seen; guard: not seen
full page / WebTransport: to https://127.0.0.1:<port>/ refused by the page's policy (connect-src), and to the granted name mapped to 127.0.0.1 the policy allows it, datagrams reach the loopback socket and the handshake fails with WebTransportError (source session), as no HTTP/3 server answers; webRequest: not seen; guard: not seen
camera page / peer connection: works, an offer is created and set as the local description; webRequest: not seen; guard: not seen
camera page / data channel: works, the channel opens to a second page on this machine and one message arrives; webRequest: not seen; guard: not seen
camera page / media track: works, the fake camera's track reaches the far end, whose track event fires and which receives media bytes; webRequest: not seen; guard: not seen
camera page / WebTransport: to https://127.0.0.1:<port>/ refused by the page's policy (connect-src), and to the granted name mapped to 127.0.0.1 the policy allows it, datagrams reach the loopback socket and the handshake fails with WebTransportError (source session), as no HTTP/3 server answers; webRequest: not seen; guard: not seen
unseen page / peer connection: works, an offer is created and set as the local description; webRequest: not seen; guard: not seen
unseen page / data channel: works, the channel opens to a second page on this machine and one message arrives; webRequest: not seen; guard: not seen
unseen page / media track: works, a canvas track reaches the far end, whose track event fires and which receives media bytes; webRequest: not seen; guard: not seen
unseen page / WebTransport: to https://127.0.0.1:<port>/ refused by the page's policy (connect-src), and to the granted name mapped to 127.0.0.1 the policy allows it, datagrams reach the loopback socket and the handshake fails with WebTransportError (source session), as no HTTP/3 server answers; webRequest: not seen; guard: not seen

# Experiment 10: what a microapp's own peer connection can reach

*Note, 2026-12-26: with [ADR 0097](../adr/0097-a-microapp-connects-directly-to-others-under-a-switch.md), proposed, the peer connection, data channel and media track below are closed unless the person allows them ([experiment 13](13-connection-allowlist.md)), and `peer-probe.spec.ts` keeps only the `WebTransport` route. This page is what was seen before it.*

## The question

Decision 11 of the stage 4 plan leaves a microapp's page its own `RTCPeerConnection` and `WebTransport` (ADR 0026). Task 94 asks exactly what that leaves open: from each kind of page a microapp has, which of these routes work, and whether Lobby's main process sees them in `webRequest` or in its network guard (`apps/lobby/src/main/host/network-guard.ts`, the one `onBeforeRequest` listener on the default session). It also carries out the `WebTransport` probe that Task 69 of stage 3 asked for.

## When and on what

Run on 2026-12-02, on Electron 45.5.0, on one Mac.

## How it was run

`pnpm --filter lobby e2e peer-probe` runs `apps/lobby/test/e2e/peer-probe.spec.ts` against the `peer-probe` fixture (`apps/lobby/test/fixtures/microapps/peer-probe/`). It writes one JSON record per page to `apps/lobby/out/peer-probe/` and prints it. Three runs in a row gave the same records.

- **The four pages.** The widget is peer-probe on the board (opaque origin). The full page is opened with `open_microapp`, as committed (opaque). The camera page is the same full page after the test's temp copy of the manifest declares `camera` and `microphone`, both switched on, with Chromium's fake media device; its origin was `lobby-app://m-peer-probe`. The page loaded unseen is peer-probe's `page.html`, loaded for a call to its tool `hold` made by `tool-user`'s widget while nothing of peer-probe is open; its origin was opaque. One `hold` call is made per route, and the page is released after it.
- **The far end** of the data channel and the media track is `tool-user`'s widget on the board, a second page in the same app. The test carries the offer, the answer and the candidates between the two pages and never records them.
- **Loopback only.** Every peer connection has `iceServers: []`, so only this machine's own candidates are gathered and no address-discovery service is asked. Both ends run in one app. `granted.example.com` is declared and granted, and mapped to `127.0.0.1` only, through `LOBBY_TEST_HOST_RULES` and `LOBBY_TEST_CERT`, which only an app that is not packaged reads.
- **The WebTransport server** is a `node:dgram` UDP socket the test binds on `127.0.0.1`, on a port the system picks. It counts the datagrams that arrive; it does not speak HTTP/3, and no package was added for one.
- **What was watched.** `onBeforeSendHeaders`, `onCompleted` and `onErrorOccurred` on the default session, for every request that is not a load of the `lobby-app` scheme; a guard cancel shows there as `net::ERR_BLOCKED_BY_CLIENT`. The page's own `securitypolicyviolation` events tell the policy's refusal from the guard's.
- **The control.** A plain `fetch("https://granted.example.com/")` from each page was cancelled by the guard, seen at `onErrorOccurred` with `net::ERR_BLOCKED_BY_CLIENT`, with no policy violation, because the name resolves to `127.0.0.1`. So the mapping was live, a guard cancel shows up where the probe looks, and "guard: not seen" above means no `webRequest` event and no guard cancel were seen for that route.

## What it shows

- From every kind of page, a camera page included, a peer connection can be made, a data channel carries a message to another page, and a video track, the camera's own on the camera page, arrives at the far end with media flowing. None of it reaches `webRequest`, so none of it reaches the guard.
- `WebTransport` is held by the page's policy: `connect-src` refuses an address the microapp has not been granted, as it refused `https://127.0.0.1:<port>/`. To a granted name, the policy lets it through and nothing shows in `webRequest`, with no guard cancel: the name resolved to `127.0.0.1`, which the guard refuses for a `fetch`, and datagrams still arrived at the loopback socket. The guard's local-address check does not cover `WebTransport`.

## What the probe could not establish

- **A full WebTransport session.** No HTTP/3 server could be run without a new package, so the handshake failed with `WebTransportError` (source `session`) after the datagrams arrived. Whether a session would open and carry data is not shown; that the packets leave the page and reach a local port the guard would refuse is.
- **Another machine.** Both ends were in one app on one machine, with no ICE servers. That a peer connection reaches another machine across networks, with an address-discovery or relay server of the page's own choosing, is not shown here; nothing Lobby runs would see it either, because the routes above never reach `webRequest`.
- **The microphone.** Only a video track was sent. An audio track goes over the same peer connection and was not tried separately.
