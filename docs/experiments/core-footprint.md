Result: PASS

# Footprint of the core now: an empty board, and one widget

**What it is:** plan Task 16b. The core as it stands after Task 24 (the microapp host and the board's first page), measured with `scripts/measure-footprint.mjs` against the limits ADR 0018 and ADR 0020 set for the core with an empty board, no microapp open and settings closed. The same script also measured a board with one widget, the `sessions-probe` test fixture, to show one widget's cost. The first line is the empty board's verdict against the three limits.

Run on 2026-12-01 (local time; 2026-12-02 UTC) by the factory builder, unattended, three runs per board in sequence.

- **Machine:** MacBook Pro, Model Identifier Mac14,10, Chip Apple M2 Pro, Memory 16 GB (from `system_profiler SPHardwareDataType`), macOS 26.5.2 (from `sw_vers`).
- **Runtime:** Electron 45.5.0 (Chromium 156.0.8078.109), unpackaged, started from `apps/lobby` after `electron-vite build`.

## The numbers are an upper bound

Other factory jobs were building and running Electron end-to-end tests on the same machine during these runs. Between runs the load average from `uptime` was between 1.79 and 4.60 (one-minute figure), and up to 12 other Electron processes were running from other jobs' worktrees. The baseline was taken with nothing else of Lobby's running, so these numbers are an upper bound for the core, not a clean comparison. Task 16 repeats the measurement on a quiet machine.

## Baseline and limits

The baseline is the empty shell of plan Task 7, from [baseline.md](baseline.md): 382.1 MB, 0.08 percent idle processor use, 283 ms to first paint, 252.6 MB on disk.

| | Limit | Empty board median | Verdict |
|---|---|---|---|
| memoryMb | at most 432 MB | 385.2 | pass |
| idleCpuPercent | under 1 percent | 0.13 | pass |
| startMs | at most 783 ms | 291 | pass |
| sizeMb | no limit | 252.1 | |

## Runs: `--board empty`

| Run | memoryMb | idleCpuPercent | startMs | sizeMb |
|---|---|---|---|---|
| 1 | 387.7 | 0.37 | 267 | 252.1 |
| 2 | 385.2 | 0.03 | 296 | 252.1 |
| 3 | 379.1 | 0.13 | 291 | 252.1 |
| **Median** | **385.2** | **0.13** | **291** | **252.1** |

A first set of empty-board runs was discarded: its first run had to download the Electron binary into the fresh worktree, which put a download line on standard output and added the download to the start time (2019 ms). The three runs above were made after the probe runs, in sequence.

## Runs: `--board probe`

| Run | memoryMb | idleCpuPercent | startMs | sizeMb |
|---|---|---|---|---|
| 1 | 494.2 | 0.05 | 307 | 252.1 |
| 2 | 482.5 | 0.47 | 334 | 252.1 |
| 3 | 491.7 | 0.10 | 290 | 252.1 |
| **Median** | **491.7** | **0.10** | **307** | **252.1** |

## One widget's cost

The probe median minus the empty median. No limit applies to these numbers: the limits bind the core with an empty board.

- **Memory:** +106.5 MB (491.7 against 385.2).
- **Idle processor use:** -0.03 percent (0.10 against 0.13), which is within the noise of a loaded machine.
- **Start:** +16 ms (307 against 291).

The probe widget runs in its own frame under the `lobby-app` scheme and asks for the sessions feed, which reads the sessions service's state on first use. The likely bulk of the memory is the widget frame's own renderer process; this run does not split the total per process.

## What each number counts

The method is unchanged from [baseline.md](baseline.md): start is the time to the app's `first-paint` line; the app is then left untouched for 120 s and sampled once a second; idle processor use is the CPU time of the whole process tree over the last 60 s, from `ps` time deltas; memory is the resident memory of the tree at the last sample; size is the Electron `.app` bundle plus `apps/lobby/out/` without `out/test-results`.

What changed is what the app is given. Each run makes one temp folder under the system temp directory and gives the app:

- `LOBBY_USER_DATA` in that folder, holding the `board.json` for the board measured: `{"widgets": []}` for `empty`, and `{"widgets": [{"id": "sessions-probe", "size": "medium"}]}` for `probe`.
- `LOBBY_CLAUDE_SETTINGS` in that folder, a path that is never created, whatever the caller's environment holds. So a measurement never reads the real Claude Code settings file.
- For `probe`, `LOBBY_MICROAPPS_DIR` set to `apps/lobby/test/fixtures/microapps`. For `empty`, any `LOBBY_MICROAPPS_DIR` in the caller's environment is removed, so the app uses its default folder, which does not exist yet.

The folder is removed after every process of the app has exited.

## How to repeat it

From the repository root, with nothing else of Lobby's running:

```bash
pnpm install --frozen-lockfile
pnpm --filter lobby exec electron --version      # downloads the Electron binary once, if missing
pnpm --filter lobby exec electron-vite build
node scripts/measure-footprint.mjs --board empty # run three times in sequence; each takes about two minutes
node scripts/measure-footprint.mjs --board probe # then three times in sequence
```

`node scripts/measure-footprint.mjs --board probe --dry-run` prints the environment and the files a run would set, without starting anything.
