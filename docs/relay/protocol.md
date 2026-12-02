# The wire between Lobby and a relay

Wire version 1. This is what a Lobby and a relay say to each other while a session is shared: the host's Lobby, each guest's Lobby, and the relay between them. The relay forwards sealed bytes and keeps nothing (decision records [0026](../adr/0026-how-a-shared-session-is-carried.md) and [0027](../adr/0027-the-relay-its-limits-and-its-tls.md)). Lobby's side is `apps/lobby/src/main/sessions/wire.ts`; the relay's is under `relay/`. Both are tested against the recorded exchanges in `relay/fixtures/`.

## Connections and frames

Each participant holds one WebSocket connection to the relay address the person set, for one session. There are two kinds of frame:

- A **control message** is one JSON text frame.
- A **data message** is one binary frame.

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

`reliable` and `fast` mean nothing to the relay: it forwards or drops both the same way. The kind matters only to the two Lobbys (Tasks 80 and 88).

## Messages a client sends

- `{"t":"open","v":1,"session":…,"token":…,"accessKey":…}`: the host opens a session. `session` is the session id, 32 lower-case hex characters chosen by the host's Lobby. `token` is 32 lower-case hex characters the client chose for resume. `accessKey` is a non-empty string, sent only when the relay asks for one, and only on `open`. Answered with `opened`.
- `{"t":"join","v":1,"session":…,"token":…}`: a guest joins the session it was invited to, with a token of its own choosing. Answered with `joined`.
- `{"t":"resume","v":1,"session":…,"token":…}`: a client whose connection was lost takes its place back with the token it chose in its `open` or `join`. Answered with `resumed`.
- `{"t":"drop","participant":…}`: the host removes a guest. The host only.
- `{"t":"leave"}`: the sender leaves the session for good.
- `{"t":"ping"}`: keeps the connection from being silent. Answered with `pong`.

`v` is the wire version. A relay that speaks version 1 refuses any other with `version`.

## Messages the relay sends

- `{"t":"opened","you":0,"limits":{"maxMessageBytes":…,"bytesPerSecond":…}}`: to the host, after `open`. The host is always participant 0.
- `{"t":"joined","you":…,"limits":{…}}`: to a guest, after `join`, with the guest's number.
- `{"t":"resumed","you":…,"limits":{…}}`: after `resume`, with the number the participant already had.
- `{"t":"arrived","participant":…}`: to the host, when a new guest is placed by `join`. Not sent on a resume.
- `{"t":"left","participant":…}`: to the host, whenever a guest's place is gone: after its `leave`, after the host's `drop`, after 30 seconds away without a resume, after a refusal closed its connection, or after it was closed for silence.
- `{"t":"ended","reason":…}`: to a guest, followed at once by the relay closing that connection. `reason` is one of:
  - `host-left`: the session ended because the host sent `leave`, the host's place is gone, or the host's connection was closed by a refusal or for silence;
  - `dropped`: the host dropped this guest;
  - `idle`: this connection was silent for the idle time. The relay sends it to the silent connection itself, host or guest, before closing it. When the silent connection is the host's, every guest gets `ended` `host-left`.
- `{"t":"refused","code":…}`: the relay refuses what the connection sent. See [Refusals](#refusals).
- `{"t":"pong"}`: the answer to `ping`.

`limits` tells each Lobby the relay's message size and rate, so it can keep itself under them. `maxMessageBytes` and `bytesPerSecond` are integers of at least 1.

## Participants

The host is participant 0. Each guest that joins gets the next unused number: 1, 2, and so on. Numbers are not reused within a session, so a guest that joins after guest 1 left is still 2. A participant that resumes keeps its number.

## Data routing

The participant field always names the other end:

- In a frame a client sends, it names the **receiver**. The host names the one guest the frame is for. There is no frame for everyone, because each guest's copy is sealed for that guest alone (Task 80). A guest's data always goes to the host, so a guest writes `0`, and the relay ignores whatever number a guest wrote.
- In a frame the relay forwards, it names the **sender**. A guest's frame reaches the host with that guest's number, and the host's frame reaches the guest with `0`.

The relay rewrites bytes 1 to 4 and nothing else. So for any frame a client receives, the participant field says who sent it.

The relay never keeps a frame. A frame whose receiver is away (its connection lost and not yet resumed) or not in the session is dropped, and the two Lobbys make up for it between themselves (Task 88). A host's frame naming `0` or a participant not in the session is dropped, and the connection stays open.

## Resume

A connection that is lost without `leave` keeps its place for 30 seconds. Frames sent to it meanwhile are dropped.

`resume` with that session and the token the participant chose in its `open` or `join` puts the new connection in the old place, keeps its number, and gets `resumed` with the limits. If the old connection still looks open to the relay, the relay closes it and the new one takes the place.

A wrong token, an unknown session, or a place that is already gone gets `no-session`. A wrong token is treated like an unknown session, so a resume never reveals whether a session exists.

When the 30 seconds pass without a resume, the place is gone: for a guest the host gets `left`, and for the host the session ends and every guest gets `ended` `host-left`.

The client chooses its own resume token, so the relay needs no source of random numbers.

## Leave and drop

- `leave` from a guest: the relay closes that connection, its place is gone, and the host gets `left`.
- `leave` from the host: the relay ends the session at once, sends every guest `ended` `host-left`, and closes all of the session's connections. The relay sends nothing back to the host.
- `drop` from the host for a current guest: that guest gets `ended` `dropped` and is closed, and its place is gone, so it cannot resume. The host gets `left`. A `drop` that names no current guest is ignored.
- `drop` from a guest is refused with `not-host`.

## Refusals

| Code | Sent when |
|---|---|
| `no-session` | `join` or `resume` names a session the relay does not hold, or `resume` comes with a token that matches no place still kept. |
| `session-full` | `join` when the session already holds the relay's participants-per-session count, the host included. |
| `address-limit` | `open` when the sender's address already holds its sessions-per-address count of sessions, or the first message on a connection beyond the address's connections-per-address count. |
| `access-key` | `open` when the relay has an access key and the message's `accessKey` is missing or wrong. Both get the same refusal. `join` and `resume` never need one. |
| `too-large` | any frame, text or binary, whose whole length, header included, is over `maxMessageBytes`. |
| `too-fast` | a connection sends more than `bytesPerSecond` bytes within one second, counting every frame it sends. |
| `version` | `open`, `join` or `resume` with `v` other than `1`. |
| `not-host` | `drop` from a guest. |

After a refusal, `refused` is always the last frame on that connection, and the relay closes the connection right after it. If the connection held a place, the place is gone at once, with no 30-second wait: for a guest the host gets `left`, and for the host every guest gets `ended` `host-left`.

## Closed without a refusal

The relay closes the connection without a word when it receives something that is not in this specification:

- text that is not a valid client message;
- `open` or `join` with a malformed `session` or `token`;
- `open` naming a session the relay already holds;
- a second `open`, `join` or `resume` on a connection that already holds a place;
- a data frame, `drop` or `leave` before the connection holds a place;
- a binary frame shorter than 5 bytes or with an unknown kind byte.

Lobby, for its part, closes the connection on any frame from the relay that is not in this specification (Task 86).

## The limits

The limits are settings of the relay. The defaults come from decision record 0027:

| Setting | Default |
|---|---|
| `sessionsPerAddress` | 5 |
| `connectionsPerAddress` | 20 |
| `participantsPerSession` | 16 |
| `maxMessageBytes` | 65536 (64 KB) |
| `bytesPerSecond` | 1048576 (1 MB) |
| `idleSeconds` | 60 |
| `accessKey` | none |

Task 83 adds how they are counted and read.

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
