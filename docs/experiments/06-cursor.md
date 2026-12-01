Result: PENDING (desktop half)

Hooks: PENDING (desktop half)
Protocol: PASS

# Experiment 6: Cursor hooks and protocol mode

**Question:** Which Cursor hook events reach Lobby from the desktop app, the command-line agent and a protocol-mode session, is printing nothing harmless on each, and does a protocol-mode task run on the existing login with its permission request answered by the client?

**Pass:** "A start-of-work event and `stop` arrive from the desktop app with nothing printed and no change to the session, and a protocol-mode task completes on the existing login after the client answers its permission request."

Run on 2026-11-30 (local time; 2026-12-01 UTC) by the executor, with `@agentclientprotocol/sdk` 2.12.0. Kit and steps: `experiments/06-cursor/`.

**Two Cursor versions.** The command-line agent was `2026.07.16-899851b` at the start. It updated itself to `2026.12.01-2cce722` at 04:59:38 UTC, between the first successful print-mode run and the second. Every later run, and every protocol run, used `2026.12.01-2cce722`. Both versions sent the same hook events in the same order.

## Answer so far

- **Command line:** hooks fire. `sessionStart`, `postToolUse` and `sessionEnd` arrived, with nothing printed and no change to the run. `beforeSubmitPrompt`, `afterAgentResponse` and `stop` never fired in print mode.
- **Protocol mode:** works on the existing login with no `authenticate` call. The client answered a permission request with allow-once, and the command ran. With reject-once, it did not. **Protocol sessions send no hook events at all.**
- **Desktop app:** not yet run.

## Safe events

From the command line, these three arrived and printing nothing was harmless: the prompt was submitted, the file was written and the run finished with `success`.

- `sessionStart`
- `postToolUse`
- `sessionEnd`

`beforeSubmitPrompt`, `afterAgentResponse` and `stop` were registered but never ran in print mode, so the command line says nothing about them. The desktop half decides whether they join the list. The pass condition needs `stop` from the desktop app.

## Sign-in

- Before the product owner signed in again, the command-line agent refused every run with `Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.`, and sent no hook event. `agent acp` answered `initialize`, but refused `session/new` with `-32000` `Authentication required`. Its `data.message` says to run `agent login` and then call `authenticate` with `cursor_login`. The product owner then signed in again.
- After that, from a clean environment (`HOME`, `PATH`, `USER` only), print mode ran. In protocol mode, `session/new` succeeded about 2 s after `initialize` in every one of 14 sessions, with **no `authenticate` call**. The probe calls `authenticate` only when `session/new` is refused, and that never happened.
- `initialize` advertises one sign-in method, `cursor_login` ("Authenticate using existing Cursor login credentials. Run 'agent login' first if not logged in."). It also advertises `loadSession`, MCP over HTTP and SSE, image prompts (no audio, no embedded context) and `sessionCapabilities.list`. The client sent no file-system, terminal or elicitation capability.

**For Task 14:** `session/new` fails with `-32000` when the person's login has lapsed. The connector then tells the person to run `agent login`. It does not sign in itself, and it does not need `authenticate` while the login is valid.

## Measured answers

### Command line (step 2)

`agent -p "create a file named a.txt containing hi"`, run from a clean environment in the temp workspace, with `--output-format json` after the first run.

- **Trust:** the first run, with no flags, stopped at once (exit 1, no hook event). Its message, "Workspace Trust Required", says to run `agent` interactively or to pass `--trust`, `--yolo` or `-f`. With `--trust` the run went ahead. Later runs without `--trust` were not asked again: trust is remembered per folder. That first refusal came from the older version, so the newer one was checked in a brand-new folder with no flags: it stopped with the same message. **The shared workspace `/tmp/lobby-cursor-ws` is therefore already trusted by the command-line agent** before the desktop half.
- **No `--force` needed:** on this machine, under the product owner's own approval mode (`allowlist`), file edits were not gated. The `Write` tool ran without asking. Another person's settings may differ.
- **Events and order** (three successful runs, two conversations on the newer version): `sessionStart`, then `postToolUse` (`tool_name` `Write`), then `sessionEnd` (`reason` `completed`, `final_status` `completed`). One run on the newer version:

  | Event | After the command started |
  |---|---|
  | `sessionStart` | 63.9 s |
  | `postToolUse` | 67.5 s |
  | `sessionEnd` | 69.0 s |
  | process exit | 69.3 s |

- **Ids:** in print mode, `conversation_id`, `session_id` and `generation_id` are the same value, which also appears as `session_id` in the run's JSON result.
- **Payload fields** on every event: `conversation_id`, `generation_id`, `session_id`, `model`, `hook_event_name`, `cursor_version`, `workspace_roots` (the resolved path, `/private/tmp/...`) and **`user_email`, the person's email address**. `transcript_path` is `null` on `sessionStart` and a path under the person's home directory on later events. `sessionStart` and `sessionEnd` also carry `is_background_agent`. `postToolUse` adds `tool_name`, `tool_input`, `tool_output` (a JSON string), `duration` and `tool_use_id`, whose value contains a newline. `sessionEnd` adds `reason`, `final_status` and `duration_ms`.
- **Nothing printed:** the script prints nothing on every event. The prompt was submitted, the file was written and the run reported `success`.

### Listener down (step 3)

The shared listener stayed up. Three copies of the workspace were timed, each trusted by one warm-up run first: one whose address file points at an unused port (47899, checked with `lsof`), one with no hooks file, and the shared one with the listener running. Wall time of `agent -p`, in seconds:

| Condition | Runs | Median |
|---|---|---|
| Hooks, listener up | 69.4, 69.3 (and 73.5 on the older version's first trusted run) | 69.3 |
| Hooks, listener down | 68.9, 69.5, 69.6 | 69.5 |
| No hooks file | 68.7, 69.0, 69.0 | 69.0 |

- **Delay:** the hooks add no delay that can be measured: the spread across all conditions is 68.3 to 69.6 s, warm-ups included. The forwarding script alone, outside Cursor, takes a median 14.7 ms against a dead port (30 runs, 12.7 to 19.2 ms) and 6.7 ms with no address file. Three events per print-mode run is about 45 ms.
- **Visible:** nothing. With the listener down, every run printed only its JSON result, exit 0, `success`, and no warning about a hook.
- **The person's own hooks:** `~/.cursor/hooks.json` runs alongside the workspace's in every condition, the no-hooks copy included.

**Where the 69 s goes:** every print-mode run spent about 62 to 64 s before the model's first output, with or without hooks, and inside or outside the executor's sandbox. Protocol mode shows the same wait on the first prompt of each process only; a second prompt in the same session took 1.5 s. The cause was not established. The person's MCP servers load at that point, and are one candidate.

### Protocol (step 5)

`agent acp` started from a clean environment with no key or token flag. Every message in both directions was logged. Each acting case ran in a fresh copy of the workspace, with the hooks file pointing at the listener.

**Modes.** `session/new` returns `modes` with `agent` (the default; "Full agent capabilities with tool access"), `plan` ("Read-only mode for planning and designing before implementation") and `ask` ("Q&A mode - no edits or command execution"). It also returns `configOptions` with a `mode` select and a `model` select, and a `models` list. A mode is selected with `session/set_mode`, which the agent confirms with a `current_mode_update`.

With `ask` selected, "list the files here" **still ran shell commands**:
- `ls`, which is on the product owner's command allowlist, ran without asking.
- A `find`/`echo`/`head` command raised `session/request_permission` with the text `Not in allowlist: echo, find, head`.

So `ask` does not stop commands; they go through the same allowlist and permission gate as in `agent` mode.

**Permission.**
- **"create a file named a.txt containing hi" raised no permission request.** In `agent` mode the agent used its edit tool (`kind` `edit`) and wrote the file directly, in both the allow and the reject case. This follows from the product owner's own approval mode, so it may differ on another machine.
- A shell command did raise one: "run exactly this command: printf hi > a.txt". The raw `session/request_permission` is in the fixtures.
  - `toolCall.kind` is `execute`, `status` `pending`, the `title` is the command in backticks, and one text content block says `Not in allowlist: printf`.
  - The options:

    | `optionId` | `name` | `kind` |
    |---|---|---|
    | `allow-once` | Allow once | `allow_once` |
    | `allow-always` | Allow always | `allow_always` |
    | `reject-once` | Reject | `reject_once` |

  - It arrives about 1.5 s after the tool call's `in_progress` update.
- **Allow once:** the command ran (`tool_call_update` `completed`, `rawOutput.exitCode` 0), `a.txt` exists, and the turn ended with `end_turn`.
- **Reject once:** the tool call ended as `completed` with no `rawOutput`, not as `failed`. `a.txt` does not exist, and the turn ended with `end_turn`. Task 14 cannot tell a rejected call from a completed one by `status` alone.
- No allow-always option was ever sent. The probe refuses any option whose id, name or kind says "always".

**Cursor's own requests (`cursor/`).**
- "ask me which colour I prefer, then write it to colour.txt" produced no request at all, `cursor/` or otherwise. The agent asked in its reply text, ended the turn with `end_turn` after 87 s, and wrote nothing.
- In `plan` mode, "Make a short plan, with a todo list, for adding a README file here" produced **`cursor/create_plan`**, a JSON-RPC request with `toolCallId`, `name`, `overview`, `plan`, `todos` (each with `id`, `content` and `status`), `isProject` and `phases`. It came in the same millisecond as a standard `session/update` of type `plan`, which the agent sent although the client had not advertised the `plan` capability. It belonged to a tool call (`kind` `other`, title "Create Plan: ...").
- The client answered with the SDK's default `-32601` "Method not found". The agent did not fail. It reported "Creating plan file...", **saved the plan as a Markdown file under `~/.cursor/plans/`**, marked the tool call `completed`, and ended the turn with `end_turn`. So a method-not-found reply is harmless to the turn, but the plan still lands in the person's Cursor folder.

The `2026.12.01-2cce722` program, read but not exercised, names six extensions: `cursor/ask_question`, `cursor/create_plan`, `cursor/update_todos`, `cursor/task`, `cursor/generate_image` and `cursor/list_available_models`. It also seems to send a question as an ordinary `session/request_permission`: each answer is an option of kind `allow_once`, and a "Skip" option has id `__ask_question_skip__` and kind `reject_once`. If that holds, Task 14 cannot assume every `allow_once` option approves a tool.

**A second prompt** in the same session works: the first took 63.6 s and the second 1.5 s, and both ended with `end_turn`.

**Cancel.**
- **During the first prompt's long wait:** `session/cancel` was sent at 10.1 s, and the prompt answered `stopReason` `cancelled` only at 63.6 s, **53 s later**.
- **During a later prompt, while a permission request was pending:** the prompt answered `cancelled` within 1 ms of `session/cancel`, without waiting for the client to answer the pending request.

**Hook events from protocol sessions:** none. No event arrived from any of 14 protocol sessions. Four ran in the trusted shared workspace, two of them running a tool (`ls` in `ask` mode): one with the folder given as `/tmp/...` and one as the resolved `/private/tmp/...`, which is the path the trust prompt and the hook payloads use. The rest ran in fresh copies. Print-mode runs in the same workspace sent all three of their events. The `conversation_id` question does not arise, and **the glance cannot see a Lobby-started Cursor task through hooks**. Task 14's connector is the only source for those tasks.

**Workspace trust:** protocol mode never asked. Fresh, untrusted copies ran commands and wrote files.

**The person's MCP servers and rules:** loaded, although the client sent `mcpServers: []`.
- **MCP servers, in part:** asked to list its tools, the agent named one of the four MCP servers in the person's `~/.cursor/mcp.json` and listed that server's tools. It also listed two meta-tools (`GetDynamicTools`, `CallDynamicTool`) through which the other servers may be reachable; that was not checked.
- **Rules:** it named one rule set, `user_rules`.
- Server names are left out here on purpose.

Nothing was written to the agent's standard error in any protocol run.

## Desktop app

## Fixtures

- `apps/lobby/test/fixtures/cursor/hooks/sessionStart.json`, `postToolUse.json`, `sessionEnd.json`: one payload per event from a print-mode run on `2026.12.01-2cce722`, scrubbed by allowlist. Every string is `"<scrubbed>"` except `hook_event_name`, `cursor_version`, `model`, `tool_name`, `reason` and `final_status`. Ids are fixed placeholders. `user_email`, `transcript_path`, `workspace_roots`, `tool_input` and `tool_output` are scrubbed; numbers, booleans and `null` are kept.
- `apps/lobby/test/fixtures/cursor/acp-permission-request.json`: the raw `session/request_permission` message for the shell command, with the same scrub. Option ids, names and kinds are kept; the title and text are scrubbed.
- `apps/lobby/test/fixtures/cursor/acp-updates.ndjson`: every message of the allow-once run, in both directions, each with `t_ms` and `dir`. It includes `initialize`, `session/new` (with modes, models and config options), `available_commands_update`, thought and message chunks, the tool call, the permission request, the answer and the `end_turn` result. Text, titles, command names and tool input and output are scrubbed.
- `apps/lobby/test/fixtures/cursor/hooks-with-hooks.json`: the structure of the product owner's real `~/.cursor/hooks.json`, eight events with one hook each, among them `preToolUse`, `beforeShellExecution` and `beforeMCPExecution`. Every value is removed and `version` is set back to `1` (step 6).
