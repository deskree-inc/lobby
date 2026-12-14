Result: RECORDED

# What Claude Code prints while it writes a message

**Question:** `claude -p --output-format stream-json` prints a message once it is finished. Does `--include-partial-messages` print its text as it is written, and can the pieces be told apart by message?

**Answer:** yes to both.

Run on 2026-12-14 by the writer, with Claude Code 2.1.332 on macOS. The kit is in [experiments/12-partial-messages](../../experiments/12-partial-messages/README.md). ADR [0060](../adr/0060-a-microapp-hears-a-tasks-text-as-it-is-written.md) rests on it.

## How it was run

One read-only run in a new temp folder that held one made-up file, with the flags Lobby's connector passes for a read-only task and `--include-partial-messages` added, less `--strict-mcp-config`, `--model` and `--session-id`: the program's own MCP servers were loaded and its default model ran. The prompt asked for a sentence, a read of the file with the Read tool, and a sentence on what it says, so the run has two messages with a tool call between them.

## What it printed

35 lines. With the lines Lobby does not read left out:

| Line | What it carries |
| --- | --- |
| `stream_event`, `message_start` | The new message's `id` |
| `stream_event`, `content_block_start` | The block's index and type: `text` or `tool_use` |
| `stream_event`, `content_block_delta`, `text_delta` | A piece of the block's text; two pieces for each sentence here |
| `assistant` | The finished block, with the message's `id` and the whole text: the line printed without the flag |
| `stream_event`, `content_block_delta`, `input_json_delta` | A piece of a tool's input, as JSON text |
| `stream_event`, `content_block_stop`, `message_delta`, `message_stop` | Ends |
| `user` | The tool's result |

- The pieces of a block's text, joined, are exactly the text of its `assistant` line.
- A block's `assistant` line comes after its last piece and before its `content_block_stop`.
- A message with a text block and a tool call prints one `assistant` line for each, both with the same message `id`.
- The second message, after the tool's result, begins with its own `message_start` and a new `id`.
- Every `stream_event` line carries `parent_tool_use_id`, `null` in this run: no subagent ran.

## How evenly the pieces come

A second prompt asked for the same read and then about 200 words, and each line was timed as it arrived, once for each model name the program takes.

| Model | The sentence before the read | The 200 words after it |
| --- | --- | --- |
| `haiku` | 2 pieces, 0.3s apart | 108 pieces over 2.3s |
| `sonnet` | 2 pieces, 0.2s apart | 94 pieces within 0.01s, 3.7s after the message began |
| `opus` | 2 pieces, 0.4s apart | 91 pieces within 0.01s, 4.9s after the message began |

With `sonnet` and `opus` a long message is printed in one go: its `message_start` comes early, then nothing until every piece of the text arrives together. `--effort low`, which left the thinking block out, did not change it. So with those models a page gets what the agent says before each tool call as it happens, and the answer whole, a few seconds after it began. Nothing Lobby passes to the program changes that.

## What was not run

A message with thinking, and a task whose subagent writes text. A subagent cannot start in a task Lobby launches, since `--tools` leaves out the tool that starts one; Lobby's connector still keys the message being written by `parent_tool_use_id`, and reads only `text_delta`, so neither should mix into the task's own text, but neither was seen.

## The fixture

`apps/lobby/test/fixtures/claude-code/stream-partial.ndjson` is this run with only the fields the connector reads, the session id replaced, and every path and tool input scrubbed. The text is kept: it is about the made-up file.
