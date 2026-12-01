Result: FAIL

# Experiment 3: "needs you" hooks in the terminal and the desktop app

**Question:** Do the "needs you" hooks fire for sessions run in the harness's desktop app as well as the terminal?

**Pass:** "Permission and idle events from both reach Lobby."

**Answer:** Not as written. The terminal sends every event Lobby needs. The desktop app sends the prompt, tool and stop events but **no idle event**: two desktop sessions sat idle for 9.5 and 26 minutes after `Stop` and neither sent `Notification` with `idle_prompt`. Whether the desktop app sends `PermissionRequest` was **not tested**: both desktop sessions ran in auto mode, where no permission prompt appears. The product owner chose to continue in auto mode rather than switch modes for the test.

Run on 2026-11-30 (local time; 2026-12-01 UTC) with `claude` 2.1.332, by the executor and the product owner. Kit and steps: `experiments/03-hooks/`.

## Events per surface

| Event | Terminal | Desktop app |
|---|---|---|
| `SessionStart` | Yes, script path only | Not seen: the hooks were added while the sessions were already open |
| `UserPromptSubmit` | Yes | Yes |
| `PermissionRequest` | Yes, for Write and Bash | Not tested (auto mode) |
| `Notification` `permission_prompt` | Yes, 6.0 s after `PermissionRequest` if the prompt is still open | Not tested (auto mode) |
| `Notification` `idle_prompt` | Yes, 60.0 s after `Stop` | **No**, after 9.5 and 26 minutes idle |
| `PostToolUse` | Yes | Yes |
| `Stop` | Yes | Yes |
| `SessionEnd` | Yes, `reason` `prompt_input_exit` | Not seen (the sessions were not ended) |
| `PermissionDenied`, `PostToolUseFailure`, `StopFailure` | Not triggered by these runs | Not triggered |

**Telling the surfaces apart:** desktop payloads carry one extra key, `session_title`, which terminal payloads lack. Everything else has the same keys.

**Hooks reload while a session is open.** Desktop sessions that were already running when the hooks were added to `~/.claude/settings.json` started sending events within seconds, with no restart.

## Findings Part B depends on

1. **The forwarding script, not the posted address.** Claude Code does not run HTTP hooks for `SessionStart` (its debug log: "HTTP hooks are not supported for SessionStart"), and a failed HTTP hook is shown to the person (below). The script path reaches every event and is silent. This confirms the plan's choice in Task 10.
2. **A rejected permission prompt sends nothing.** When the product owner rejected a Bash prompt in the terminal, no `PermissionDenied`, `Stop` or `Notification` arrived. The next event was the next `UserPromptSubmit`. Task 8's state machine must leave "needs you" on the next event of any kind, not only on `PostToolUse`.
3. **Nothing arrives between an approval and the end of the tool.** After the product owner approved a 30-second command, the first event was `PostToolUse` 29.7 s later. The glance cannot tell "approved, running" from "still waiting" until the tool ends, unless `PreToolUse` is added to the event list.
4. **Auto mode never asks.** In auto mode an approved write sends `UserPromptSubmit`, `PostToolUse` and `Stop` only, so a session in auto mode never shows as needing the person for a permission. The product owner's own default mode is auto.
5. **The permission prompt stays with the person.** An empty `200` reply from either hook left the terminal prompt showing, and the person answered it. Neither kind of hook answers a permission.

## Measured answers

- **Order on the two paths:** the same events in the same order on both. The script copy arrived a median of **20 ms** after the HTTP copy (43 pairs; min 2, p95 25, max 25 ms).
- **The effect of an empty reply:** none. The session carried on, and the prompt stayed with the person.
- **Listener down (Review Focus 2):**
  - HTTP hooks failed in 3 to 17 ms with `connect ECONNREFUSED`, were logged as errors, and printed `SessionEnd hook [http://127.0.0.1:<port>/http] failed: connect ECONNREFUSED 127.0.0.1:<port>` in the terminal on exit.
  - Script hooks were moved to the background in 2 to 8 ms, exited 0 and showed nothing.
  - The product owner noticed no slowdown.
- **Cost (step 4):** median `duration_ms` over three `claude -p` runs each, from a clean environment, reading 20 small files: no added hooks **14,318**, HTTP hooks only **14,173**, script hooks only **14,547**. The differences are inside run-to-run noise (13,558 to 15,648 across all nine runs). `async: true` was accepted on every event with no settings error.
- **Matchers:** a `PermissionRequest` group with no `matcher` fired for both Write and Bash. `"*"` is accepted and fired for Write.
- **The first event after an approval:** `PostToolUse` when the tool finishes (39 ms after approval for a Write, 29.7 s for a 30-second command). There is no event at the approval itself.

## Notes on the method

- Claude Code refused to run `sleep 30` as a foreground command, and declined to disguise it, so the slow command was `ping -c 30 127.0.0.1 > ping.txt`.
- The person's own settings can make auto the default mode, which hides `PermissionRequest`. `render-hooks.mjs` therefore pins `permissions.defaultMode` to `default` in the experiment's own settings, which outrank the person's file.
- The desktop half was run in the executor's own desktop session, with the product owner's go-ahead, from 02:12:55 to 02:49:40 UTC. `~/.claude/settings.json` was backed up first and restored afterwards; `diff` between the restored file and the backup printed nothing, and the backup was deleted.

## What this means for the plan

Per the plan, the glance covers terminal sessions fully. For desktop sessions it can show running and finished, but not "idle, waiting for you". The product owner decides at Task 6 whether that is enough, or whether a desktop session that has sent `Stop` should count as waiting for the person. A rerun of the desktop half in a mode that asks would settle `PermissionRequest` for the desktop app.

## Fixtures

- `apps/lobby/test/fixtures/claude-code/hooks/<EventName>.json`: one scrubbed payload for each event received in the terminal (`SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `Notification` with `permission_prompt`, `PostToolUse`, `Stop`, `SessionEnd`).
- `apps/lobby/test/fixtures/claude-code/settings-with-hooks.json`: the structure of the product owner's real settings file, with every value removed except hook `type` and `matcher` (step 9a).
