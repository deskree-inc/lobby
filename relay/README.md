# The relay

`lobby-relay` is the server between Lobbys in a shared session. It holds sessions in memory and forwards each data frame by its five-byte header, without looking at the sealed bytes after it. What it says and does is [the wire](../docs/relay/protocol.md); the recordings in `fixtures/` are its tests.

To run one for yourself or your team, start with [running a relay of your own](../docs/relay/deploy.md): `deploy/relay.sh` does it with one command. This page is about the program itself.

## Run it

```bash
cargo run --release
```

It listens for plain WebSocket on `LOBBY_RELAY_LISTEN`, by default `127.0.0.1:8787`, on any path. Give an address with port `0` to have the system pick a port; the start line names the one it got.

### With `wss://`

```bash
LOBBY_RELAY_CERT=fullchain.pem LOBBY_RELAY_KEY=privkey.pem cargo run --release
```

With both `LOBBY_RELAY_CERT` and `LOBBY_RELAY_KEY` set it serves `wss://` only, on the same port: every connection does a TLS handshake first, and a plain `ws://` client is refused. With neither set it serves plain WebSocket, for a relay behind something else that ends TLS. Lobby connects only to `wss://`.

Send the relay `SIGHUP` (`kill -HUP <pid>`) after renewing the certificate: it reads both files again, new connections get the new certificate, and open sessions go on untouched. If either file cannot be used, it keeps the certificate it has and says why. Without a certificate, `SIGHUP` stops it as it stops any program.

Its limits are set by these variables. How each is counted is in [the wire's limits](../docs/relay/protocol.md#the-limits).

| Variable | Default | What it does |
|---|---|---|
| `LOBBY_RELAY_SESSIONS_PER_ADDRESS` | 5 | Sessions one network address may hold open at once |
| `LOBBY_RELAY_CONNECTIONS_PER_ADDRESS` | 20 | Connections one address may hold at once, its places that are away included |
| `LOBBY_RELAY_PARTICIPANTS_PER_SESSION` | 16 | Places in one session, the host's included |
| `LOBBY_RELAY_MAX_MESSAGE_BYTES` | 65536 | The longest message, from 1024 to 1048576 |
| `LOBBY_RELAY_BYTES_PER_SECOND` | 1048576 | One connection's rate |
| `LOBBY_RELAY_IDLE_SECONDS` | 60 | How long a connection with a place may send nothing before it is closed |
| `LOBBY_RELAY_ACCESS_KEY` | none | When set, a session can be opened only with this key. Joining needs no key. Use a long random key: nothing limits how often an address may guess |
| `LOBBY_RELAY_TRUST_FORWARDED` | unset | `1` counts each connection toward the last address of its `X-Forwarded-For` header. Set it only for a relay behind something that sets that header; otherwise anyone can claim any address |
| `LOBBY_RELAY_CERT` | none | A PEM file of the relay's certificate followed by its chain. Set with `LOBBY_RELAY_KEY` for `wss://` only |
| `LOBBY_RELAY_KEY` | none | A PEM file holding the certificate's private key (PKCS#8, PKCS#1 or SEC1) |

The relay stops at start, with one line saying which variable is wrong, when a value is not one of these: a number that is not a whole number of at least 1, a message size outside 1024 to 1048576, an access key that is set but empty, or `LOBBY_RELAY_TRUST_FORWARDED` set to anything but `1`. It stops the same way when only one of `LOBBY_RELAY_CERT` and `LOBBY_RELAY_KEY` is set, or a file they name cannot be read or used; the line names the variable, never the path.

## Check it

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

The tests start their own relays on `127.0.0.1`, on ports the system picks, and contact nothing else. `cargo test` needs `openssl` on `PATH`: the TLS tests make their own certificates with it in a temp folder.

One test is left out of a plain `cargo test`: `a_recorded_exchange_plays_back_exactly_against_a_running_relay` plays `fixtures/data.json` against a relay that is already running, such as the container, and then has the host leave, so it can be run again at once. Give it the relay's `ws://` address in `RELAY_UNDER_TEST`; without it the test fails and says so.

```bash
RELAY_UNDER_TEST=ws://127.0.0.1:8787/ cargo test --test fixtures -- --ignored
```

## Load test

```bash
cargo run --release --bin load -- --connections N --sessions S --seconds T
cargo run --release --bin load -- --handshake-flood --seconds T
```

The first runs a relay in a process of its own on `127.0.0.1`, with 2 worker threads and the per-address limits lifted, opens `S` sessions with `N` connections between them, has each guest send a small `fast` frame ten times a second for `T` seconds, and prints the connections held, the messages lost, the delay from guest to host and the relay's peak memory. The second floods a `wss://` relay with TLS handshakes for `T` seconds and prints the handshakes a second, the relay's processor use, and the delay of 8 sessions already open, before and during the flood. It makes its certificate with `openssl` in a temp folder and removes it at the end.

Every connection is a file to both processes, so raise the open-file limit for the shell first, for that shell only: `ulimit -n 20000` for 10,000 connections. The measured results are in [relay-load.md](../docs/experiments/relay-load.md).

## What it logs

Everything goes to standard error, and nothing is written to disk:

- `lobby-relay listening on <address>` when it starts, `lobby-relay listening on <address> for wss://` when it starts with a certificate, or one line saying why it could not;
- `lobby-relay: certificate reloaded` after a `SIGHUP` whose files it could use, or `lobby-relay: kept the certificate in use: <reason>` after one whose files it could not;
- `time=<unix seconds> session opened participants=1` when a session opens;
- `time=<unix seconds> session ended participants=<n>` when it ends, where `<n>` counts everyone who ever held a place in it, the host included.

No line carries a session id, a token or any frame's bytes.

## The container

[`Dockerfile`](Dockerfile) builds an image that holds one file, the statically linked `lobby-relay` program, and runs it as user `65532:65532`, listening on `0.0.0.0:8787`. It leaves the `load` program out. [`deploy/`](deploy) runs it behind Caddy with one command ([the guide](../docs/relay/deploy.md)), and [by-hand.md](../docs/relay/by-hand.md) is every step on its own.

To check a change to it, from the repository root:

```bash
docker build -t lobby-relay relay/
docker run --rm -p 127.0.0.1:8787:8787 lobby-relay
```

Then, from `relay/`, with the container running, this must pass:

```bash
RELAY_UNDER_TEST=ws://127.0.0.1:8787/ cargo test --test fixtures -- --ignored
```

And this must show `65532:65532` and a size under 20,000,000 bytes:

```bash
docker image inspect lobby-relay --format '{{.Config.User}} {{.Size}}'
```

[`relay-image.yml`](../.github/workflows/relay-image.yml) makes the same checks on GitHub, on Intel and Arm. It runs only when someone starts it, and publishes the image only when they tick Publish ([ADR 0099](../docs/adr/0099-a-relay-of-ones-own-with-one-command.md)). Nothing is published yet.
