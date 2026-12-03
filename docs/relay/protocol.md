# The wire between Lobby and a relay

Wire version 1. This is what a Lobby and a relay say to each other while a session is shared: the host's Lobby, each guest's Lobby, and the relay between them. The relay forwards sealed bytes and keeps nothing (decision records [0026](../adr/0026-how-a-shared-session-is-carried.md) and [0027](../adr/0027-the-relay-its-limits-and-its-tls.md)). Lobby's side is `apps/lobby/src/main/sessions/wire.ts`; the relay's is under `relay/`. Both are tested against the recorded exchanges in `relay/fixtures/`.

## Connections and frames

Each participant holds one WebSocket connection to the relay address the person set, for one session. There are two kinds of frame:

- A **control message** is one JSON text frame.
- A **data message** is one binary frame.

Given a certificate, the relay serves `wss://` only: every connection does a TLS handshake before the WebSocket upgrade, and a client that does not speak TLS, or does not trust the certificate, gets no WebSocket. Without one it serves plain `ws://`, for a relay behind something else that ends TLS. Lobby connects only to `wss://` (decision record 0027).

A connection that has not finished the TLS handshake and the WebSocket upgrade, the two together, within 10 seconds of its acceptance is dropped.

### Control text

A control message is written in one canonical form, so the same message is always the same text:

- compact JSON, with no whitespace anywhere;
- the keys in the order this document lists them, `t` first;
- every number an integer;
- an optional field that is not set is left out, never written as `null`.

`t` names the message. The two directions share no tag: a message the relay sends is never one a client sends.

Nothing but `ping` may be sent on a connection before `open`, `join` or `resume` has given it a place in a session.

### Data frames

| Bytes | Holds |
|---|---|
| 0 | the kind: `1` reliable, `2` fast |
| 1 to 4 | a participant, as an unsigned 32-bit big-endian integer |
| 5 onwards | the sealed bytes, possibly none |

The relay reads the first five bytes and never looks past them. The sealed bytes are sealed by one Lobby for one other (Task 80), and the relay cannot read them.

`reliable` and `fast` mean nothing to the relay's routing: it forwards both the same way, and drops both the same way when the receiver is away or not in the session. The one difference is a receiver whose queue is full (see [A receiver that does not read](#a-receiver-that-does-not-read)). Otherwise the kind matters only to the two Lobbys (Tasks 80 and 88).

### A receiver that does not read

The relay keeps a bounded queue of frames waiting for each connection, and a full queue never closes the host.

- **Toward the host,** each guest has its own allowance: at most 64 of its frames and 1 MB (1,048,576 bytes, counting each whole frame, header included) waiting at once. A guest's frame over its own allowance is dropped if it is `fast`, and closes that guest if it is `reliable`, so no guest is ever closed for what another guest sent.
- **A guest's place stays taken until the host has been sent its `left`.** When a guest leaves for good (its `leave`, the host's `drop`, a close by the relay, or the end of its 30 seconds away) while the host is connected, its place is gone at once for every other purpose: it has no connection, cannot be resumed, and its token matches nothing. But it stays taken until both of these hold: its `left` no longer waits in the host's queue (the host's connection has taken it off to write it, or it could not be queued), and none of that guest's data waits there either. `left` waits behind all of that guest's data, so normally both hold together; if `left` could not be queued, the place goes when the host's connection takes that guest's last frame. If the host's queue is thrown away first (its connection is lost, closed, or replaced by a resume), every such place goes with it. If the host is away when the guest leaves, the place goes at once.
- **Toward a guest,** its queue holds at most 256 frames or 4 MB (4,194,304 bytes), of which data may fill 224 frames or 4,190,208 bytes, so control messages keep room. Past that, a `fast` frame for that guest is dropped, and a `reliable` frame or a control message for it closes that guest.
- Control messages for the host are dropped once 256 of them wait unread, and the host is kept. Only these can wait there:
  - `arrived` and `left`, one each per guest that joins and leaves;
  - at most one `pong`;
  - `opened` or `resumed`, the first frame on the host's connection.

  `refused` is always the last frame and closes the connection anyway. So only joins and leaves can fill the 256, and the participants-per-session count holds them: a held place counts as taken, so at most two such frames per place can wait, with one `pong` and the first frame, and with the default of 16 places the 256 cannot fill. A relay set to more than 127 places per session can fill it against a host that does not read, and a dropped `arrived` or `left` then leaves the host's list of participants wrong. A place whose `left` was dropped is still held until its data has been written.
- WebSocket Ping frames are answered by the WebSocket layer, within a write buffer of at most 128 KiB plus one largest message plus 4 KiB per connection. Past that, one answer waits and the rest are not sent. These frames count toward the connection's rate (see [The limits](#the-limits)).
- A guest closed for a full queue gets no frame, and its place is gone at once, so the host gets `left`. A guest that is away keeps its place for its 30 seconds, whatever other guests send.

## Messages a client sends

- `{"t":"open","v":1,"session":…,"token":…,"accessKey":…}`: the host opens a session. `session` is the session id, 32 lower-case hex characters chosen by the host's Lobby. `token` is 32 lower-case hex characters the client chose for resume. `accessKey` is a non-empty string, sent only when the relay asks for one, and only on `open`. A relay with no access key ignores any `accessKey`; a relay with one treats an empty one as wrong. Answered with `opened`.
- `{"t":"join","v":1,"session":…,"token":…}`: a guest joins the session it was invited to, with a token of its own choosing. Answered with `joined`.
- `{"t":"resume","v":1,"session":…,"token":…}`: a client whose connection was lost takes its place back with the token it chose in its `open` or `join`. Answered with `resumed`.
- `{"t":"drop","participant":…}`: the host removes a guest. The host only. `participant` is an integer from 0 to 4294967295.
- `{"t":"leave"}`: the sender leaves the session for good.
- `{"t":"ping"}`: keeps the connection from being silent. Answered with `pong`. At most one `pong` waits for a connection at a time: a `ping` that arrives while one is still waiting gets no second one.

`v` is the wire version. A relay that speaks version 1 refuses any other with `version`.

The resume `token` is a secret. It is 128 bits from a cryptographic random source, chosen by the client, one per place, never put in an invitation and never logged. The relay keeps it only to match a `resume`, and compares it in constant time.

## Messages the relay sends

- `{"t":"opened","you":0,"limits":{"maxMessageBytes":…,"bytesPerSecond":…}}`: to the host, after `open`. The host is always participant 0.
- `{"t":"joined","you":…,"limits":{…}}`: to a guest, after `join`, with the guest's number.
- `{"t":"resumed","you":…,"limits":{…}}`: after `resume`, with the number the participant already had.
- `{"t":"arrived","participant":…}`: to the host, when a new guest is placed by `join`. Not sent on a resume.
- `{"t":"left","participant":…}`: to the host, whenever a guest's place is gone: after its `leave`, after the host's `drop`, after 30 seconds away without a resume, after a refusal closed its connection, after the relay closed its connection for anything not in this specification or for a full queue, or after it was closed for silence.
- `{"t":"ended","reason":…}`: to a guest, followed at once by the relay closing that connection. `reason` is one of:
  - `host-left`: the session ended because the host sent `leave`, the host's place is gone, or the host's connection was closed by a refusal, for anything not in this specification, or for silence;
  - `dropped`: the host dropped this guest;
  - `idle`: this connection was silent for the idle time. The relay sends it to the silent connection itself, host or guest, before closing it. When the silent connection is the host's, every guest gets `ended` `host-left`.
- `{"t":"refused","code":…}`: the relay refuses what the connection sent. See [Refusals](#refusals).
- `{"t":"pong"}`: the answer to `ping`.

`limits` tells each Lobby the relay's message size and rate, so it can keep itself under them. `maxMessageBytes` and `bytesPerSecond` are integers of at least 1.

## Participants

The host is participant 0. Each guest that joins gets the next unused number: 1, 2, and so on. Numbers are not reused within a session, so a guest that joins after guest 1 left is still 2. Guest numbers run up to 4294967295, and a session that has handed out the last one refuses the next `join` with `session-full`. A participant that resumes keeps its number.

## Data routing

The participant field always names the other end:

- In a frame a client sends, it names the **receiver**. The host names the one guest the frame is for. There is no frame for everyone, because each guest's copy is sealed for that guest alone (Task 80). A guest's data always goes to the host, so a guest writes `0`, and the relay ignores whatever number a guest wrote.
- In a frame the relay forwards, it names the **sender**. A guest's frame reaches the host with that guest's number, and the host's frame reaches the guest with `0`.

The relay rewrites bytes 1 to 4 and nothing else. So for any frame a client receives, the participant field says who sent it.

The relay never keeps a frame. A frame whose receiver is away (its connection lost and not yet resumed) or not in the session is dropped, and the two Lobbys make up for it between themselves (Task 88). A host's frame naming `0` or a participant not in the session is dropped, and the connection stays open.

## Resume

Only a connection that ends by itself without `leave` keeps its place for 30 seconds: a WebSocket close from the client, the end of the stream, or a read error. A connection the relay closes itself, after a refusal, for anything not in this specification or for a full queue, loses its place at once. Frames sent to a place that is away are dropped.

`resume` with that session and the token the participant chose in its `open` or `join` puts the new connection in the old place, keeps its number, and gets `resumed` with the limits. If the old connection still looks open to the relay, the relay closes it with no frame and the new one takes the place. The host is sent nothing on a resume.

A `resume` that is not well formed is closed without a word (see [Closed without a refusal](#closed-without-a-refusal)). A well-formed one with a wrong token, for an unknown session, or for a place that is already gone gets `no-session`. A wrong token is treated like an unknown session, so a resume never reveals whether a session exists.

When the 30 seconds pass without a resume, the place is gone: for a guest the host gets `left`, and for the host the session ends and every guest gets `ended` `host-left`.

The client chooses its own resume token, so the relay needs no source of random numbers.

## Leave and drop

- `leave` from a guest: the relay closes that connection, its place is gone, and the host gets `left`.
- `leave` from the host: the relay ends the session at once, sends every guest `ended` `host-left`, and closes all of the session's connections. The relay sends nothing back to the host.
- `drop` from the host for a current guest: that guest gets `ended` `dropped` and is closed, and its place is gone, so it cannot resume. The host gets `left`. A `drop` that names no current guest is ignored: one naming `0`, a number never handed out, or a place already gone.
- `drop` from a guest is refused with `not-host`.

## Refusals

| Code | Sent when |
|---|---|
| `no-session` | `join` or `resume` names a session the relay does not hold, or `resume` comes with a token that matches no place still kept. |
| `session-full` | `join` when the session already holds the relay's participants-per-session count, the host included, counting a place held until the host has been sent its `left`; or when the session has handed out every participant number, up to 4294967295. |
| `address-limit` | `open` when the sender's address already holds its sessions-per-address count of sessions; `join` when the sender's address has had 10 joins answered in the last 10 seconds; or the first message on a connection beyond the address's connections-per-address count. |
| `access-key` | `open` when the relay has an access key and the message's `accessKey` is missing, empty or wrong. Each gets the same refusal. `join` and `resume` never need one. |
| `too-large` | any frame, text or binary, whose whole length, header included, is over `maxMessageBytes`. |
| `too-fast` | a frame larger than what is left of the connection's rate bucket, which holds `bytesPerSecond` bytes and refills continuously, counting every frame it sends with its WebSocket header. |
| `version` | `open`, `join` or `resume` with `v` other than the integer `1`. It is checked first, whatever else the message holds or lacks: `"1"` and `1.0` are not `1`. A message with no `v` is not well formed, and is closed without a refusal. |
| `not-host` | `drop` from a guest. |

After a refusal, `refused` is always the last frame on that connection, and the relay closes the connection right after it. If the connection held a place, the place is gone at once, with no 30-second wait: for a guest the host gets `left`, and for the host every guest gets `ended` `host-left`.

## Closed without a refusal

The relay closes the connection without a word when it receives something that is not in this specification:

- text that is not a valid client message, after the `v` check;
- `open`, `join` or `resume` with a malformed `session` or `token`, after the `v` check;
- a `resume` that is not well formed;
- a `drop` whose `participant` is not an integer from 0 to 4294967295;
- `open` naming a session the relay already holds;
- `join` with a token already held in that session, by a place that is connected or away;
- a second `open`, `join` or `resume` on a connection that already holds a place;
- a data frame, `drop` or `leave` before the connection holds a place;
- a binary frame shorter than 5 bytes or with an unknown kind byte;
- a text frame longer than 4,096 bytes, which the relay does not parse.

A valid client message is a JSON object with exactly the keys this document lists for its `t`, each once, with the right types: strings, `session` and `token` of 32 lower-case hex characters, and integers. Key order and whitespace are not checked. A duplicate key, an unknown key, `null`, a number that is not an integer, or a wrong type makes it not valid.

Such a close frees the connection's place at once, as after a refusal: for a guest the host gets `left`, and for the host every guest gets `ended` `host-left`.

Lobby, for its part, closes the connection on any frame from the relay that is not in this specification (Task 86).

## The limits

The limits are settings of the relay. The defaults come from decision record 0027:

| Setting | Variable | Default |
|---|---|---|
| `sessionsPerAddress` | `LOBBY_RELAY_SESSIONS_PER_ADDRESS` | 5 |
| `connectionsPerAddress` | `LOBBY_RELAY_CONNECTIONS_PER_ADDRESS` | 20 |
| `participantsPerSession` | `LOBBY_RELAY_PARTICIPANTS_PER_SESSION` | 16 |
| `maxMessageBytes` | `LOBBY_RELAY_MAX_MESSAGE_BYTES` | 65536 (64 KB) |
| `bytesPerSecond` | `LOBBY_RELAY_BYTES_PER_SECOND` | 1048576 (1 MB) |
| `idleSeconds` | `LOBBY_RELAY_IDLE_SECONDS` | 60 |
| `accessKey` | `LOBBY_RELAY_ACCESS_KEY` | none |
| | `LOBBY_RELAY_TRUST_FORWARDED` | unset: the header is ignored |

The relay reads each variable when it starts; one that is unset takes the default. It stops at start, with one line that names the variable and never its value, when `LOBBY_RELAY_MAX_MESSAGE_BYTES` is not a whole number from 1,024 to 1,048,576; when another number is not a whole number of at least 1, or for the first three is over 4294967295; when `LOBBY_RELAY_ACCESS_KEY` is set but empty; when `LOBBY_RELAY_TRUST_FORWARDED` is set to anything but `1`; or when any of them is not valid Unicode.

### The certificate

| Variable | What it names |
|---|---|
| `LOBBY_RELAY_CERT` | A PEM file of one or more certificates: the relay's own first, then the chain in order |
| `LOBBY_RELAY_KEY` | A PEM file whose first private key (PKCS#8, PKCS#1 or SEC1) is the first certificate's key |

With both set the relay serves `wss://` only; with neither, plain `ws://`. It stops at start, with one line that names the variable at fault and never its value or a file's contents, when only one of the two is set, when a file cannot be read, when the certificate file holds no PEM certificate or the key file no PEM private key, or when the two cannot be used together (that line names both). It reads both files again on `SIGHUP`: when both are usable, new connections get the new certificate and open ones go on untouched; otherwise it keeps the certificate in use and says why in one line.

### How they are counted

- **The address.** The caps per address count the connection's own network address. An IPv4 address counts as itself, an IPv6 address by its first 64 bits, and an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) as its IPv4 address. With `LOBBY_RELAY_TRUST_FORWARDED=1`, for a relay behind something that sets `X-Forwarded-For`, the address is the last comma-separated entry of the last such header in the upgrade request, trimmed, when it is an IP address, and the connection's own address otherwise. Unset, the header is ignored.
- **Sessions per address.** A session counts toward the address of the connection that opened it for as long as it exists, the host's 30 seconds away included. An `open` from an address that already holds that many gets `address-limit`.
- **Connections per address.** An address's count is its open connections, each from the moment its WebSocket upgrade is done, plus its places that are away, each counted toward the address of the connection that last held it for its 30 seconds. A resumed place counts once, through its new connection. A connection accepted while its address already holds that many gets `address-limit` on its first message, `ping` included, unless an earlier refusal applies. A `resume` that takes back a place away from the same address is let through: its count moves to the new connection, so the address holds no more than before.
- **A connection with no place** has 10 seconds from its acceptance to be given one by `open`, `join` or `resume`. A `ping` is answered meanwhile but does not extend the time. When it runs out, the connection is closed with no frame.
- **Joins per address.** One address may have 10 `join`s answered `joined` within any 10 seconds; the next `join` gets `address-limit`. A refused `join` counts nothing. This is not a setting.
- **Participants per session.** A `join` to a session that already holds that many places gets `session-full`. Every place counts: the host's, those away, and those gone but held until the host has been sent their `left`.
- **Message size.** A frame, text or binary, longer than `maxMessageBytes` is refused before it is read: the sender gets `refused` `too-large` and is closed.
- **Rate.** Each connection has a bucket that starts full, holds `bytesPerSecond` bytes, and refills continuously at `bytesPerSecond` a second. Every frame the connection sends takes its whole length, its WebSocket header included (2 bytes, the extended length and the 4-byte mask, so an empty frame still takes 6): text, binary with its five-byte header, and WebSocket Ping and Pong frames. A frame larger than what the bucket holds is not acted on: the connection gets `refused` `too-fast` and is closed.
- **Silence.** A connection that holds a place and sends no frame for `idleSeconds` is sent `ended` `idle` and closed. Any frame restarts the count, `{"t":"ping"}` included.
- **The access key** is checked on `open` only, compared in constant time, and never logged or sent. With a key set, an `open` whose `accessKey` is missing, empty or different gets `access-key`, the same frame in each case. With none, any `accessKey` is ignored, an empty one included.
- **The refusal order.** When several refusals apply to one message, the first of these is sent: `version`, `access-key`, `no-session`, `address-limit`, `session-full`, `too-large`, `too-fast`. A message that is not valid is closed without a word, whatever else applies.

After any of these refusals, or a close for silence, the connection's place is gone at once.

## The recorded exchanges

Each file in `relay/fixtures/` is one exchange, written for the test, never captured from a real session. Every session id, token, access key and sealed payload in them is invented, and a payload is a few arbitrary bytes, not real sealed output.

```json
{ "name": "…", "relay": { … }, "steps": [ … ] }
```

A step is one of:

- `{ "from": "host" | "guest", "n"?: number, "text": string }`: a control frame that client sends;
- `{ "from": "host" | "guest", "n"?: number, "hex": string }`: a data frame that client sends;
- `{ "from": "relay", "to": "host" | "guest", "n"?: number, "text" | "hex": string }`: a frame the relay sends to that client;
- `{ "from": "host" | "guest", "n"?: number, "close": true }`: that client's connection is lost without `leave`;
- `{ "from": "relay", "to": "host" | "guest", "n"?: number, "close": true }`: the relay closes that client's connection.

`n` says which host or which guest a step is about, counting from 1 in the order they first appear in the file; left out, it means 1. A guest that resumes keeps its `n`. After a `close` step for a client, that client's next step is sent on a new connection.

`relay`, when present, holds the settings the exchange is played under, named as in [The limits](#the-limits). A setting left out takes its default.

`text` is the frame's exact text in canonical form. `hex` is the frame's exact bytes as lower-case hex with no spaces.

Every client sits on one address, `127.0.0.1`. The order of the steps is binding for each connection: the frames one connection sends and receives come in the order the file lists them. Frames to different connections may arrive in either order. No step depends on a clock: no exchange waits out the resume time or the idle time, or relies on timing within a second.
