# Experiment 3: "needs you" hooks

Throwaway kit for plan Task 2. The result is in `docs/experiments/03-hooks.md`.

| File | What it does |
|---|---|
| `listen.mjs` | Listener on `127.0.0.1:47823`. Saves every body posted to `/http` or `/script` as `captured/<n>-<path>-<event>.json`, with its arrival time and headers, and replies `200` with an empty body. |
| `hook-forward.sh` | The forwarding script from plan Task 10, unchanged. Posts its standard input to the address in `ingest-<harness id>.conf` beside it. |
| `ingest-claude-code.conf` | The address file: the listener's `/script` path. It holds no token, because this experiment has none. |
| `hooks.json` | Two handlers for each of ten events: an HTTP hook and a script hook. `EXPERIMENT_DIR` stands for this folder's absolute path. |
| `render-hooks.mjs` | Writes the settings files the runs load, with the path filled in, into `captured/` (git-ignored, because the path names the home directory). |
| `cost.mjs` | Step 4. Nine `claude -p` runs from a clean environment, three each with no added hooks, only HTTP hooks and only script hooks. |
| `structure.mjs` | Step 9a. Prints a settings file's structure with every value removed except hook `type` and `matcher`. |

`captured/` is git-ignored. It holds prompt text and tool input, and only scrubbed copies leave it.

## Setup

```bash
node render-hooks.mjs
node listen.mjs          # leave it running in its own terminal
```

## Terminal half, run by the product owner (step 5)

Run these in a real terminal, **not** inside a Claude Code session, so that no Claude Code variables are inherited. `EXP` is this folder's absolute path.

**Session A: every event.**

1. `cd "$(mktemp -d)" && claude --settings "$EXP/captured/hooks.json"`
2. Ask: `Create a file named hello.txt containing the word hi`. When the permission prompt appears, **wait 10 seconds**, then approve.
3. Ask: `Run the shell command sleep 30`. Approve at once and **note the clock time to the second**.
4. When it finishes, leave the session **idle for 70 seconds**.
5. Type `/exit`.

**Session B: matcher `"*"` on `PermissionRequest`.**

1. `cd "$(mktemp -d)" && claude --settings "$EXP/captured/hooks-star.json"`
2. Ask it to create `hello.txt` again, approve, then `/exit`. Note any warning about the settings.

**Session C: the listener is down (step 7).** Stop `listen.mjs` first.

1. `cd "$(mktemp -d)" && claude --settings "$EXP/captured/hooks.json"`
2. Ask it to create `hello.txt`, approve, then `/exit`.
3. Note anything shown on screen about a hook, and whether anything felt slower than session A.

## Desktop half (step 8)

This edits the real `~/.claude/settings.json`, so it needs the product owner's go-ahead in chat first. The executor:

1. Copies `~/.claude/settings.json` to `~/.claude/settings.json.lobby-experiment-backup`.
2. Appends the groups from `captured/hooks.json` to the real file's `hooks`, leaving every existing group in place.

The product owner then starts a **new** session in the desktop app's Code tab, in a scratch folder. Claude Code reads hooks when a session starts, so a session already open may not pick them up.

1. Ask it to create a file.
2. Wait 10 seconds at the permission prompt, then approve.
3. Leave the session idle for 70 seconds.

Then the executor:

1. Copies the backup back over the real file.
2. Runs `diff ~/.claude/settings.json ~/.claude/settings.json.lobby-experiment-backup` and expects no output.
3. Deletes the backup.

While the hooks are in the real file, every Claude Code session on the machine that starts posts to the listener. The result keeps only the product owner's desktop session, picked by its `session_id`, and the rest of `captured/` is deleted after scrubbing.
