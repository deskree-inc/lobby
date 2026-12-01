Result: PENDING (needs a run across two home networks)

# Experiment 5: direct connections

**Question:** Does a direct connection open between two Lobby apps on different home networks, from the place where `host.js` runs, and does a blocked network fall back to the relay?

**Pass:** "Messages flow directly between two home networks, a blocked network stays on the relay, and the delay of both paths is measured."

**If it fails:** v1 ships on the relay alone, direct connections move to the later list, and the product owner is told, because the fast game depends on them.

Kit: `experiments/05-direct/` (see its README for the three commands). `meet.mjs` is the meeting point and the fallback path. The peer is an Electron app (version 45.5.0, as pinned by `apps/lobby`) with a hidden window, an `RTCPeerConnection` using `stun:stun.l.google.com:19302`, one ordered reliable data channel and one unordered channel with no retransmits.

## What passing looks like

- Across two different home networks the host prints `direct path opened` and the two direct paths each report 200 round trips with their median and 95th percentile.
- With `--block-direct` on both peers the host prints `direct path blocked` and still measures 200 round trips through the meeting point.
- The two delays can be compared: direct against meeting point.

## One-machine check (not the real answer)

Run on 2026-12-01, both peers and the meeting point on one machine, over loopback. This proves the kit works. It says nothing about two home networks, so the result above stays PENDING.

Normal run, host output (the selected pair was a local host candidate on both sides):

```
direct path opened (local=host remote=host)
RESULT path=direct-reliable-ordered round_trips=200 lost=0 median_ms=0.20 p95_ms=0.30
RESULT path=direct-fast-unordered-no-retransmit round_trips=200 lost=0 median_ms=0.10 p95_ms=0.20
RESULT path=meeting-point round_trips=200 lost=0 median_ms=0.20 p95_ms=0.30
```

With `--block-direct` on both peers: no candidate was sent or accepted, and the host printed

```
direct path blocked, staying on the meeting point
RESULT path=meeting-point round_trips=200 lost=0 median_ms=0.20 p95_ms=0.30
```

The page timer is coarsened to 0.1 ms, so these numbers are only good to that step.

## Where `RTCPeerConnection` exists (plan Step 4)

Logged by the kit on the same run:

| Where | `typeof RTCPeerConnection` |
|---|---|
| Electron main process | `undefined` |
| Electron utility process | `undefined` |
| Renderer (hidden window) | `function` |

So `host.js` cannot open a direct connection from the main process or a utility process; it needs a renderer (a hidden window) or a separate peer-connection library. This matches where the kit had to put the code.

## Run across two home networks

Not yet run. To fill in: network descriptions, the host's printed lines for both runs, and the verdict on line 1.
