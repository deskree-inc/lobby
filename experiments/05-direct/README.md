# Experiment 5 kit: direct connections

Throwaway. Answers one question: does a direct connection open between two Lobby apps on different home networks, and does a blocked network fall back to the meeting point? Nothing here is imported by `apps/lobby`.

You need two machines on two different home networks, and a third place both can reach (any machine with an open port, or one of the two machines with a port forwarded). Node 22 and pnpm are required. From the repository root run `pnpm install` once on each machine.

## 1. Start the meeting point

On the machine both networks can reach:

```bash
cd experiments/05-direct
node meet.mjs --port 8787
```

It prints `meet: listening on port 8787`. Note its address as the other two machines see it; call it `<meet-address>:8787`.

## 2. Run the direct test

On the first home network (`host` runs the measurement):

```bash
cd experiments/05-direct
pnpm exec electron peer/main.mjs host --room trial1 --meet ws://<meet-address>:8787
```

On the second home network, within a few seconds:

```bash
cd experiments/05-direct
pnpm exec electron peer/main.mjs guest --room trial1 --meet ws://<meet-address>:8787
```

No window appears. The host prints `direct path opened (local=... remote=...)` and then three `RESULT` lines: the ordered reliable channel, the unordered no-retransmit channel, and the meeting point. Each has the median and 95th percentile of 200 round trips, in milliseconds. If no direct path opens within 15 seconds the host says so and measures only the meeting point.

## 3. Run it again with the direct path blocked

Same two commands with a new room name and `--block-direct` on both:

```bash
pnpm exec electron peer/main.mjs host --room trial2 --meet ws://<meet-address>:8787 --block-direct
pnpm exec electron peer/main.mjs guest --room trial2 --meet ws://<meet-address>:8787 --block-direct
```

Expected: `direct path blocked, staying on the meeting point` and one `RESULT path=meeting-point` line.

## 4. Report

Paste all printed lines from the host, both runs, into `docs/experiments/05-direct.md`, with the two networks described in a few words (for example "home fibre" and "phone hotspot"), no addresses. Change line 1 to `Result: PASS` or `Result: FAIL`.

Notes: the address-discovery server is `stun:stun.l.google.com:19302`; change it with `--stun`. Each peer uses a throwaway profile folder in the system temp folder. Timer resolution in the page is 0.1 ms, so sub-millisecond numbers on one machine are coarse.
