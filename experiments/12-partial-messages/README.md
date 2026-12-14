# Experiment 12 kit: what Claude Code prints while it writes a message

Throwaway. Nothing here is imported by `apps/lobby`, and nothing here uses a package. The result is in [docs/experiments/12-partial-messages.md](../../docs/experiments/12-partial-messages.md).

```bash
experiments/12-partial-messages/run.sh
node experiments/12-partial-messages/scrub.mjs experiments/12-partial-messages/captured/out.ndjson apps/lobby/test/fixtures/claude-code/stream-partial.ndjson
```

`run.sh` starts the installed `claude` once, read-only, in a new temp folder that holds one made-up file, and writes what it printed to `captured/` (git-ignored). `scrub.mjs` prints one line for each captured line and, given a second file name, writes the fixture: only the fields Lobby's connector reads, with the session id replaced and every path and tool input scrubbed.

Neither script touches any harness settings file.
