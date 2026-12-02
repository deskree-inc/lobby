# Experiment 8 kit: Lobby's tools in the person's own harness

Throwaway. Nothing here is imported by `apps/lobby`, and nothing here uses a package. The result is in [docs/experiments/08-agent-tools.md](../../docs/experiments/08-agent-tools.md).

- `server.mjs`: a hand-written MCP server on Node's own `http`, on `127.0.0.1` only, with a random secret in its path and one tool, `lobby_ping`, which returns the time. It refuses any other path (404), a `Host` that is not its own address or any `Origin` (403), and anything but `POST` (405). Each request's method, its JSON-RPC method and the headers of interest are appended to `captured/requests.jsonl` (git-ignored). The secret and the path are never logged.
- `bridge.sh`: the "command" form. The harness starts it as a stdio server. It reads the address from the file `address` beside it (mode 0600) and relays each line to the server with `curl`. The address reaches `curl` through a `/dev/fd` pipe (`-K`), never a command line. When the server is down it answers each request with a JSON-RPC error at once.

- `bridge2.sh`: the second bridge. It answers `initialize` and `tools/list` itself, ignores notifications, answers other methods with -32601, and relays only `tools/call`, re-reading `address` at each call. When Lobby is unreachable it returns a tool result with `isError: true` and the text `Lobby is not running or not reachable`, so the harness keeps the server connected. It needs only `/bin/bash`, `sed`, `awk`, `cat`, `printf` and `curl`. Set it up with `node server.mjs setup <folder> command2`. `server.mjs serve` also takes `--port <n>`, which rewrites the address file with a new port.

Neither half touches any harness file. The only configuration they write is a project-scope `.mcp.json` inside a temp folder you make.

## Terminal half

```bash
K="$PWD/experiments/08-agent-tools"           # from the repository root
T="$(mktemp -d)"
node "$K/server.mjs" setup "$T/addr" address  # .mcp.json holds {"type":"http","url":"http://127.0.0.1:<port>/<secret>/mcp"}
node "$K/server.mjs" setup "$T/cmd" command   # .mcp.json holds {"command":"<folder>/bridge.sh"}; the secret is only in address (0600)
node "$K/server.mjs" serve "$T/addr" &        # add --slow 6000 to hold each call, to read `ps` meanwhile

cd "$T/addr"
claude -p "Call the lobby_ping tool and reply with exactly what it returned." \
  --model haiku --output-format stream-json --verbose --permission-mode default \
  --allowedTools mcp__lobby__lobby_ping
```

Leave out `--allowedTools` to see the harness refuse the call for want of a permission. Stop the server to see the session start without it. For a server that starts after the session, run `claude -p --input-format stream-json ...`, send one user message, start the server, wait a few seconds and send a second. The runs in the result also started `claude` from a clean environment (`env -i HOME PATH USER`).

The `init` event of the output lists every MCP server the person has. Filter it down to `lobby` before saving or quoting anything, for example `jq -c 'select(.subtype=="init") | [.mcp_servers[] | select(.name=="lobby")]'`.

## Repeating the bridge2 runs

Make a folder with `node "$K/server.mjs" setup "$T/c2" command2`. Single turn, with the fixed prompt and the same `claude -p ... --allowedTools mcp__lobby__lobby_ping` line as above, started with `env -i HOME="$HOME" PATH="$PATH" USER="$USER"` in `$T/c2`:

1. Server up: `node "$K/server.mjs" serve "$T/c2" --slow 6000 &`, and read `ps -axww` while the call is held. Expect the bridge and `curl -K /dev/fd/..`, no secret.
2. Server down: do not start it. Expect `connected`, the tool listed, and the tool error.
3. Two turns, server late: start `claude -p --input-format stream-json --output-format stream-json --verbose ...` with stdin from a named pipe, write one user message (`{"type":"user","message":{"role":"user","content":"<prompt>"}}`), start the server 10 s (then 90 s) after the session started, and write the second message after that. Stop `claude` once two `result` events are in.
4. New port: server up for turn 1; after the first result stop it and run `serve "$T/c2" --port <free port>`, then send turn 2.

Kill the server and every `claude` you started (the two-turn ones do not exit by themselves) and remove `$T`. Count the secret in the output and in `.mcp.json`; expect 0.

## Desktop half (the product owner, about five minutes)

1. In a terminal, from the repository root:

   ```bash
   K="$PWD/experiments/08-agent-tools"; T="$(mktemp -d)"
   node "$K/server.mjs" setup "$T/cmd" command
   node "$K/server.mjs" serve "$T/cmd" &
   open "$T/cmd"; echo "$T/cmd"
   ```

2. In the Claude desktop app, start a new local Claude Code session in that folder (the printed path). If it asks whether to use the project's MCP server `lobby`, say yes and note that it asked.
3. Type: `Call the lobby_ping tool and reply with exactly what it returned.` Note whether `lobby_ping` was offered, whether a permission prompt appeared before the call, and what came back (a time such as `lobby_ping: 2026-…Z`).
4. Optional, one minute each: stop the server (`kill %1`), start a new session in the same folder and ask again; note what the session says. Then start the server again, wait ten seconds, and ask once more in that same session.
5. Optional: repeat steps 1 to 3 with `addr` and `address` in place of `cmd` and `command`, in a new temp folder.
6. Say what you saw. `captured/requests.jsonl` shows each request that reached the server (with the command form the `User-Agent` is the bridge's `curl`); nothing in it is private.

Delete the temp folder afterwards (`rm -rf "$T"`).
