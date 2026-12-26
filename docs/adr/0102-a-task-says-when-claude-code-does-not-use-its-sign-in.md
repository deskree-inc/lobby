# 0102. A task says when Claude Code is signed in but does not use it

- **Status:** Accepted, with the pull request that adds it
- **Date:** 2026-12-26
- **Decided by:** the product owner asked on 2026-12-26, in chat, to test this risk first. How Lobby tells the two cases apart and the words are the writer's calls, open to correction.
- **Amends:** [0066](0066-a-failed-task-says-why-in-lobbys-words.md) (a tenth sentence)

## Context

Lobby starts Claude Code with `claude -p` (ADR 0003). Its documentation says that `--bare` "will become the default for `-p` in a future release" (code.claude.com/docs/en/headless, read on 2026-12-26). In bare mode Claude Code never reads a plan's sign-in, a Console sign-in or `CLAUDE_CODE_OAUTH_TOKEN`. Neither the documentation nor the changelog up to 2.1.358 gives a date, a flag or a setting that keeps today's behaviour: `--no-bare` and `--bare=false` are refused as unknown options, and `CLAUDE_CODE_SIMPLE=0` does not undo `--bare`.

Lobby's own connector was run on 2026-12-26 with Claude Code 2.1.358 on Linux, as it is and with `--bare` added, against a stand-in for Anthropic's service and with made-up credentials:

| What Lobby relies on | Today | In bare mode |
|---|---|---|
| The person's plan sign-in | Used | **Not used.** The task ends with "Not logged in · Please run /login", and nothing is sent |
| `ANTHROPIC_API_KEY` in the environment | Used | Used |
| `--restricted`: reads, edits and links out of the task's folders | Refused | Refused |
| `--add-dir` folders | Reached | Reached |
| The approval tool, for edits, commands and Lobby's tools | Asked, and a no is kept | The same |
| A read-only task's edits, and commands that need a yes | Denied | Denied |
| The person's and the project's hooks, allow rules, MCP servers and `CLAUDE.md` | Kept out | Kept out |
| `--resume`, `--effort`, `--model`, the text as it is written | Work | Work |
| The tools named in `--tools` | All six | **Bash, Read and Edit only.** Glob, Grep and Write are missing although named |

So the change would end every microapp's task for a person on a plan, and would loosen no protection. Lobby's isolation rests on `--restricted` and the approval tool, not on hooks.

Today the page would then say "Claude Code is not signed in. Run claude in a terminal and type /login", which the person has done already.

Outside Lobby's tasks: a `claude -p` that a person or a script starts would no longer run Lobby's hooks or reach its tools, so Lobby would not show it. Sessions in a terminal are not part of the announced change.

## Decision

- **When a task finds no sign-in, Lobby asks Claude Code whether it has one.** It runs `claude auth status` and looks only at the exit code, 0 for yes and 1 for no, as Claude Code documents it. The output names the person's account, so it goes nowhere: Lobby gives the program no pipe to write to. It runs only after a task ended with "Not logged in", never before a task, and in the person's home folder, so no project's settings are read.
- **If it has one, the task ends with its own sentence:** "Claude Code is signed in, but it does not use that sign-in for tasks Lobby starts. Check for a Lobby update, or pick another agent under Settings, Agents, then try again." The connector's word for it is `login-unused`.
- **An opt-in live test says when the change has come.** `claude-code-login.live.test.ts` runs the installed Claude Code against a stand-in with a made-up sign-in. It spends nothing and needs no account.
- **Lobby passes no flag to keep today's behaviour, because none exists.** It does not guess one: an unknown flag would end every task today.

## Alternatives considered

- **Read the sign-in and pass it on,** or offer a sign-in in Lobby. Not allowed by the vendor's terms or by this project's own rule.
- **Ask for an API key in Lobby.** Lobby holds no key. A person who sets `ANTHROPIC_API_KEY` in their shell already has it used, today and in bare mode, and is billed for it apart from their plan.
- **Set `CLAUDE_CODE_SIMPLE=0`.** It changes nothing today and nobody has said that it will. An undocumented switch that seems to help is worse than a clear message.
- **Tell bare mode by the tools missing from the stream's first line.** It needs no second program, but rests on a detail of today's bare mode, where the exit code asks the question itself.

## Consequences

- The switch itself is not solved. A person on a plan loses app tasks on Claude Code when it comes, unless Claude Code offers a way to keep the sign-in and Lobby then passes it. Their other agents go on working.
- The new sentence is right for one case that exists today: a person whose key comes from `apiKeyHelper` in their own settings. `--restricted` leaves those settings out, so the task finds no sign-in although Claude Code has one.
- **Not shown:** a real plan's sign-in, the macOS Keychain, Windows, and the future release itself, whose default may differ from today's `--bare`.

## Revisit when

- The live test's first test fails, or Claude Code's changelog names `--bare` and `-p` together: pass whatever keeps the sign-in, if there is one, and check that Glob, Grep and Write are still given.
- The vendor says in writing which sign-in another program's `claude -p` may use.
