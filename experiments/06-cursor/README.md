# Experiment 6: Cursor hooks and protocol mode

Throwaway kit for plan Task 5b. The result is in `docs/experiments/06-cursor.md`.

| File | What it does |
|---|---|
| `hooks.json` | Cursor's project-level hooks file: one script hook, `timeout` 2, for each of `sessionStart`, `beforeSubmitPrompt`, `postToolUse`, `afterAgentResponse`, `stop` and `sessionEnd`. `EXPERIMENT_DIR` stands for the absolute path of the folder holding the forwarding script. It names none of the events on which Cursor blocks the action when a hook prints nothing (`preToolUse`, `beforeShellExecution`, `beforeMCPExecution`, `beforeReadFile`, `subagentStart`). |
| `acp-probe.mjs` | Step 5. Starts `agent acp` from a clean environment, runs one case of the protocol half, and logs every message in both directions to `captured/acp-<case>.ndjson`. |
| `package.json` | Pins `@agentclientprotocol/sdk` 2.12.0 for the probe. |

The listener and the forwarding script are Task 2's, unchanged: `../03-hooks/listen.mjs` and `../03-hooks/hook-forward.sh`. Captures land in `../03-hooks/captured/` and this folder's `captured/`, both git-ignored, because they hold prompt text, tool input, the person's email address and transcript paths. Only scrubbed copies leave them.

## Setup

No real settings file is touched. The hooks go in a project-level file inside a temp workspace. `EXP` is the absolute path of `experiments/`.

```bash
node "$EXP/03-hooks/listen.mjs"        # leave it running in its own terminal; port 47823

WS=/tmp/lobby-cursor-ws
mkdir -p "$WS/.cursor" "$WS/.lobby"
cp "$EXP/03-hooks/hook-forward.sh" "$WS/.lobby/"
printf 'url = "http://127.0.0.1:47823/script"\n' > "$WS/.lobby/ingest-cursor.conf"
sed "s|EXPERIMENT_DIR|$WS/.lobby|g" "$EXP/06-cursor/hooks.json" > "$WS/.cursor/hooks.json"
```

The person's own `~/.cursor/hooks.json`, if any, still runs alongside the workspace's hooks. Cursor merges the two levels.

## Command line (step 2), run by the executor

From a clean environment (`env -i HOME="$HOME" PATH="$PATH" USER="$USER"`), in `$WS`:

```bash
env -i HOME="$HOME" PATH="$PATH" USER="$USER" agent -p "create a file named a.txt containing hi" < /dev/null
```

The first run in a folder stops with "Workspace Trust Required"; pass `--trust` once and the folder stays trusted. File edits went through without `--force`. Each run's events are told apart by their `conversation_id`, which in print mode equals the `session_id` of the run's JSON result.

## Listener down (step 3), run by the executor

The shared listener stays up. Instead, a copy of the workspace whose address file points at a port nothing listens on (`/tmp/lobby-cursor-ws-down`, port 47899) is timed against a copy with no hooks file (`/tmp/lobby-cursor-ws-nohooks`) and the shared workspace, three runs each with `--output-format json`, after one `--trust` warm-up run per copy.

## Protocol (step 5), run by the executor

```bash
pnpm install                           # from the repository root
node acp-probe.mjs <case> <workspace> [--authenticate]
# cases: signin, modes, allow, reject, allow-shell, reject-shell, cursor, plan, second, cancel, cancel-warm, tools
```

With `--authenticate`, a `session/new` refused for sign-in is followed by `authenticate` with the method the agent advertised (`cursor_login`), then `session/new` again. Run the acting cases (`allow`, `reject`, `allow-shell`, `reject-shell`, `cursor`, `cancel`, `cancel-warm`) each in a fresh copy of the workspace, so a file left by an earlier run cannot pass for this one.

`allow` and `reject` ask for a file to be created, which Cursor did without asking under the build machine's approval mode (`allowlist`). `allow-shell` and `reject-shell` ask for a shell command instead, which does raise a permission request. `cancel-warm` cancels a second prompt, because the first prompt of each process waits about a minute before anything happens.

The probe advertises no file-system, terminal or elicitation capability, answers a permission request with the allow-once or reject-once option picked by its `kind`, and refuses to send any option whose id, name or kind says "always". It leaves `cursor/*` requests unhandled, so they get the protocol's method-not-found reply. The `plan` case is the one that drew a `cursor/` request (`cursor/create_plan`).

## Desktop app (step 4), run by the product owner, about five minutes

The listener must be running, and the setup above done. Note the clock time when you start.

1. Open `/tmp/lobby-cursor-ws` in the Cursor desktop app (File, Open Folder). If Cursor asks whether to trust the workspace, or to review or allow its hooks, note the exact wording, then trust and allow it.
2. Open a **new** agent chat.
3. Ask: `Run sleep 20 in the terminal, then create a file named b.txt containing hi`.
4. When the approval prompt for the `sleep 20` command appears, **wait 10 seconds** without answering, then approve it. **Note the clock time of the approval to the second.**
5. If a second approval prompt appears for the file, approve it at once.
6. Let the agent finish, then close the chat (or the window).
7. Tell the executor: the start time, the approval time, any trust or hook prompt and its wording, and anything else Cursor showed about hooks (an error, a warning, a slow step).

The executor then reads `../03-hooks/captured/`, picks the desktop session by its `conversation_id` and times, and records: which events arrived and in what order; whether anything arrived while the approval was pending; the first event after the approval and how long after; whether Cursor asked about the hooks; and any payload field that tells the desktop app from the command line.
