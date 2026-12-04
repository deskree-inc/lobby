Result: PASS

# Eight players on one machine

**What it is:** plan Task 98 of the stage 4 plan. `apps/lobby/test/e2e/eight.ts` starts one host and seven guests, each a Lobby of its own on this machine, in one session of the `session-probe` fixture. Each guest sends a small fast message 30 times a second for 60 seconds, and the delay from one guest to another, the messages lost and the host's processor use are measured, once with every pair direct and once relay-only. It passes when all eight stay connected and the 95th percentile of the direct delay is under 50 ms.

Run on 2026-12-03 by the factory builder, unattended, from `apps/lobby/` with the relay's release build.

- **Machine:** MacBook Pro, Model Identifier Mac14,9, Chip Apple M2 Pro, 10 cores (6 performance and 4 efficiency), Memory 32 GB (from `system_profiler SPHardwareDataType`), macOS 26.3, build 25D125 (from `sw_vers`).

**One machine says nothing about real networks:** both ends share one machine's processors and its loopback interface, so there is no distance, no loss and no address translation between them. **Task 105 is the real test**, across two networks.

## The result

With 8 players, both runs stayed connected, every guest's path became direct in the direct run, and no message was lost on either path. The 95th percentile of the delay from one guest to another was 15.1 ms direct, under the 50 ms bar, and 17.7 ms relay-only.

| 8 players | Median delay | 95th percentile delay | Lost | Host processor use, mean | Host processor use, peak |
|---|---|---|---|---|---|
| Direct | 9.3 ms | 15.1 ms | 0 of 75,600 (0 %) | 20.4 % | 25 % |
| Relay-only | 11.3 ms | 17.7 ms | 0 of 75,600 (0 %) | 12.7 % | 16.8 % |

Host processor use is in percent of one core. It is higher direct than relay-only because the host's Lobby then carries seven peer connections in its transport page as well as its relay link.

## How the run works

- **Two runs**, each with a fresh relay, fresh apps and fresh temp folders, closed at its end: `direct`, where no app is relay-only and each guest joins having seen the address notice; and `relay-only`, where every app is relay-only.
- **Apps:** every app is launched through `launchLobby` in the test-only quiet mode, one after another, by `startLobbys` in `apps/lobby/test/e2e/two-lobbys.ts`. Each guest has `session-probe` installed from the same fixture copy, with `shared-sessions` on, so it joins from its settings view without a review. The guests join one after another.
- **The relay** is the one `LOBBY_RELAY_BIN` names, started by the test on a free loopback port behind the helper's pass-through on 127.0.0.1. The discovery address is empty in every app, so a direct attempt offers only this machine's own addresses, and nothing outside the machine is contacted.
- **Direct:** sending starts only once every guest's `path` is `"direct"`. A guest not direct within 30 seconds of its join would mark the run not all-direct; none was needed.
- **Sending:** each guest page sends `{ beat, at }` with `send(data, { fast: true })` 30 times a second for 60 seconds, 1,800 beats each and 12,600 in all. `at` is `performance.timeOrigin + performance.now()` in that page. The guest pages' timers are not slowed when other windows cover them (`setBackgroundThrottling(false)`, set by the test on each guest page), since each guest stands for a person with Lobby in front.
- **host.js batching:** the fixture's `host.js` keeps each `{ beat, at }` it hears and, every 10 ms when it holds any, sends them all to `"all"` in one fast message, `{ beats: [{ from, beat, at }, …] }`. Forwarding each beat on its own would be 7 × 30 = 210 calls a second, over the session's cap of 200 messages a second for `host.js`; batched, `host.js` makes no more than 100 calls a second, and each pair carries no more than 100 frames a second. The batching adds up to 10 ms to every delay below. The host's page and `host.js` are left as the product runs them.
- **Measuring:** each guest page notes, for every beat from another guest, the delay from that beat's `at` to its own arrival time, read the same way, and the distinct `(from, beat)` pairs it received; it ignores its own beats. All the apps share one clock. The numbers are read 3 seconds after sending stops. Expected is the beats sent × 6, the other guests; received is the distinct deliveries; lost is the difference.
- **Host processor use:** sampled once a second during the 60 seconds, from the host app's main process, as the sum of `app.getAppMetrics()` `cpu.percentCPUUsage` over all its processes. Electron gives each process's share of the whole machine (one core busy for one second reads 10.5 on these 10 cores), so the sum is multiplied by the machine's 10 cores to give percent of one core.
- **Connected** means that at the end of the run the host's `current().people` has 8 entries, every guest's `current()` is defined, and no app's session ended.

## The machine's load

No other job's `factory/checks.sh` was running at the start of the run: it waited until `pgrep -f factory/checks.sh` found none. Other factory jobs' agents were still working on the same machine. The one-minute load average from `uptime`, taken just before the command that ran both runs, was 4.20, and 4.46 just after it. These numbers are therefore an upper bound on the delay; a quiet machine could do better.

## The command

From the repository root:

```bash
cd relay && cargo build --release && cd ..
cd apps/lobby && pnpm exec electron-vite build && \
  LOBBY_RELAY_BIN="$(git rev-parse --show-toplevel)/relay/target/release/lobby-relay" LOBBY_PLAYERS=8 \
  pnpm exec playwright test -c test/e2e/eight.config.ts
```

It ran with `LOBBY_E2E_QUIET=1` exported, as `factory/checks.sh` does, so no window took the front. It printed:

```
{"players":8,"path":"direct","connected":true,"allDirect":true,"sent":12600,"expected":75600,"received":75600,"lost":0,"medianMs":9.3,"p95Ms":15.1,"hostCpuMeanPercent":20.4,"hostCpuPeakPercent":25}
{"players":8,"path":"relay-only","connected":true,"allDirect":null,"sent":12600,"expected":75600,"received":75600,"lost":0,"medianMs":11.3,"p95Ms":17.7,"hostCpuMeanPercent":12.7,"hostCpuPeakPercent":16.8}
```

Since 8 players passed, no smaller count was run.
