# 0108. Every agent is told a task's folders, and every agent's messages are numbered

- **Status:** Accepted
- **Date:** 2026-12-29
- **Decided by:** the writer. The product owner asked, 2026-12-29, in chat, for the microapps to work with every agent and not only Claude Code. How Lobby does its part is a writer's call, open to correction.
- **Amends:** [0060](0060-a-microapp-hears-a-tasks-text-as-it-is-written.md) (a message without an id gets a number too), [0082](0082-agents-are-found-on-windows-and-looked-for-again.md) (which programs are started, not only found), [0086](0086-lobby-tasks-run-on-every-connected-agent.md) (what a task's folders mean on Codex, OpenCode, Grok Build and Antigravity)

## Context

A microapp asks for a task and doesn't say, or learn, which agent runs it. Three things made the answer depend on it all the same.

- **Folders.** A task's folders reach Claude Code as `--add-dir`, and Claude Code tells its model about them. The other agents are given the folders as access only: Codex's sandbox, OpenCode's rules and Antigravity's session. None of Codex, OpenCode and Grok Build says anything of them to its model. A microapp can't say it either, since it learns a picked folder's name and never its path. So an app that asks its agent to read the folder the person picked got "there is no such folder".
- **Message numbers.** `lobby.d.ts` and the guide promise that each piece of text carries its message's number, and that the highest is the answer. Lobby took the number from the message's id. Grok Build's recorded messages have no id, so its text came with no number: an app could not tell the answer from what was said on the way, and one app never saw an answer.
- **Programs on Windows.** Settings called OpenCode connected when npm had installed it, and OpenCode's own site gives that command, but a task looked only for an `.exe` on the PATH and npm puts a `.cmd` there. Claude Code from npm had the same fault: 0106 found its program for `claude mcp` and not for a task. Grok Build's installer uses a folder that an app opened from Start may not have on its PATH.

## Decision

- **Lobby says which folders a task was given,** in a few lines before the first prompt of the session, to every agent but Claude Code, which says it itself. Each path is in quotes, on one line, with "(to read, not to change)" where that is so. A follow-up doesn't repeat it. A task with no folder gets nothing added.
- **Text without a message id is numbered by Lobby.** What an agent writes until its next tool call is one message, and what it writes after that call is the next.
- **On Windows a task also looks for its program** inside npm's package for OpenCode (`opencode-ai\bin\opencode.exe`) and Claude Code (as 0106 does), and in `%USERPROFILE%\.grok\bin` for Grok Build. Still no `.cmd` is ever started (0070).

## Alternatives considered

- **Give the microapp the folder's path,** to put in its prompt. Not chosen: an app doesn't learn where the person keeps things (0094), and every app would have to do it.
- **Work in the granted folder.** Not chosen: a task's own folder is the microapp's, and an app may have five.
- **Leave the number out and have each app cope.** The apps in Community now do, for people on an older Lobby. An app that shows only the answer can't.

## Consequences

- An agent can repeat a path it was told in its answer, which the page reads. Claude Code already could. Threat-model row 100 says so.
- An agent that writes two messages with no tool call between them and gives no ids has them counted as one.
- A task on Grok Build is now told of its folders and could already read any folder (0083).
- Old Cursor on Windows has only `agent.cmd`, so a task on it still can't start.

## What was run

On Linux: codex-cli 0.180.0 and opencode 1.19.6, each on a stand-in model on the loopback address. Both were told of a granted folder and read a file in it. Codex's is in `codex-antigravity.live.test.ts`, opt-in. Grok Build's numbering runs against its recorded messages. **Not run:** Grok Build and Antigravity themselves, any agent with a real account, and any of it on Windows, where only the looking for programs is tested, with made-up folders.

## Revisit when

An agent tells its model of the folders it was given, or Grok Build gives its messages ids.
