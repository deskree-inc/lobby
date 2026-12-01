Result: PENDING (desktop half)
Terminal: PASS
Desktop: PENDING (desktop half)
Form: command
Config file: ~/.claude.json, top-level key `mcpServers` (user scope; seen connected only in a temp `CLAUDE_CONFIG_DIR`, the logged-in call ran from a project `.mcp.json` under `mcpServers`)
Added by: the harness's own command

# Experiment 8: Lobby's tools in the person's own harness (terminal half)

**Question (widget board design 6.12):** can a Claude Code session that the person starts themselves, not one Lobby launches with `--mcp-config`, load a small loopback MCP server from the person's configuration, list its tools and call one, and which form of the entry works and leaks least?

**Answer, terminal half:** yes. A session started in a folder whose configuration names the kit's server listed `mcp__lobby__lobby_ping`, called it through the harness's permission system and got the time back, in both forms. The **command** form leaks least: the harness's file, `claude mcp list` and the harness's backups hold only the bridge's path, and the secret stays in a 0600 file Lobby owns. Neither form recovered when Lobby started more than about ten seconds after the session; a bridge that re-reads the address on every call is also the only form that can follow Lobby to a new port. The desktop half (Task 21 Step 4) has not been run; line 1 waits for it.

Run on 2026-12-01 with `claude` 2.1.333 (`claude --version` printed `2.1.333 (Claude Code)`), by the executor, unattended, with `--model haiku`. Kit: [`experiments/08-agent-tools/`](../../experiments/08-agent-tools/README.md). Every model run was `claude -p` in a new temp folder made with `mktemp -d`; runs 4 to 9 started from a clean environment (`env -i HOME PATH USER`).

No harness file was created, edited, moved or deleted by hand, and `claude mcp add`, `add-json` and `remove` were never run. The `-p` runs did make the harness write its own session records for the two temp folders under `~/.claude/projects/` (nine files); they were left in place. They hold the server's port but not its secret (counted: 0 occurrences of either secret).

## Step 1: the facts, from the documentation and the help

Sources: `claude --help`, `claude mcp --help`, `claude mcp add --help`, `claude mcp add-json --help`, `claude mcp remove --help`, and the pages `mcp`, `env-vars`, `authentication` and `permissions` under code.claude.com/docs/en, read on 2026-12-01.

**Where Claude Code reads MCP servers from**

| Source | File and key | Read by a session started in any folder? |
|---|---|---|
| Local scope (the default of `claude mcp add`) | `~/.claude.json`, `projects["<folder>"].mcpServers` | No, only in that folder |
| Project scope | `.mcp.json` at the project root, `mcpServers` | No, only in that project. An interactive session asks the person to approve each such server first; `claude -p` loads them without asking (docs, and seen) |
| User scope | `~/.claude.json`, top-level `mcpServers` | **Yes** |
| Plugin-provided servers | the plugin | Yes, where the plugin is on |
| claude.ai connectors | fetched from claude.ai | Yes, with a claude.ai login |
| Managed | `managed-mcp.json` or the `managedMcpServers` managed setting | Yes; an organisation's, not the person's |
| `--mcp-config` | the flag | Only that run (experiment 4) |

When one name is in several scopes, the whole entry from the highest one is used: local, then project, then user, then plugins, then connectors; managed servers rank above all (docs, "Scope hierarchy and precedence"). So Lobby's entry belongs at **user scope**, under a name the person is unlikely to have used elsewhere; a same-named local or project entry would hide it.

**`CLAUDE_CONFIG_DIR`.** The docs say it moves "all settings, session history, and plugins", and that on macOS the Keychain entry for the login is keyed to that directory. Seen: `CLAUDE_CONFIG_DIR=<temp> claude -p ...` printed `Not logged in · Please run /login` and created `<temp>/.claude.json`, so with the variable set the file is `$CLAUDE_CONFIG_DIR/.claude.json`, and **a temp configuration directory is not logged in.** It can still show configuration: entries written by hand under that file's top-level `mcpServers` were reported by `claude mcp get` as `Scope: User config (available in all your projects)`, and by `claude mcp list` as `✔ Connected` (address form, server up) and `✘ Failed to connect — -32000: Lobby is not running or not reachable` (command form, server down). A model session in a temp configuration needs the person to log in there, which this experiment did not do.

**Does Claude Code rewrite the file itself?** Yes.
- Docs: it records the person's `/mcp` toggles per project in `~/.claude.json`, deletes stored OAuth tokens there, and its own `add`/`remove` commands take a lock on the file (`CLAUDE_CODE_CONFIG_LOCK_WAIT_MS`).
- Seen: one start with a temp `CLAUDE_CONFIG_DIR` wrote a ten-key `.claude.json` and a copy of it, `backups/.claude.json.backup.<ms>` (mode 0600). The real `~/.claude.json` (mode 0600) took three different sizes during this work while nothing of this experiment wrote to it (other sessions were running). The real `~/.claude/backups/` holds five such rolling copies, all mode 0600. `claude mcp list` and `claude mcp get` left a hand-written `mcpServers` unchanged (empty `diff`).

**A command of its own.** Yes: `claude mcp add`, `claude mcp add-json <name> <json>` (the help says `-` reads the JSON from stdin), and `claude mcp remove <name>`, each with `-s local|user|project` (default `local`; `remove` without `-s` removes from whichever scope has it). Not run.

**A third form, from the docs only:** an HTTP entry with a `headersHelper`, a command Claude Code runs at each connection and whose printed JSON becomes request headers. For a user-scope server it runs without the folder-trust check. It would keep the secret out of the URL. Not tried.

**Where the docs and the program meet.** The docs say an HTTP server whose first connection fails is retried up to three times and then marked failed, and that a failed stdio server waits for the person to choose Reconnect in `/mcp`. Runs 7 to 9 agree with both.

## Steps 2 and 3: what was run

Fixed prompt: `Call the lobby_ping tool and reply with exactly what it returned.` Each single-turn run's `init` event, filtered to the `lobby` server, is in the git-ignored `captured/` folder of the kit.

| Run | Form | Server | Allow rule | `lobby` in `init` | Outcome |
|---|---|---|---|---|---|
| 1 | address | up | none, `--permission-mode default` | `connected`, tool listed | Refused twice: `Claude requested permissions to use mcp__lobby__lobby_ping, but you haven't granted it yet.`; both in `permission_denials` |
| 2 | address | up, call held 6 s | `--allowedTools mcp__lobby__lobby_ping` | `connected`, listed | Called once, time returned |
| 3 | command | up, call held 6 s | same | `connected`, listed | Called once, time returned |
| 4 | address, clean env | up | same | `connected`, listed | Called, time returned; 6.6 s wall |
| 5 | address, clean env | **down** | same | `failed`, not listed | No call; 8.9 s wall |
| 6 | command, clean env | **down** | same | `failed`, not listed | No call; 8.2 s wall |
| 7 | address, clean env, two turns | up about 10 s after the session started | same | turn 1 `failed`, turn 2 `connected` | Connected about 3 s after the server came up, before turn 2 was sent; turn 2 called it |
| 8 | command, clean env, two turns | up about 10 s after the session started | same | `failed` both turns | No call in either turn |
| 9 | address, clean env, two turns | up about 83 s after the session started | same | `failed` both turns | No call in either turn |

Runs 7 to 9 used `--input-format stream-json` to keep one session for two turns. The process did not exit after its input closed and was stopped once both results were in.

**What Claude Code sent** (from `captured/requests.jsonl`): `Host: 127.0.0.1:<port>`, no `Origin`, no `Authorization`, no cookie. It first posts `server/discover` (with `mcp-protocol-version: 2026-07-28`), and on the kit's HTTP 200 reply carrying JSON-RPC error -32601 goes on to `initialize`, `notifications/initialized`, a `GET` for an event stream (refused with 405, no harm), `tools/list` and `tools/call` with `mcp-protocol-version: 2025-11-25`. The kit sent no session id and none was needed. The `User-Agent` was `claude-code/2.1.333 (sdk-cli)` from a clean environment, and `claude-code/2.1.333 (claude-desktop, agent-sdk/…)` when `claude` was started from inside a desktop-app session's environment, so the agent string follows the environment and is no proof of which app is calling.

## The four questions of 6.12

1. **Does Claude Code load a server from the person's configuration and list Lobby's tools?** In the terminal, yes, from a project `.mcp.json` in a session started by `claude -p` with the person's own login and settings (runs 3 and 4). User scope, the one Lobby would use, was seen to load and connect only in a temp configuration directory that is not logged in; no model session used it. The desktop app: PENDING (desktop half). The desktop app's own sessions run a Claude Code it bundles (2.1.330 at the time), not the installed `claude` (2.1.333), so the desktop half tests a different build.
2. **Which form works and leaks least?** Both work. The **command** form leaks least (table below): the secret is in no file the harness owns, is not printed by `claude mcp list`, and cannot be copied into the harness's backups. On disk the address form is no worse protected at user scope (`~/.claude.json` is 0600, like the bridge's file), but the harness shows it on screen and copies it into its backups. The cost of the command form is a shell and a `curl` per request.
3. **What the person sees when Lobby is closed or starts late.** Below.
4. **Does a call wait for the harness's permission prompt?** It goes through the harness's permission system: with no allow rule, in `default` mode, `-p` refused the call with the message in run 1 and listed it under `permission_denials`; with `--allowedTools mcp__lobby__lobby_ping` it ran. The prompt an interactive session shows could not be seen from `-p`.

## What each form leaves readable

| | Address (`{"type":"http","url":"http://127.0.0.1:<port>/<secret>/mcp"}`) | Command (`{"command":"<folder>/bridge.sh"}`) |
|---|---|---|
| The harness's file | The secret, in the entry. At user scope that is `~/.claude.json` (0600) and, since the harness keeps rolling copies, `~/.claude/backups/.claude.json.backup.*` (0600) for a while after removal (the copies were seen; one holding the entry was not). In a project `.mcp.json` it was mode 0644. | Only the bridge's path. The secret is in `address` beside it, mode 0600. |
| `claude mcp list` / `get` | **Print the whole URL, secret included** (seen in the temp configuration). | Print the bridge's path. |
| The process list | Nothing: the secret was in no command line during a held call (counted with `ps -axww`). | Nothing: the bridge and `curl -K /dev/fd/…` showed, the secret did not. |
| The session's output and the harness's session records | The port, not the secret: 0 occurrences in the output of a failed run (5) and of a run that connected and called (7), and in the records the harness kept for both folders. The connection error names `http://127.0.0.1:<port>` without the path. | 0 occurrences. The error the model sees is the bridge's text, `Lobby is not running or not reachable`. |

## When Lobby is closed or starts late

- **Closed at the start.** The session starts and works; the `lobby` server is `failed` and its tool is absent. The model is told, when it looks for the tool, `these configured MCP servers failed to connect ... lobby (ECONNREFUSED): "TypeError dialing http://127.0.0.1:<port>…"` (address) or `lobby (-32000): "Lobby is not running or not reachable"` (command, the bridge's words), and the model told the person in plain words that the tool was not available. No wait for Lobby was seen: runs 5 and 6 took 8.9 s and 8.2 s against 6.6 s for a run that also made the call, one sample each, within the model's run-to-run spread.
- **Starts after the session.** Address form: a server up about 10 s after the session started was connected about 3 s later (run 7), which fits the documented first-connection retries; one up about 83 s after stayed `failed` for the session (run 9). Command form as built: stayed `failed` even at about 10 s (run 8), because the bridge answered `initialize` with an error and the harness does not restart a stdio server by itself. **So in practice, a session started while Lobby is closed has no Lobby tools until the person reconnects in `/mcp` or starts a new session,** in either form. A bridge that answers `initialize` and `tools/list` itself and relays only `tools/call` would stay `connected` and work once Lobby is up; not tried.
- **What an interactive session shows** (the `/mcp` list, any banner) could not be seen from `-p`.

## What this changes for the connector (Task 29)

- **Add the entry with the harness's own command, not by editing the file.** Claude Code rewrites `~/.claude.json` itself while sessions run and keeps backups of it; its own `add`/`remove` take a lock on it. `claude mcp add-json -s user lobby -` reads the entry from stdin; `claude mcp remove -s user lobby` takes it out. Neither was run. Task 29's installer tests (byte-for-byte keys, `.lobby-backup` beside the file, `LOBBY_CLAUDE_MCP_CONFIG`) assume Lobby edits the file and need re-planning around the command; a temp `CLAUDE_CONFIG_DIR` is the natural test seam, since the command writes `$CLAUDE_CONFIG_DIR/.claude.json`.
- **Use the command form, and make the bridge answer `initialize` and `tools/list` itself.** The entry then holds no secret and no port, the bridge re-reads Lobby's address file on every request, so Lobby can take a new port each start (or fail to get one) without the harness's file going stale, and an open session would pick Lobby up once it starts. The address form instead pins the port and secret in the harness's file: Lobby would need the same port every start, and a taken port leaves every session `failed`.
- **A requirement on Task 20:** Lobby's server must answer a method it does not know (Claude Code tries `server/discover` first) the way the kit did, with HTTP 200 and JSON-RPC error -32601, and must refuse `GET` without breaking the session (the kit's 405 did not). Only that reply shape was seen to work.

## Not verified

1. **User scope with a logged-in session.** The entry in the real `~/.claude.json` was never written (Task 21 Step 5 needs the product owner's go-ahead). The user-scope entry was seen only in a temp configuration directory that is not logged in, through `claude mcp list` and `get`; no model session used it.
2. **The desktop app**, all of it (Step 4), on its own bundled build.
3. **Interactive sessions:** the permission prompt itself, the project-server approval prompt, what `/mcp` shows for a failed server, and whether Reconnect there picks Lobby up.
4. A bridge that answers `initialize` and `tools/list` itself (the form recommended above), and the `headersHelper` form.
5. `claude mcp add-json -s user lobby -` from stdin and `claude mcp remove -s user lobby`: from the help only, never run.
6. Whether the harness's rolling backups of `~/.claude.json` would hold an address-form secret after removal: the backups were seen, one with the entry was not.
7. Timing: one sample per case; the absence of a startup stall is a reading of wall-clock times, not a measurement of MCP startup. The late-start boundary lies somewhere between about 10 s and about 83 s; it was not narrowed.
