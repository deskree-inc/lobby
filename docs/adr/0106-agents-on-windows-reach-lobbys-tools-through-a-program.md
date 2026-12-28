# 0106. Agents on Windows reach Lobby's tools through a small program

- **Status:** Accepted
- **Date:** 2026-12-28
- **Decided by:** the product owner, 2026-12-28, in chat: asked for agents on Windows to use Lobby's app tools, as they do on macOS and Linux. That the bridge there is a program of Lobby's own, and how it is kept, are the writer's calls, open to correction.
- **Amends:** [0070](0070-lobby-runs-and-ships-on-windows-and-linux.md) (the MCP bridge under "Not built" is built), [0081](0081-the-lobby-connector-is-switched-on-from-settings.md) and [0084](0084-every-connected-agent-can-use-lobbys-tools.md) (the five switches work on Windows). All three said Windows needs a bridge of its own, so none is reversed.
- **Builds on:** [0095](0095-one-mouse-and-keyboard-for-several-computers.md) (a native program built with each package)

## Context

Under "Agents that can use Lobby's tools", each agent is given one MCP server: a command it starts, which speaks MCP on its standard input and output and passes each call to Lobby. That command is `lobby-bridge.sh`, a bash script that uses `awk` and `curl`. Windows has none of these to count on, so Lobby gave no agent an installer there and each switch said it can't connect yet. No microapp's tools reached any agent session on Windows.

The entry an agent keeps has to go on working after Lobby updates itself, start with whatever the agent uses to start it (a Node library, Rust, Go), hold nothing secret, and stay open as long as the session does, once for each session.

## Decision

- **On Windows the bridge is `lobby-bridge.exe`,** about 300 lines of C++ in `apps/lobby/native/bridge` with no library but Windows' own. It does what the script does, by the same rules: it answers `initialize`, `ping` and `tools/list` itself, passes `tools/call` to Lobby at the address in `connector-address`, read at each call, and answers "Lobby is not running or not reachable" when that fails. The tests of the script run on it too, on Windows.
- **Lobby copies it into its own folder,** `%APPDATA%\Lobby`, when a switch is turned on and at each start while one is on. The folder an installed Lobby runs from changes at each update (0079), and this path doesn't, so an agent's entry stays right. A copy that a session is running is renamed out of the way, and deleted once that session is over. When the copy can't be replaced, because a virus scanner holds it for instance, the one in place goes on being used. When there is none at all, nothing listens, and the switch says why.
- **The tool list is a file beside it,** `lobby-bridge-tools.json`, written whenever the script would be rewritten. The program itself changes only with Lobby.
- **The entry is that one path, with no arguments,** as on the other systems. So the five installers are the same code everywhere.
- **It is stricter than the script in two places.** It calls only `http://127.0.0.1:<port>/mcp/<64 hex characters>`, whatever the address file holds, and it takes only a plain 200 with one whole JSON object for an answer, where `curl` also takes a redirect's own text. It uses no proxy, follows no redirect and sends no cookie or sign-in.
- **It has no console,** so no window opens when a desktop app starts it, and Task Manager calls it "Lobby's tools for your agents".
- **Claude Code is looked for a little further on Windows:** where its own installer puts it, which leaves the PATH to the person, and inside npm's package, whose `.cmd` shim Lobby never starts (0070). Codex already was.

## Alternatives considered

- **A PowerShell script,** as the hook forwarder is (0070). That one runs for a second at a time. A bridge stays open for the whole session: PowerShell takes tens of megabytes for each, can take seconds to start, opens a console window under some desktop apps, and is refused where a company's policy allows only signed scripts.
- **A `.cmd` file that starts Lobby's own executable as Node,** as the `lobby` command does (0100). It needs `cmd.exe` in between, which reads arguments as a command line, shows a console window under some desktop apps, and is what an agent ends when it closes a server, which can leave Lobby's process behind. It would also show a `Lobby.exe` for every session.
- **Lobby's executable named in the entry itself.** Its path changes at each update, and Lobby's start runs no harness program to correct it (0081).
- **Giving each agent the address over HTTP, with no bridge.** The entry would hold the secret and the port, and a session that starts while Lobby is closed would not get the tools back (experiment 8).

## Consequences

- An agent session on Windows gets the board's commands and the tools of every app whose "Share tools with your agents" switch is on. On all three systems only sessions on the same computer do. An agent running inside WSL is another system, and doesn't.
- Every Windows package holds one more program. It is not signed, like the rest of the Windows build (0070), so a security program may ask about it. A computer that runs only signed programs would refuse Lobby itself first.
- Building Lobby on Windows runs `build:bridge`, with the Visual Studio tools that `build:desk` already needs. In a Lobby run from source without it, a switch can't be turned on, and says that the program is missing.
- Removing Lobby from Windows leaves its folder, the bridge and the agents' entries, as deleting the app does on macOS. Turn the switches off first; otherwise an agent goes on listing the tools, and a call says that Lobby is not running.
- Threat-model rows 48, 49, 50 and 105.

## What was run

On GitHub's Windows Server 2025: the bridge's tests, a tool that answers after 95 seconds and a copy replaced while a session runs it among them; and a packaged Lobby whose Grok Build, OpenCode and Antigravity switches were pressed in Settings, each entry then started as the agent would and used to read the board, and turned off again.

Not run on Windows: any agent's own program, so neither what Claude Code and Codex do with the entry their own commands write, nor what any of the five does when it starts it. `agent-tools.live.test.ts` does that for Claude Code, Codex and OpenCode on a stand-in model, when someone starts it. It has run with Claude Code 2.1.358 on Linux.

## Revisit when

- The Windows build is signed: sign this program too.
- An agent can take a server whose address and secret it reads from a file.
