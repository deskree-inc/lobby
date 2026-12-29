# 0060. A microapp hears a task's text as it is written, and which message each piece is part of

- **Status:** Accepted, amended by [0066](0066-a-failed-task-says-why-in-lobbys-words.md) (a failed task's reason), and by [0108](0108-every-agent-is-told-its-folders-and-numbers-its-messages.md) (a message without an id gets a number too)
- **Date:** 2026-12-14
- **Decided by:** the product owner, 2026-12-14, in chat, asked for the Architecture map microapp's chat: an answer should come in as the agent writes it, and the page needs both what the agent says on the way and its final answer. The form it takes is a writer's call, marked below.

## Context

A microapp's agent task is one turn on Claude Code, and the microapp hears its text and its end ([ADR 0022](0022-a-microapps-acting-tasks-start-on-the-grant-given-at-import.md)). Lobby started `claude -p --output-format stream-json`, which prints each message only once it is finished, so a page waited through the whole read and then got the answer in one piece. A task that uses tools writes several messages: a line before it looks, a line on what it found, then the answer. The microapp got each of those as text with nothing between them, so a page could not tell the answer from what was said on the way, and joined them into one run of words.

[Experiment 12](../experiments/12-partial-messages.md) recorded what the installed program prints with `--include-partial-messages`: a `stream_event` line as each message begins, carrying the message's id, one for each piece of its text, and then the same `assistant` line as before with the whole text.

## Decision

- **Lobby starts Claude Code with `--include-partial-messages`** and passes each piece of text on as it arrives. A message whose text came in pieces is not sent again when its finished line arrives; a message that came with no pieces is sent whole, as before.
- **Each piece of text says which message it is part of.** A `text` event carries `message`, a number: 0 for the first message of the task to begin, 1 for the next. Every piece of one message carries the same number. The microapp's `onEvent` gets it as `{ type: "text", text, message }`.
- **Nothing else is new.** A microapp still hears no tool's name, no tool's input or result, no error and no permission ask. The pieces of a tool's input and of the agent's thinking that the program prints are passed over where the line is read.
- *Writer's call:* **a number, not a word for "this is the answer".** Lobby cannot know a message is the last until the task ends. A page takes the highest number it has seen as the answer so far.
- *Writer's call:* **the number counts every message the stream names,** so numbers may skip should the stream ever name one that holds no text for the task (a subagent's, were one able to start; under Lobby's `--tools` none can). A page should compare them, not count them.
- *Writer's call:* **`message` is optional in the type.** The other harnesses' connector does not set it: no microapp task runs there. A microapp written for this Lobby that runs in an earlier one gets text without it and should treat all of it as one message.

## Alternatives considered

- **Tell the microapp when a tool is used,** so it can show a line for each step. Not chosen: ADR 0022 keeps a tool's name from the microapp, and the count of messages already says where the agent stopped to look. It can be added later without changing this.
- **Have the page reveal a finished answer slowly.** Built first in the Architecture map, on 2026-12-14, and not enough: the wait before the first word is the same, and what was said on the way is still run into the answer.
- **Send only the last message.** Not chosen: the product owner asked for both.

## Consequences

- A microapp that joins every `text` it gets shows the same words as before, in many small events and not a few large ones. One that draws on each event should draw at most once a frame.
- A microapp can now tell how many times its task stopped to use a tool before answering, from the numbers. It could already tell roughly, from the gaps between pieces of text.
- Every frame of the microapp gets each event, so a task's text is now many messages between the main process and each frame. Each is a few words.
- How evenly the pieces come is the program's and the model's doing, not Lobby's. Experiment 12 timed it: with `haiku` a long message came in 108 pieces over 2.3 seconds; with `sonnet` and `opus` every piece of a long message came at once, a few seconds after the message began. What the agent says before each tool call comes as it happens with all three.
- A Claude Code older than the one that prints partial messages would refuse the flag. Lobby already needs 2.1.302 or later, which has it.

## Revisit when

- A microapp needs to show each step a task takes, not only its words.
- A harness other than Claude Code runs a microapp's task.
