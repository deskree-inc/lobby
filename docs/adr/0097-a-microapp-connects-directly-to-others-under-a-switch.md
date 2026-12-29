# 0097. A microapp connects directly to other people only under a switch of its own

- **Status:** Accepted, amended by [0110](0110-a-microapps-document-names-where-it-may-connect.md) (proposed: the list names the granted domains). It takes back one line of [0026](0026-how-a-shared-session-is-carried.md), decided on 2026-12-02: "A microapp's page keeps its own peer connections"
- **Date:** 2026-12-26
- **Decided by:** the product owner, 2026-12-26, who asked for a trial of closing this gap, then for the fix to be merged before a call between two Macs had been tried with it. The permission, its words and its shape are a writer's proposal
- **Amends:** 0026 (that line, for `RTCPeerConnection`; what it says of `WebTransport` stands)

## Context

A microapp reaches only the hosts it declared and the person left on. Its own peer connection went round that: the page's policy does not cover it, and Lobby's network guard never sees it ([experiment 10](../experiments/10-peer-connections.md)). Any microapp could send what it holds to any machine, with no permission and nothing on screen. When 0026 was decided, Lobby had no way to stop it short of taking the call out of the page, which a page can undo from a frame of its own.

Two things have changed. Since ADRs 0092 and 0094 a page can hold a picture of the screen and the files of a folder, so there is more to send. And Chromium 152 added the `Connection-Allowlist` response header, whose `webrtc=block` the engine itself enforces. [Experiment 13](../experiments/13-connection-allowlist.md) tried it in Lobby on Electron 45.5.0: with it, no packet left a widget, a full page, a camera page, a page loaded unseen, or a frame inside one.

## Decision

- **Every document of a microapp is served with `webrtc=block`.** `connectionsFor` in `apps/lobby/src/main/host/scheme.ts` makes the header, and `handler` puts it on every response of a microapp's site, 404s, 405s and the host page included.
- **A `peer-connections` permission lifts it.** A microapp declares it in `permissions`. Its switch is strong, and can be asked for in place (ADR 0037). Its label is "Connect directly to other people" and its words are "It can send anything it has to any machine. Lobby can't see where."
- **Only for the full page, as Lobby opens it.** The same one-time mark that gives a camera page its origin decides it. A widget, `host.js`, a page loaded unseen for a tool call, and a document the page loads by itself have none, whatever the switch says.
- **The camera, the microphone and the screen do not bring it.** A microapp that sends them to other people declares both.
- **The switch takes a new document.** The header is read once, as a document loads. Switched on, an open page loads again; switched off, it is closed, as for the camera.
- **The header does nothing else.** Its list allows every address, so the page's policy and the network guard still decide those alone.

## Alternatives considered

- **Leave 0026 as it is.** Nothing breaks, and any microapp can go on sending what it holds to any machine.
- **Allow it wherever the camera, the microphone or the screen is switched on.** Their words already say "It can send ... to other machines", Standup room would need no change, and there would be no new switch. But a microapp with the microphone and a folder could still send the folder.
- **Repeat the granted domains in the header.** A second lock on them. Tried: the engine then replaces a microapp that tries to leave its site with an error page before Lobby can keep it where it was, and a second list has to stay equal to the first.
- **Take `RTCPeerConnection` out of the page.** What the planner suggested for 0026. A page could take a fresh one from an empty frame of its own.

## Consequences

- **Standup room 1.2.0 loses its voice and its shared screen** until it is updated: it is the one community microapp that opens peer connections of its own, and it shows "Connecting to 1 of 1…". It needs `"peer-connections"` in its `lobby.json` and in the permissions it asks for as a person joins the call. Tried with those two changes: both people allow it once in Lobby's dialog, their pages load again, and the call connects. A Lobby from before this record ignores a permission name it does not know in `lobby.json`, but answers `false` at once to a request that names it, so the page should ask for the microphone by itself when that happens. Standup room 1.3.1 has both changes, and is in Community.
- A person who has it installed is asked about the new permission, as for any update that asks for more.
- Lobby's shared sessions are not touched: their direct connections are made by Lobby's own transport page, which is not a microapp's and has no such header.
- `WebTransport` stays as it was: held by the page's policy to granted domains, and not seen by the guard, so its check on local addresses does not hold there (0026, row 63). The header has no switch for it.
- A page whose inner frame tries a peer connection while it is blocked has its process ended by the engine, on Electron 45.5.0. Nothing is sent, and the board and the other microapps go on.
- The page may still make the object and an offer, and learns no error; its connection fails.
- The protection is Chromium's. A later Electron that dropped or renamed the header would open the gap again with nothing on screen: `peer-block.spec.ts` would fail, so it has to run at each Electron upgrade.
- Tests: `apps/lobby/src/main/host/scheme.test.ts` and `peers.test.ts`; `apps/lobby/test/e2e/peer-block.spec.ts`, which counts the packets that reach a socket of its own, with the switch off and on. All of it was run on Linux and on macOS (GitHub's macos-15), and the unit tests on Windows too. A call between two computers on macOS has not been tried.

## Revisit when

- Electron is upgraded, or the header's `webrtc` part changes.
- A microapp needs a peer connection from a widget or from `host.js`.
- Chromium gives the header a word for `WebTransport`, or a way to name whom a peer connection may reach.
