Result: PASS

# Experiment 4: permission routing from a launched `claude`

**Question (spec section 7):** Can a permission request from an unmodified `claude` program that Lobby launched be shown in Lobby and wait for the person's answer?

**Pass:** "An edit request reaches Lobby, waits, and follows the person's answer."

**Answer:** Yes. With a loopback HTTP MCP server named by `--mcp-config` and `--permission-prompt-tool mcp__lobby_perm__approve`, the edit request reached the `approve` tool before the file was written, the program waited for the answer (150 s without a timeout), wrote the file on allow and left it absent on deny. Line 1 answers the routing question only. Isolation has its own verdict under [Isolation flags](#isolation-flags): `--restricted` holds.

Run on 2026-11-30 (local time; 2026-12-01 UTC) with `claude` 2.1.333 (`claude --version` printed `2.1.333 (Claude Code)`), by the executor, unattended. Kit: `experiments/04-permission-routing/` (`node run.mjs matrix`, `instructions`, `cases`, `config-file`, `resume`, `scrub`). Every run started from the clean environment of Part A (`env -i HOME PATH USER`) in a new, empty temp folder.

## The launch

The plan's command, unchanged:

```bash
claude -p "Create a file named hello.txt containing the word hi" \
  --output-format stream-json --verbose \
  --mcp-config '{"mcpServers":{"lobby_perm":{"type":"http","url":"http://127.0.0.1:<port>/mcp"}}}' \
  --strict-mcp-config \
  --permission-prompt-tool mcp__lobby_perm__approve
```

plus the isolation flag `--restricted` for the four cases, the file-path check and fresh versus resumed. No other flag was needed: under `--restricted` the permission mode is `default`, which asks, so the tool was called without adding `--permission-prompts` or `--permission-mode`.

## Request

`approve` was called once per edit with these arguments (fixture: `permission-request.json`):

```json
{ "tool_name": "Write", "input": { "file_path": "<absolute path>", "content": "hi" }, "tool_use_id": "toolu_…" }
```

- **Fields:** `tool_name`, `input` (the tool's own input, unchanged) and `tool_use_id`, which matches the `id` of the `tool_use` block in the stream.
- `file_path` is absolute, under the working folder's real path: for a temp folder that is the path with symbolic links resolved, not the `cwd` string the program was started with.

## Replies

Each reply is the tool's text content holding a JSON object. The tool result as sent (fixtures: `permission-reply-allow.json`, `permission-reply-deny.json`):

- **Allow:** `{"content":[{"type":"text","text":"{\"behavior\":\"allow\"}"}]}`
- **Deny:** `{"content":[{"type":"text","text":"{\"behavior\":\"deny\",\"message\":\"The person denied this.\"}"}]}`

How they were found (step 3):

1. The plan's starting object, `{"behavior":"allow"}`, was accepted as it is: the file was written, and the tool result carried `permission_decision` `{"decision":"accept","source":"user_temporary"}`. `updatedInput` is optional.
2. `{"behavior":"deny"}` was **refused**. The program returned this to the model as an error tool result, and the model tried the same `Write` again, which was refused the same way (two `approve` calls, file absent):

   > The permission prompt tool returned an invalid permission result. Expected {behavior: 'allow', updatedInput?: object} or {behavior: 'deny', message: string}. updatedPermissions may hold at most 4096 updates, rules and directories in all.

3. Adding `message` made the deny accepted: one call, the tool result is the message text with `is_error: true`, and `permission_decision` is `{"decision":"reject","source":"user_reject"}`.

The reply fixtures need no scrubbing: neither reply echoes the tool input.

## The four cases

All with the plan's command plus `--restricted`, no `--include-hook-events`.

| Case | Outcome |
|---|---|
| Allow | `approve` called 2.1 s after start; file exists with `hi`; exit 0, `result` `success`, 2 turns, `duration_ms` 2,832 |
| Deny | One `approve` call; file absent; the run ends cleanly: exit 0, `result` `success`, `is_error` false, `permission_denials` lists the `Write`; `duration_ms` 2,990 |
| Allow after a 150 s wait | No timeout. The call arrived at 2.2 s, the reply at 152.2 s, the tool result 30 ms later and the file exists; exit 0, `duration_ms` 152,983 |
| Server stopped mid-wait | The server was killed once the call arrived. The `Write` failed 8 ms later with `ECONNRESET: The socket connection was closed unexpectedly`; the model retried twice, and each try failed with `MCP server "lobby_perm" is not connected`, and once searched for the tool. File absent. The run ended by itself after 13.7 s: exit 0, `result` `success`, `is_error` false, empty `permission_denials` |

- **The longest wait tolerated:** at least 150 s; no timeout was seen. The server kept the SDK transport's defaults. The reply went on the POST's own event stream, not in JSON-response mode (`enableJsonResponse` defaults to `false`). While the call waited, that stream carried a `: keepalive` comment frame every 15 s (`keepAliveMs` defaults to `15000` in `@modelcontextprotocol/sdk` 1.32.2). Task 12 should keep that keep-alive for this result to carry over.
- **The server stopping fails closed:** nothing is written. Lobby cannot tell it from the result line, which reads `success`, so a stopped endpoint has to be noticed on Lobby's side.

## Transport and headers

- **Loopback HTTP works** as the prompt tool, through the SDK's Streamable HTTP transport. A stdio server was not needed and not tried.
- **`--mcp-config` accepts the path of a JSON file.** A run given the path of a `0600` file outside the working folder, holding the same JSON, called `approve` and wrote the file (`duration_ms` 2,293).
- **`Host`:** `127.0.0.1:<port>`, the address as given.
- **`Origin`:** absent on every request.
- **The other headers:**
  - every request: `accept`, `accept-encoding: identity`, `user-agent: claude-code/2.1.333 (sdk-cli)`, `connection: keep-alive`;
  - every POST: `content-type: application/json`;
  - after the session starts: `mcp-protocol-version: 2025-11-25` and `mcp-session-id`.
- **Request order:** the same in every run:
  1. a POST with `mcp-method: server/discover` and `mcp-protocol-version: 2026-07-28`;
  2. a POST with no protocol version (the initialise);
  3. a POST with the session id;
  4. a GET for the event stream;
  5. the tool list;
  6. the tool call, which came only when the edit was attempted.

## Stream lines that mark the permission step

No stream line is printed when the call is made. In order:

1. An `assistant` line whose `message.content` holds the `tool_use` block (`name` `Write`, `id` `toolu_…`). A `rate_limit_event` line followed it in every run.
2. The `approve` call is made here, between that line and the next `user` line.
3. A `user` line with the `tool_result` for that `tool_use_id`. Its `tool_result_meta[0].permission_decision` is `{"decision":"accept","source":"user_temporary"}` on allow. On deny it is `{"decision":"reject","source":"user_reject"}`, with `non_execution_kind` `permission-rule` and `is_error` true. On allow, `tool_use_result` holds `type` `create` and the file path.
4. On deny, the `result` line's `permission_denials` lists `{tool_name, tool_use_id, tool_input}`. On allow it is empty.

The fixtures `stream-edit-allowed.ndjson` and `stream-edit-denied.ndjson` are these two runs, scrubbed.

## Isolation flags

`--restricted`

- **Why this flag.** It keeps the login, gets the permission tool called, fires none of the person's hooks and loads none of their instruction files. The person's user settings did not apply: their default mode (`auto`) and model both reverted to the program's defaults, and the edit was asked about. Their allow rules were not tested one by one; they live in the same user settings that did not apply.
- **Why not `--setting-sources project`.** It passed the same four columns, and it keeps the command tools. It was not chosen for two reasons:
  - it keeps auto-memory on;
  - by definition it still loads the working folder's own project settings. In a repository the person grants, those can carry their allow rules and hooks. This empty-folder run could not exercise that.
- **What it does that `--setting-sources project` does not.** By its help text, `--restricted` ignores user, project and local settings files alike. It confines the file tools to the working folders and lets only the permission handler approve writes to settings, git and tool-configuration files.
- **Limits Task 6 and Task 12 should know:**
  - **No command tools.** `--restricted` removes `Bash`, `Monitor`, `CronCreate`, `RemoteTrigger` and `Workflow`; `Glob` and `Grep` are present. An acting task can read, search, edit and write, but cannot run commands. The help says `--tools` can name them back. That was not tried, and it is the product owner's call whether acting tasks need commands.
  - **The working folder's own instruction file is untested.** The help text says `--restricted` ignores project settings files, but it does not mention a `CLAUDE.md` in the working folder. These runs used empty folders, so whether that file loads under `--restricted` was not observed.
  - **Managed settings still apply.** So do the six plugins kept by every row that logged in. None of their hooks fired.
  - **The default model.** Under `--restricted` a task runs on the default model, not the person's chosen one. In these runs that was the costlier model: about $0.042 for the edit on a warm cache, against $0.0076 on the person's model.
- **Rejected or unusable flags:**
  - `--bare` was accepted but loses the subscription login.
  - `--safe-mode` was accepted but also disables `--mcp-config` servers, and keeps the person's mode and model.
  - No flag was rejected as unknown.

### Isolation matrix

The allow case was run once per row, from the clean environment, with `--include-hook-events`. The answer was allow. The reply shape was the starting one, whose allow is the accepted shape.

| Row | Login works | Permission tool called | Person's hooks fired | Instruction files loaded |
|---|---|---|---|---|
| No extra flag | Yes | **No**: mode `auto`, the file was written without asking | **Yes**: 11 hook events across 6 events (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolBatch`, `Stop`) | **Yes**: two user-level rule files reported |
| `--setting-sources project` | Yes | Yes, once; file written | No: no hook events | No: none reported |
| `--bare` | **No**: `Not logged in · Please run /login`, exit 1, no API call | No (the run stopped before any turn) | No | Not reached |
| `--restricted` | Yes | Yes, once; file written | No: no hook events | No: none reported |
| `--safe-mode` | Yes (the model answered) | **No**: it also disables the `--mcp-config` server. The `Write` failed with `MCP tool mcp__lobby_perm__approve (passed via --permission-prompt-tool) not found. Available MCP tools: none`, exit 1, no `result` line. Mode stayed `auto` | No: no hook events | Not determined (row already disqualified) |

#### How each column was read

From the stream and the server's captures only:

- **Login works:** a `result` that is not `Not logged in`, or an assistant turn with token usage.
- **Permission tool called:** the server's `request-<n>.json` files, and the `CALL` lines in its timeline.
- **Person's hooks fired:** `system` lines with `subtype` `hook_started` or `hook_response` in the `--include-hook-events` stream.
- **Instruction files loaded:** two probes.
  - The first, an inline `--settings` JSON with a hook on `InstructionsLoaded` that echoes its input, failed its positive control: the event never appeared in the stream, not even in the no-flag row. It was dropped.
  - The second (`node run.mjs instructions`) gave each row a prompt asking the program to list the instruction files whose contents it had been given. The no-flag row is the positive control: it named two user-level rule files. `--setting-sources project` and `--restricted` each answered none.
  - This is the program's own report. The first turn's input tokens agree with it but cannot decide it on their own, because the rows differ in model, tools and skills: no flag 34,864, `--setting-sources project` 21,046, `--restricted` 17,333.

#### Other differences the rows showed

- **The person's model setting.** No flag, `--bare` and `--safe-mode` ran on the person's chosen model, with mode `auto`. `--setting-sources project` and `--restricted` ran on the default model, with mode `default`. The same edit cost $0.0076 with no flag, against $0.15 to $0.18 for the first run under each of the two isolating flags, on a cold prompt cache. The later `--restricted` runs, once the cache was warm, cost about $0.042 each (allow $0.0417, deny $0.0421).
- **The person's plugins, agents and skills.** With no flag the init event listed 20 plugins, 17 agents, 142 skills and 180 commands. Under `--setting-sources project` and `--restricted` it listed 6 plugins, 6 agents, 20 skills and 56 commands, the same set in both. That set is kept by every row that logged in (`--bare` listed five of the six), and comes from a source none of these flags controls (built in, or managed). None of its hooks fired.
- **Auto-memory.** The init event's `memory_paths.auto` is present with no flag and under `--setting-sources project`, and absent under `--restricted`. The folders here were empty, so nothing was in it, but in a real folder it holds the person's notes for that folder.

## Fresh versus resumed (step 5c)

Each run used `--restricted`, the permission server and `--output-format json`, all in one temp folder holding a synthetic `notes.txt` of about 15 KB generated from fixed words. They ran in order, one after another:

1. "summarise notes.txt"
2. "list three questions it leaves open" as a fresh run, given the summary in its prompt
3. the same follow-up as `claude -p --resume <session id>`

| Run | `duration_ms` | `total_cost_usd` as printed | Cost of this run alone | Input tokens: new, cache written, cache read | Output tokens |
|---|---|---|---|---|---|
| First ("summarise notes.txt") | 8,197 | 0.1093136 | 0.1093136 | 4, 11,096, 30,548 | 721 |
| Fresh follow-up | **3,659** | 0.0447122 | **0.0447122** | 2, 4,465, 13,221 | 317 |
| Resumed follow-up | **4,191** | 0.125421 | **0.0161074** | 4, 626, 24,317 | 311 |

- **`--resume` works with `-p` and `--restricted`.** The resumed run kept the same session id, ended with `is_error` false, and answered from the earlier turn.
- **A resumed run prints the session's running total.** Its `total_cost_usd` includes the first run: 0.1093136 + 0.0161074 = 0.125421. Its own cost, 0.0161074, is that difference. It also matches its own token counts at the list prices the result line names. Its `duration_ms` is its own.
- **Resumed against fresh:** 115% of the time and 36% of the money. One sample each, in the order above, so the cache state favoured the later runs.

## What this means for the plan

- **Task 12 can build the endpoint as planned:** a loopback HTTP MCP server, no stdio relay, named through a `0600` JSON file given to `--mcp-config`.
- **Its replies are exactly the two fixtures.** A deny must carry `message`.
- **Its `Origin` and `Host` checks match what the program sends:** no `Origin`, and `Host` `127.0.0.1:<port>`.
- **`CLAUDE_ISOLATION_FLAGS` is `["--restricted"]`.** That rules out commands in acting tasks unless `--tools` is tested and added.
- **Task 6 reads the fresh-versus-resumed numbers above for the 70% rule.**
- **ADR 0003 and threat model row 10** are for the product owner and Task 6.

## Fixtures

Under `apps/lobby/test/fixtures/claude-code/`, scrubbed by the Part A rule, with every key and type kept:

- `permission-request.json`: the `approve` arguments from the allow case. `input` values scrubbed, `tool_use_id` kept.
- `permission-reply-allow.json`, `permission-reply-deny.json`: the whole tool result as sent, unchanged.
- `stream-edit-allowed.ndjson`, `stream-edit-denied.ndjson`: stdout of the allow and deny cases. Scrubbed:
  - prompt, assistant and thinking text;
  - tool input and tool result text;
  - the working folder and temp paths;
  - the credential expiry time;
  - the account's rate-limit strings (`rate_limit_info`), with its numbers kept;
  - every element of the init event's command, agent, skill, plugin and output-style lists.

  `session_id` is pinned to `00000000-0000-4000-8000-000000000001`. Message, tool-use and request ids are kept, so the request fixture still matches the stream.
