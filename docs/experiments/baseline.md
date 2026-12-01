Baseline: {"memoryMb": 382.1, "idleCpuPercent": 0.08, "startMs": 283, "sizeMb": 252.6}

# Footprint baseline: the empty shell

**What it is:** the footprint of the empty Lobby shell from plan Task 7, one window showing the "Needs you" and "Microapps" regions and nothing else. ADR 0018 names this the floor that every later measurement is compared with, and plan Task 16 reruns the same script against it. The first line holds the medians of three runs.

Run on 2026-11-30 (local time; 2026-12-01 UTC) by the builder, unattended, three runs in sequence with nothing else of Lobby's running.

- **Machine:** MacBook Pro, Model Identifier Mac14,10, Chip Apple M2 Pro, Memory 16 GB (from `system_profiler SPHardwareDataType`), macOS 26.5.2.
- **Runtime:** Electron 45.5.0 (Chromium 156.0.8078.109), unpackaged, started from `apps/lobby` after `electron-vite build`.

## Runs

| Run | memoryMb | idleCpuPercent | startMs | sizeMb |
|---|---|---|---|---|
| 1 | 386.5 | 0.13 | 315 | 252.6 |
| 2 | 382.1 | 0.08 | 273 | 252.6 |
| 3 | 382.1 | 0.07 | 283 | 252.6 |
| **Median** | **382.1** | **0.08** | **283** | **252.6** |

This file records the numbers only. The limits stay as ADR 0018 proposes them until the product owner confirms or changes them.

## What each number counts

- **startMs:** milliseconds from the script's spawn call to the app's `first-paint` line on standard output, as an integer. The app writes that line on the window's `ready-to-show` event, which Electron documents as the first render.
- **memoryMb:** the resident memory (`rss`) of the spawned Electron process and every descendant, found by walking parent PIDs in `ps -A -o pid=,ppid=,rss=,time=`, added together at the last sample of the two-minute window. In MiB (1,048,576 bytes), to one decimal.
- **idleCpuPercent:** after the first paint the app is left untouched for 120 s and sampled once a second. The CPU time all the app's processes used in the last 60 s, from each process's cumulative `ps` `time` deltas between samples (a process counts from its first sample), divided by 60 s, times 100. A percent of one core, to two decimals. `ps %cpu` is not used: on macOS it is a decaying average.
- **sizeMb:** the total size of regular files in the Electron runtime's `Electron.app` bundle (the `.app` that holds the resolved Electron binary) plus the built app in `apps/lobby/out/`, excluding `apps/lobby/out/test-results`. Symlinks count as zero and are not followed. In MiB, to one decimal. The runtime is counted because a packaged app would carry it; no packager is used yet.

Each run gives Electron a fresh profile folder under the system temp directory through `LOBBY_USER_DATA`, and removes it after every process of the app has exited.

## How to repeat it

From the repository root, with nothing else of Lobby's running:

```bash
pnpm install --frozen-lockfile
pnpm --filter lobby exec electron --version      # downloads the Electron binary once, if missing
pnpm --filter lobby exec electron-vite build
node scripts/measure-footprint.mjs apps/lobby    # run three times in sequence; each takes about two minutes
```

Each run prints one line of JSON to standard output. The baseline is the median of each number over the three runs.
