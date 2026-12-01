# Experiment 1 kit: the meeting transcript

Throwaway. It answers: can a Claude Code program that Lobby launches read Claude's meeting transcript, how live is it, and what does following it cost? Nothing here is imported by `apps/lobby`.

Everything the scripts capture goes to `captured/`, which git ignores. It contains what was said in your call, so do not copy it anywhere that is committed.

## What you need

- The installed `claude` program, signed in, with the meeting feature available to your account.
- A call you can start with Claude in it, lasting at least 12 minutes, with you able to speak aloud.

## Steps

1. Start the call with Claude in it.
2. In this folder run `node probe.mjs`. It starts `claude` from a clean environment and asks which meeting tools it can see. Note whether it lists any.
   - If it prints `NONE`, the launched program cannot see the meeting feature. That is the result; write it down and stop.
3. Run `node follow.mjs`. It runs for 10 minutes, one `claude` run per minute. Keep the call going and keep this terminal visible, with a clock you can read.
4. While it runs, say three marker phrases aloud, a few minutes apart, and write down the clock time you finish saying each one. Pick phrases that are unlikely to occur by accident, for example "marker alpha", "marker bravo", "marker charlie".
5. When it ends, open `captured/follow.ndjson`. Each line is one run: `at` (when it started), `finished_at`, `duration_ms`, `total_cost_usd` and `lines` (new transcript lines). For each marker, find the first run whose `lines` contain it.
   - **Delay** for a marker = that run's `finished_at` minus the time you said it.
6. Fill in `docs/experiments/01-transcript.md`: whether the probe found the tools, the three delays, runs per hour (60 at this cadence, fewer if runs overlap or fail), cost per run (mean of `total_cost_usd`), and your judgement of whether that delay is still useful for a private prompt.

Write only the numbers and your judgement into the result file. Do not paste transcript lines, names or prompt text into it.
