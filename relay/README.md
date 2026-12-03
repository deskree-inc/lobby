# The relay

`lobby-relay` is the server between Lobbys in a shared session. It holds sessions in memory and forwards each data frame by its five-byte header, without looking at the sealed bytes after it. What it says and does is [the wire](../docs/relay/protocol.md); the recordings in `fixtures/` are its tests.

## Run it

```bash
cargo run --release
```

It listens for plain WebSocket on `LOBBY_RELAY_LISTEN`, by default `127.0.0.1:8787`, on any path. Give an address with port `0` to have the system pick a port; the start line names the one it got.

## Check it

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

The tests start their own relays on `127.0.0.1`, on ports the system picks, and contact nothing else.

## What it logs

Everything goes to standard error, and nothing is written to disk:

- `lobby-relay listening on <address>` when it starts, or one line saying why it could not;
- `time=<unix seconds> session opened participants=1` when a session opens;
- `time=<unix seconds> session ended participants=<n>` when it ends, where `<n>` counts everyone who ever held a place in it, the host included.

No line carries a session id, a token or any frame's bytes.

## Not built yet

- The rest of the limits and the access key (Task 83). `maxMessageBytes` is already enforced by the socket: a larger message closes its sender's connection with no `too-large` refusal, and its place is gone at once. The rate, the counts per address and per session, the refusals that go with them, and the idle close are not built yet.
- The container and the guide to deploying it (Task 84).
- TLS (Task 109). Until then the relay speaks plain WebSocket only.
