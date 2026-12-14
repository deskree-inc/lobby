# Stage 4, Shared Sessions and the Relay: Implementation Plan

> **Reviewed by the product owner on 2026-12-02.** They asked for this plan ahead of experiment 5 (direct connections), which is still owed, and answered every question the draft asked; the answers are below under "Decisions". Nine of them differ from what the planner suggested, and the tasks were changed to match. Direct connections are built without waiting for the experiment (decision 15).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a microapp open a session that other people join: a small relay that only connects people, a session encrypted with a key that travels only in the invitation, the microapp's `host.js` running on the host's machine, an invitation a person pastes into Lobby, a microapp that travels to a guest who lacks it, direct connections with the relay as the fallback, and a generated real-time game that proves all of it.

**Architecture:** Two programs and one written contract. The relay is a Rust server that forwards sealed bytes between the people in a session and keeps nothing. Lobby's side lives in the main process: a relay client on Node's own `WebSocket`, a sealing layer on the engine's own `crypto.subtle`, and a session service that owns each session's state. A microapp never touches the network for a session: its page and its `host.js` talk to the session service through the library, and the main process decides who each call comes from, as everywhere else. `host.js` runs in a page of its own that nobody sees, held to the same sandbox as the microapp's page. Direct connections need a peer connection, which only a page has, so Lobby keeps one page of its own for them that only ever sees sealed bytes. The wire between Lobby and the relay is a written specification with recorded messages, and both sides are tested against the same recordings.

**Tech Stack:** As the stage 3 plan for Lobby: Electron 45.5.0 (its main process runs Node 24.22.3, which has `WebSocket` and `crypto.subtle` built in), electron-vite 6.0.0, Vite 8.3.8, TypeScript 7.0.2, Vitest 5.1.2, fast-check 4.11.0, Playwright 1.65.1, pnpm 10. **No runtime package in Lobby** (ADR 0020). For the relay: Rust 1.92.0 (the toolchain on the build machine, pinned in `relay/rust-toolchain.toml`) with `tokio` 1.54.1, `tokio-tungstenite` 0.30.0, `futures-util` 0.3.34, `serde` 1.0.229 and `serde_json` 1.0.154, as the registry listed them on 2026-12-02, and Docker for the container. TLS inside the relay (decision 13) adds `tokio-rustls` 0.26.6. The product owner approved these crates with this plan (decisions 12 and 13).

**Spec:** `docs/superpowers/specs/2026-11-25-lobby-design.md` sections 6.8, 6.9, 6.11, 8 item 4, 9 and 11, and decision records 0005, 0006, 0008, 0017 and 0020. Builds on the stage 3 plan (`2026-12-02-stage-3-microapp-platform.md`), whose names it uses and never redefines. Checked on 2026-12-02 against `main` after Tasks 62, 63 and 74 merged: `microapps/importer.ts` (`Importer`, `Staged`, `stageFolder`, `stageGit`), `microapps/installed.ts` (`Source`, `InstalledRecord`, `manifestDigest`), `microapps/manifest.ts` (`later.sharedSessions`), `microapps/words.ts` (`laterWords`), `microapps/check.ts` (`shared-sessions-later`), `host/background.ts` (`createBackgroundPages`), `host/callers.ts` (`handleFor`, `Caller`), `host/network-guard.ts` (`networkGuard`, `isGlobalUnicast`), `host/scheme.ts` (`SCHEME`, `policyFor`) and `shared/library.ts` are real, with the names used below.

## Which tasks have a page

"Page" means a page of Lobby's own. A colleague owns their layout: every task with a page waits for the colleague's mockup of the stage 4 pages (Task 99), approved by the product owner. A microapp's own page, and the page nobody sees that runs `host.js`, are not pages of Lobby's.

| Task | Title | Page | Waits for (unmerged) |
|---|---|---|---|
| 78 | Records for shared sessions | No | The review of this plan |
| 79 | The wire: its specification and recorded messages | No | Task 78 |
| 80 | Sealing a session's messages | No | Task 79 |
| 81 | The invitation | No | Tasks 79 and 80 |
| 82 | The relay: sessions in memory | No | Task 79 |
| 83 | The relay's limits and the access key | No | Task 82 |
| 84 | The relay's container and the guide to deploying it | No | Task 109 |
| 85 | The relay's load test | No | Task 83 |
| 86 | Lobby's relay client | No | Task 79 |
| 87 | Shared sessions as a permission | No | Task 78 |
| 88 | The session service | No | Tasks 80, 81, 86 and 87 |
| 89 | Running `host.js` | No | Task 88 |
| 90 | Session calls in the library | No | Task 89 |
| 91 | Saying so when sessions meet acting work | No | Task 90 |
| 92 | A guest without the microapp | No | Task 88 |
| 93 | Channels for sessions | No | Tasks 89 and 92 |
| 94 | What a microapp's own peer connection can reach | No | Task 78 |
| 95 | Two Lobbys and a relay on one machine | No | Tasks 82, 90, 91, 92 and 93 |
| 96 | The page that holds direct connections | No (a page of Lobby's that nobody sees) | Task 88 |
| 97 | Direct first, the relay as the fallback | No | Task 96 |
| 98 | Direct connections on one machine, and eight players | No | Tasks 95 and 97 |
| 99 | The mockup of the stage 4 pages | The mockup itself | The colleague, and the product owner's approval |
| 100 | Session settings | Yes | Tasks 93 and 99 |
| 101 | Joining with an invitation | Yes | Tasks 93, 99 and 108, and stage 3's import review page (its Task 64) |
| 102 | Inviting, and who is here | Yes | Tasks 93 and 99 |
| 103 | The guide's chapter on shared sessions | No | Task 90 |
| 104 | The proof game, generated from the guide alone | No, a microapp's own page | Tasks 95 and 103 |
| 105 | A relay of the product owner's own, and a game across two networks | No | Tasks 84, 101, 102 and 104 |
| 106 | The main relay | No | Tasks 84 and 85 |
| 107 | Security review and the stage check | No | Every other task of this plan |
| 108 | Invitation links | No | Task 93 |
| 109 | TLS in the relay | No | Task 83 |
| 110 | A WebSocket client that bounds what it reads | No | Task 86 |

Tasks 78 to 98, 108 and 109 need no page: they can run now that this plan is reviewed. Tasks 100 to 102 wait for the mockup.

## Global Constraints

Everything in the stage 3 plan's Global Constraints holds. The ones this stage adds or leans on:

- **No runtime package in Lobby** (ADR 0020). The relay client uses Node's own `WebSocket`, sealing uses `crypto.subtle`, and a peer connection is the engine's own `RTCPeerConnection`. A package for any of them needs a decision record first.
- **Lobby contacts a relay only when the person opens or joins a session, or clicks Check again in settings** (ADR 0017, amended by ADR 0031): never at start and never in the background. The check sends one ping and nothing else (Task 115, threat-model row 73). *Changed 2026-12-07: this line used to end "never to check that it is there"; the product owner kept the Check again row in ADR 0031.*
- **No test contacts an outside host.** Relay tests bind `127.0.0.1` on a port the system picks. Lobby's tests reach only a relay the test itself started on loopback, or a scripted socket. No test uses a public address-discovery service: every test sets that setting empty, whatever its default.
- **A session's key never leaves the invitation and the two ends.** It is never sent to a relay, never written to a log, never put in an error, and never handed to a microapp's page or its `host.js`.
- **The relay never sees inside a message.** It reads the frame's header and forwards the rest. It writes no message to disk and logs no payload.
- **The relay is `#![forbid(unsafe_code)]`**, builds with no warnings under `cargo clippy -- -D warnings`, and is formatted with `cargo fmt`.
- **No check treats any microapp specially**, and a session gives a microapp, and its `host.js`, nothing its switches do not (decision 5).
- **Other people's words are data.** Anything that arrives from another participant reaches an agent only as `data` in a read-only task (rule 9 of the threat model).
- **Nothing private in anything committed**, as before. A recorded message is made by a test, never captured from a real session.
- **Branch.** Each task on a branch of its own, merged into `main` through a pull request (the product owner, 2026-12-02).

## Decisions

The product owner answered each question of the draft on 2026-12-02. Where an answer is not what the planner suggested, the line says so.

1. **The main relay has no operator yet, so Lobby ships with no default relay.** Sessions work only with a relay address the person typed into settings. Task 106 sets a default once the product owner names who runs it, where, and on what terms. Decided by: the product owner (the planner's suggestion).
2. **The relay's limits, per network address:** 5 open sessions, 20 connections, 16 participants in one session, 64 KB for one message, 1 MB a second for one connection, and a connection closed after 60 seconds of silence. The relay tells each Lobby its message size and rate when it connects, and Lobby keeps itself under them. **Capacity target:** 10,000 connections at once on a machine with 2 processors and 2 GB of memory, shown by the load test of Task 85. All are settings on the relay. Decided by: the product owner (the planner's suggestion).
3. **Sealing uses the engine's own encryption:** AES-256-GCM and HKDF from `crypto.subtle`, with no package. The way they are put together (Task 80) is this plan's own, so the security review of Task 107 reads it line by line. Decided by: the product owner (the planner's suggestion).
4. **An invitation is pasted text and also a link.** It is one line that starts with `lobby:join#`. The host copies it and the guest pastes it into Lobby, **and** Lobby registers itself with macOS as the program for `lobby:` links, so clicking one opens Lobby at the join step (Task 108). Decided by: the product owner, **not** the planner's suggestion, which was pasted text only because registering changes a setting on the person's machine. A link never joins anything by itself: it only fills in the join step.
5. **`host.js` has the same permissions as the microapp's page**, as design 6.8 says: whatever the person switched on for that microapp, an agent task, a direct command and its outside addresses included. It runs in a page of the microapp's own that nobody sees, with the same sandbox and an opaque origin. Decided by: the product owner, **not** the planner's suggestion, which gave it only the session's calls and the microapp's state. Two things stay as they are for every page that is not a full page: no camera or microphone (decision 16 of stage 3), and no registering of tools.
6. **Shared sessions are a permission with a switch,** `shared-sessions`, with the strong weight, so it starts off for an imported microapp. Its words: "<name> can open sessions that other people join, and join theirs. People in a session see what it sends them, and the relay sees your network address." Decided by: the product owner (the planner's suggestion). (Amended 2026-12-07 by [ADR 0035](../../adr/0035-shorter-permission-words.md): its words.)
7. **A microapp in a session keeps its acting tasks and its direct commands.** Lobby does not refuse them while a session is open. The guards are the ones the design names: the person's own switches for acting tasks and commands, the harness's and Lobby's prompts, and content handed to an agent as data. Decided by: the product owner, **not** the planner's suggestion, which refused acting work during a session because Lobby cannot tell whose words reach it. Task 91 therefore builds a warning, not a refusal, and the threat model records what is left open. (Amended 2026-12-07 by ADR 0035: the warning's words, asked as a confirmation before the pair is switched on.)
8. **A microapp that was never published travels through the session.** The guest's Lobby stages it like a dropped folder, and nothing runs until the guest approves the normal review. Decided by: the product owner (the planner's suggestion).
9. **The address-discovery service has a public default:** `stun:stun.l.google.com:19302`, the one experiment 5's kit used, so direct connections work with nothing to set up. The setting can be changed or emptied. Decided by: the product owner, **not** the planner's suggestion, which was no default, because the company that runs that service sees the network address of each person who connects directly.
10. **Removing someone is not a ban.** A removed guest still holds the invitation and can join again. Lobby says so where the host removes someone, and the host can end the session and open a new one. Decided by: the product owner (the planner's suggestion).
11. **A microapp's page keeps its own peer connections.** Lobby does not take `RTCPeerConnection` or `WebTransport` away. Decided by: the product owner, **not** the planner's suggestion, which removed them because the network guard never sees such a connection, so a page with the camera can send its stream anywhere. Task 94 therefore records exactly what a page can reach that way, and the threat model keeps it as not defended. Task 94's probe then found that `WebTransport` to a granted name can also reach a local address, because the guard's check on local addresses is never asked for it. Asked about that separately on 2026-12-02, the product owner decided to leave it open too.
12. **The relay's crates:** `tokio`, `tokio-tungstenite`, `futures-util`, `serde` and `serde_json` at the versions under Tech Stack, with what they pull in pinned in `Cargo.lock`. Decided by: the product owner (the planner's suggestion). Decision 13 adds one more.
13. **The relay does its own TLS.** It is given a certificate and a key and listens for `wss://` itself, so a person can run it on a bare machine with nothing in front. This adds `tokio-rustls` (Task 109). Decided by: the product owner, **not** the planner's suggestion, which put something that ends TLS in front. With no certificate set, the relay listens for plain WebSocket, for tests on loopback and for people who do put something in front.
14. **Names are unique in a session.** A name is 1 to 32 characters the guest types, shown as plain text. The host's Lobby refuses a guest whose name is already taken in that session, compared without regard to case, and the guest is asked for another. Decided by: the product owner, **not** the planner's suggestion, which let two guests share a name.
15. **Direct connections are built now,** without waiting for experiment 5. Task 98 is where they are first measured, on one machine, and Task 105 is the first run across two networks. If that run shows they do not work, the relay alone still carries a session. Decided by: the product owner, **not** the planner's suggestion, which waited for the experiment.
16. **The proof game spends plan allowance twice:** once to generate it (Task 104) and once to play it across two networks (Task 105). Both are the product owner's to run.
17. **Opening a session asks the first time only.** The first time a microapp asks to open a session, Lobby shows a macOS dialog, "<name> wants to open sessions that other people can join.", with "Not now" as the default. After a yes, that microapp opens sessions without asking again until its `shared-sessions` switch goes off, it is updated, or it is removed. Decided by: the product owner, **not** the planner's suggestion, which asked every time. After that first yes a page can make Lobby contact the relay without the person doing anything, which the threat model's row 38 now says. **Changed on 2026-12-10** by the product owner ([ADR 0053](../../adr/0053-the-first-open-of-a-session-asks-in-lobbys-own-dialog.md)): the question shows in Lobby's own ask window, not a macOS dialog. Its words and answers stay, and Allow waits half a second after it shows.

## Who runs what, and what touches the real machine

| Task | Run by | Touches real config or spends plan allowance |
|---|---|---|
| 78 to 84 | Executor | No. The relay's tests bind loopback only |
| 85 | Executor, on the build machine | No. The load test runs against a relay on loopback |
| 86 to 95 | Executor | No. Every test uses temp folders, a scripted socket or a relay on loopback, and the fake `claude` program |
| 96 to 98 | Executor | No. Both ends run on one machine, with the address-discovery setting empty |
| 99 | The colleague draws the mockup; the product owner approves it | No |
| 100 to 103 | Executor | No |
| 104 | The product owner, with their own agent and only the guide | Spends plan allowance: one session that writes the game |
| 105 | The product owner and one other person, on two networks | Deploys a relay in the product owner's own cloud; spends plan allowance if the game uses an agent |
| 106 | The product owner decides who runs it; whoever they name deploys it | Runs an internet-facing service |
| 107 | A reviewer who did not write the code, then the executor, then the product owner for the last step | No harness file is touched |
| 108 | Executor | No. No test registers anything with the system; the registration happens only in a packaged app |
| 109 to 110 | Executor | No. Tests make their own certificate in a temp folder and bind loopback only |
| 115 | Executor | No. The relay check runs against a relay on loopback with a temp certificate |

## Tracking

Tasks 78 to 110 are in `scripts/tracking/items.json` under milestone `s4`. The planning item `P4` closed with the review of 2026-12-02. Experiment 5 (`T4`) no longer blocks anything here (decision 15); it stays open for the two-network run.

## Security

Every task that builds or changes a protection lists `docs/security/threat-model.md` in its Files and keeps its rows true in the same commit. Task 78 moves rows 31 to 35, 37 and 38 from Designed to Planned and adds the new rows.

| Row | Threat | Protection this stage builds | Task | Test that pins it |
|---|---|---|---|---|
| 31 | Another participant's words make the person's agent act | What a microapp hands over as `data` reaches an agent only in a read-only task, as before. Beyond that Lobby does not stand in the way (decision 7): a microapp that holds acting tasks or commands keeps them in a session, and so does its `host.js`. The import review says so in its strongest words when a microapp asks for both | 91 | `a microapp asking for shared sessions with acting tasks or commands gets the combined warning`, `data still never reaches an acting task, in a session or out` |
| 32 | A participant sends the person a microapp through a session | It is staged like a dropped folder, checked, and nothing runs until the normal review is approved | 92 | `a microapp that arrives through a session is staged and nothing of it runs before approval` |
| 33 | The relay or the network reads a session | Every message is sealed with a key that travels only in the invitation | 80, 81, 88 | `a sealed message opens only with the invitation's key`, `no frame sent to the relay holds the key or any plain text` |
| 34 | A stranger opens sessions on a relay someone hosts | An access key the relay checks before it opens a session | 83 | `open without the access key is refused when one is set` |
| 35 | A direct connection shows a participant's network address, to the other end and to the address-discovery service | Lobby says so before a person joins, and a setting keeps them on the relay and contacts no discovery service | 97 | `with relay-only on, no peer connection is ever made`, `with relay-only on, the discovery service is never contacted` |
| 37 | Someone floods the main relay | Caps per network address on sessions, connections, participants, message size and rate | 83, 85 | `the sixth session from one address is refused`, `a connection over its rate is closed` |
| 38 | Lobby contacts the relay without the person doing anything | Lobby itself connects only inside `open` or `join`. A microapp's first `open` asks the person; after their yes, that microapp can open a session by itself until its switch goes off (decision 17) | 86, 88, 90 | `starting Lobby and opening a microapp opens no socket`, `the first open asks, and Not now opens nothing and no socket` |
| 60 (new) | The relay lies about who sent a message, or replays one | Each sender seals under a key of its own and a counter the receiver checks | 80 | `a replayed message is refused`, `two senders given the same number by the relay never share a nonce` |
| 61 (new) | A participant floods the host | The session service caps message size and rate for each participant before `host.js` sees anything | 88 | `a participant over the rate is dropped by the host's Lobby` |
| 62 (new) | `host.js` reaches more than the page could | It runs in the microapp's own sandboxed page and is the same caller as that page: every call is checked against the same switches | 89 | `host.js holds exactly what its microapp's switches allow`, `the host page gets no camera or microphone and registers no tool` |
| 63 (new) | A microapp's page opens a peer connection of its own and sends data past the guard | **Not defended** (decision 11). Task 94 records each route that is open and what can leave through it | 94 | none; `docs/experiments/10-peer-connections.md` holds what was seen |
| 64 (new) | An invitation leaks through a log, an error or a microapp | The key is held only by the session service; no page, `host.js`, log line or error carries it | 81, 88, 90 | `no page and no host.js can read the session's key`, `no error or log line holds the key` |
| 65 (new) | Lobby's own page for direct connections reads a session | It only ever handles sealed bytes | 96 | `the transport page never receives the key or plain text` |
| 66 (new) | A web page or another program opens a `lobby:` link to make Lobby join something | A link only fills in the join step; nothing connects, imports or opens until the person presses Join | 108 | `a lobby link joins nothing by itself`, `a link that is not an invitation shows Lobby's own words` |
| 68 (new) | A relay, which an invitation can name, sends one enormous message to exhaust Lobby's memory | Lobby's own WebSocket client reads each frame's length first and ends the link before buffering one over the limit; it offers no compression | 110 | `a frame announced as larger than the limit ends the link before its bytes are read` |
| 67 (new) | Someone on the network reads or changes traffic to a relay | The relay serves `wss://` with its own certificate, and Lobby refuses a relay address that is not `wss://` | 109, 81 | `a client that does not trust the certificate cannot connect`, `a ws:// relay is refused` |

Not defended, and written into the threat model by Task 78: other people's words reaching an acting task or a command through a microapp, or its `host.js`, that the person allowed both (decisions 5 and 7); a microapp's own peer connection (decision 11); the company behind the default address-discovery service seeing the address of each person who connects directly (decision 9); a microapp opening a session by itself after the person's first yes (decision 17); anyone holding an invitation can join (no accounts); a removed guest can join again (decision 10); the relay's operator sees addresses, times and sizes; a host's `host.js` and a guest's page see everything the session sends them, so a microapp with an outside address can pass it on; and with direct connections each end sees the other's address.

## Review Focus

Each line has its test in the task that owns the code.

1. **The relay goes away mid-session.** Lobby reconnects and resumes on its own, reliable messages sent meanwhile arrive once and in order, and after 30 seconds without a relay the session ends for that person with words that say so (Tasks 86, 88).
2. **The host quits, sleeps or loses its network.** Every guest's session ends, their page is told, and nothing of the session keeps running (Tasks 82, 88, 89).
3. **Two people paste the same invitation, one after the session ended.** The second is told the session is over, and nothing is imported or opened (Tasks 88, 101).
4. **A guest has the microapp at another version.** They are offered the host's version through the normal review, never switched silently, and their own copy's state is kept (Task 92).
5. **A message larger or faster than the caps.** It is refused at the sender's Lobby with a reason the microapp can show, before it reaches the relay (Tasks 88, 90).

## File Structure

```
docs/relay/protocol.md                 the wire, in words (Task 79)
docs/relay/deploy.md                   deploying a relay (Task 84)
relay/                                 the Rust relay (Tasks 82 to 85)
  Cargo.toml, rust-toolchain.toml, Dockerfile
  src/main.rs, lib.rs, wire.rs, session.rs, limits.rs
  src/bin/load.rs                      the load test
  fixtures/                            the recorded messages both sides test against
apps/lobby/src/main/sessions/          Lobby's side, no Electron unless marked
  wire.ts, seal.ts, invitation.ts      Tasks 79, 80, 81
  relay-client.ts                      Task 86
  service.ts                           Task 88
  transfer.ts                          Task 92
  direct.ts                            Task 97
apps/lobby/src/main/host/host-page.ts  the page that runs host.js (Task 89, Electron)
apps/lobby/src/main/host/transport.ts  the page that holds peer connections (Task 96, Electron)
apps/lobby/src/main/settings/sessions.ts   the channels (Task 93)
apps/lobby/test/fixtures/microapps/session-probe/   the fixture microapp with a host.js
```

---

## Part A: Records and the wire

### Task 78: Records for shared sessions

No code. Runs once the product owner has reviewed this plan, and writes down what they decided.

**Files:**
- Create: `docs/adr/0026-how-a-shared-session-is-carried.md` (decisions 3 to 11, 14, 15 and 17: sealing, the invitation and its links, `host.js` and what it may do, the permission, acting work in a session, the travelling microapp, the discovery service, removal, peer connections, names, direct connections, and when opening asks), `docs/adr/0027-the-relay-its-limits-and-its-tls.md` (decisions 1, 2, 12 and 13)
- Modify: `docs/adr/README.md`, `docs/adr/0005-*.md`, `docs/adr/0006-*.md` and `docs/adr/0017-*.md` (a dated note on each that names the new record), `docs/security/threat-model.md`, `docs/architecture.md`, the design's sections 6.8 and 6.11 (dated notes, nothing removed)

**Interfaces:**
- Produces: decision records 0026 and 0027; rows 31 to 35, 37 and 38 of the threat model as Planned, each naming its task and test from this plan's Security table; new rows 60 to 67; the "Not defended" lines this plan lists; open item 8 rewritten with the product owner's answer to decision 1.

- [ ] **Step 1:** Write the two records from this plan's Decisions. Each says, line by line, whether the product owner decided it against the planner's suggestion or accepted the suggestion, and what the planner's concern was where they differ.
- [ ] **Step 2:** Update the threat model, the architecture map and the design's notes. Run `node scripts/tracking/track.mjs check`. Expected: OK.
- [ ] **Step 3:** Commit with message `docs: records for shared sessions`.

### Task 79: The wire: its specification and recorded messages

The contract between Lobby and the relay (ADR 0017). No Electron, no Rust yet.

**Files:**
- Create: `docs/relay/protocol.md`, `relay/fixtures/*.json`, `apps/lobby/src/main/sessions/wire.ts`, `wire.test.ts`

**Interfaces:**
- Consumes: the records from Task 78.
- Produces:

```ts
// wire.ts
export const WIRE_VERSION = 1;
export type SessionId = string;                 // 32 lower-case hex characters, chosen by the host's Lobby
export type Participant = number;               // 0 is the host; the relay gives each guest the next number
export type Refusal = "no-session" | "session-full" | "address-limit" | "access-key" | "too-large" | "too-fast" | "version" | "not-host";
export interface RelayLimits { maxMessageBytes: number; bytesPerSecond: number }
export type ToRelay =
  | { t: "open"; v: 1; session: SessionId; token: string; accessKey?: string }   // token: 32 hex characters the client chose, for resume
  | { t: "join"; v: 1; session: SessionId; token: string }
  | { t: "resume"; v: 1; session: SessionId; token: string }
  | { t: "drop"; participant: Participant }     // the host only
  | { t: "leave" }
  | { t: "ping" };
export type FromRelay =
  | { t: "opened"; you: 0; limits: RelayLimits }
  | { t: "joined"; you: Participant; limits: RelayLimits }
  | { t: "resumed"; you: Participant; limits: RelayLimits }
  | { t: "arrived"; participant: Participant }  // to the host
  | { t: "left"; participant: Participant }     // to the host
  | { t: "ended"; reason: "host-left" | "dropped" | "idle" }
  | { t: "refused"; code: Refusal }
  | { t: "pong" };
export function encodeControl(m: ToRelay): string;
export function decodeControl(text: string): FromRelay | undefined;         // undefined for anything not in the specification
export type Kind = "reliable" | "fast";
export function encodeData(to: Participant, kind: Kind, sealed: Uint8Array): Uint8Array;
export function decodeData(frame: Uint8Array): { from: Participant; kind: Kind; sealed: Uint8Array } | undefined;
```

A control message is one JSON text frame. A data message is one binary frame: one byte for the kind (1 reliable, 2 fast), four bytes for the participant (big-endian), then the sealed bytes. The host names the one guest a frame is for; there is no frame for everyone, because each guest's copy is sealed for that guest alone (Task 80). A guest's data always goes to the host: the relay ignores the participant a guest writes and puts the sender's own number there before forwarding. The client chooses its own resume token, so the relay needs no source of random numbers. The relay never keeps a frame: one sent while its receiver is away is dropped, and the two Lobbys make up for it between themselves (Task 88). `protocol.md` says all of this in words, with every refusal and when the relay sends it. Each file in `relay/fixtures/` is one exchange: `{ "name": …, "steps": [{ "from": "host" | "guest" | "relay", "text": … } | { …, "hex": … }] }`, covering open, join, a second guest, data in both directions, drop, leave, the host leaving, resume after a lost connection, and each refusal.

- [ ] **Step 1: Write the failing tests:** `every control message in the fixtures decodes and encodes back to the same text`, `every data frame in the fixtures decodes and encodes back to the same bytes`, `decodeControl gives undefined for an unknown t, a missing field and text that is not JSON`, `decodeData gives undefined for a frame shorter than its header and for an unknown kind`, `decodeControl and decodeData never throw, for any input`, as fast-check properties.
- [ ] **Step 2:** Run `pnpm --filter lobby test wire`. Expected: FAIL.
- [ ] **Step 3:** Write `protocol.md` and the fixtures, then implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the wire between Lobby and a relay`.

### Task 80: Sealing a session's messages

No Electron. Only `crypto.subtle`.

**Files:**
- Create: `apps/lobby/src/main/sessions/seal.ts`, `seal.test.ts`
- Modify: `docs/security/threat-model.md` (rows 33 and 60)

**Interfaces:**
- Consumes: `Kind`, `Participant` and `SessionId` from Task 79.
- Produces:

```ts
export type SessionKey = { readonly bytes: Uint8Array };       // 32 random bytes; never serialised by this file
export function newSessionKey(): SessionKey;
export interface Sealer { seal(plain: Uint8Array): Promise<Uint8Array> }
export interface Opener { open(sealed: Uint8Array): Promise<{ counter: number; plain: Uint8Array } | "repeat" | undefined> }
export interface Stream { session: SessionId; kind: Kind; from: Participant; to: Participant; fresh: Uint8Array }   // who seals, for whom, and the receiver's 16 fresh bytes
export function sealer(key: SessionKey, stream: Stream): Promise<Sealer>;   // one for each receiver and each kind
export function opener(key: SessionKey, stream: Stream): Opener;            // one for each sender and each kind
export const SEAL_OVERHEAD = 40;                               // bytes added to each message
```

A stream is one sender's messages of one kind to one receiver, and each stream has a sealer of its own: a Lobby talking to three people holds six. Each sealer picks 16 random bytes when it is made, its salt, and derives a key of its own with HKDF-SHA-256 from the session key, that salt, and the text `lobby-session-v1` followed by the kind. A sealed message is the salt, an 8-byte counter that starts at 0 and goes up by one, then AES-256-GCM of the plain bytes under the stream's key, with the counter as the nonce and, as additional data, the session id followed by the sender's and the receiver's participant numbers, four bytes each. Binding both numbers means the relay cannot pass one participant's stream off as another's, or send a stream back to the one who sealed it: either fails to open. The additional data ends with `fresh`: 16 random bytes the receiver made for this pairing and told the sender (Task 88). An opener made later for the same two numbers has other fresh bytes, so a whole old stream played to it again, which could happen when the relay hands a number out a second time, does not open. Because the key depends on a salt the sender chose, two streams never share a nonce whatever numbers the relay hands out, and a message of one kind never opens as the other. An opener follows the first salt it opens and no other. On a reliable stream it accepts exactly the next counter, answers `"repeat"` for one it has already accepted, and gives `undefined` for one that skips ahead, so the service can ask for what is missing (Task 88). On a fast stream it accepts any higher counter and answers `"repeat"` for the rest. A wrong key, a changed byte or another session's message gives `undefined`.

- [ ] **Step 1: Write the failing tests:** `a sealed message opens only with the invitation's key`, `a message sealed as reliable does not open as fast`, `a message for another session does not open`, `one changed byte anywhere gives undefined`, `a replayed message is refused` (it answers `repeat` and gives no bytes), `a reliable message that skips a counter gives undefined, and a fast one is accepted`, `dropping fast messages between two reliable ones breaks neither stream`, `a message sealed for one receiver's stream is not accepted on another's`, `a stream from one participant does not open as another participant's`, `a stream sent back to its own sender does not open`, `a whole stream replayed to a new opener for the same two participants does not open`, `two senders given the same number by the relay never share a nonce` (two sealers, 1,000 messages each, every salt-and-counter pair distinct), `seal then open gives the bytes back, for any bytes` as a fast-check property, `seal adds exactly SEAL_OVERHEAD bytes`.
- [ ] **Step 2:** Run `pnpm --filter lobby test seal`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: sealing a session's messages`.

### Task 81: The invitation

No Electron.

**Files:**
- Create: `apps/lobby/src/main/sessions/invitation.ts`, `invitation.test.ts`
- Modify: `docs/security/threat-model.md` (row 64)

**Interfaces:**
- Consumes: `SessionKey` from Task 80; `SessionId` and `WIRE_VERSION` from Task 79.
- Builds on (merged): `MICROAPP_ID`, `checkGitUrl`, `isGlobalUnicast`.
- Produces:

```ts
export interface Invitation {
  relay: string;                                  // wss://host[:port][/path]
  session: SessionId;
  key: SessionKey;
  microapp: { id: string; name: string; digest: string; from?: { git: string; commit: string; subfolder?: string } };
}
export function writeInvitation(i: Invitation): string;          // "lobby:join#" + base64url of the JSON
export function readInvitation(text: string): { ok: true; invitation: Invitation } | { ok: false; reason: string };
export function relayAddressProblem(address: string): string | undefined;   // undefined when Lobby may connect to it
```

`readInvitation` trims the text, accepts only the `lobby:join#` form, and refuses anything over 4 KB, a session id that is not 32 hex characters, a key that is not 32 bytes, a microapp id that `MICROAPP_ID` refuses, a digest that is not 64 hex characters, a `from.git` that `checkGitUrl` refuses, and a relay address `relayAddressProblem` refuses. `relayAddressProblem` allows `wss://` with a host that is a name or a global address, and `ws://127.0.0.1` only when the caller passes the test flag. No reason repeats the invitation's text, and none holds the key. `microapp.name` is another person's words: it is shown as plain text and never used for anything else.

- [ ] **Step 1: Write the failing tests:** `an invitation written then read is the same`, `text that is not an invitation is refused with Lobby's own words`, `a ws:// relay is refused, and wss:// to a private or loopback address is refused`, `a key of 31 bytes, a session id of 31 characters and a text of 5 KB are each refused`, `a git address checkGitUrl refuses is refused`, `no refusal holds any part of the text it was given`, `readInvitation never throws, for any text` as a fast-check property.
- [ ] **Step 2:** Run `pnpm --filter lobby test invitation`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the invitation to a session`.

## Part B: The relay

### Task 82: The relay: sessions in memory

**From the security review of Task 79 (2026-12-02).** Planner's calls on what the specification left open; each goes into `docs/relay/protocol.md` and gets a fixture or a test here:
- **A place after a close.** A connection the relay closes itself, for anything not in the specification, loses its place at once: the host is sent `left`, or every guest `ended` with `host-left`. Only a connection that drops by itself keeps its place for the 30 seconds.
- **The resume token is a secret.** The specification says so: 128 bits from a cryptographic source, chosen by the client, one per place, never in an invitation and never logged. The relay compares it in constant time.
- **A `join` or `open` with a token already held in that session** is closed as not valid.
- **A `resume`** that is not well formed is closed; a well-formed one for a session or token the relay does not know gets `no-session`.
- **The `v` check comes first:** an `open`, `join` or `resume` whose `v` is not 1 gets `version`, whatever else it holds.
- **A `drop`** naming nobody is ignored.
- **A session that has handed out every participant number** refuses the next `join` with `session-full`. A connection replaced by a resume is closed with no frame.
- **A receiver that does not read.** Each guest has its own fixed allowance in the host's queue, 64 frames and 1 MB. A reliable frame that would take its sender over its own allowance closes that sender, and a fast one is dropped; nobody is ever closed, and nothing queued is ever thrown away, because of what another guest sent. Toward a guest, the relay holds at most 256 frames or 4 MB, and never less than one allowed message; a reliable frame that cannot be queued closes that guest. The host is never closed for a full queue. (Two earlier forms of this rule, closing the receiver and then closing whoever held the largest share, each let one guest harm another.)
- **A place stays taken until the host has been sent its guest's `left` notice** (a writer's call, 2026-12-02, after a review of the first build). Guest numbers are never reused, so a guest that leaves and joins again gets a new number and a new allowance while its old frames still wait in the host's queue. Without this rule, leaving and joining again would grow the host's queue without limit. So when a guest leaves for good while the host is connected, its place is kept as gone (it holds no connection and cannot be resumed) until the host's connection takes that guest's `left` off its queue. `left` sits behind all of that guest's data frames, so its allowance is empty by then. When the host's queue is thrown away (its connection is lost or replaced), every gone place waiting on it is removed at once. Nothing changes on the wire. Task 83 counts gone places toward `participants_per_session`, which bounds the host's queue at places times the allowance with no second counter. A total that closes senders was considered and refused: it would let one guest's leftover frames get another guest closed.
- **Sizes are enforced as bytes arrive.** The socket layer refuses a message over `max_message_bytes`, so it is never buffered; a text frame over 4 KB is closed unparsed; and a connection that has not finished the WebSocket handshake in 10 seconds is dropped.

**From the spec of Task 79 (2026-12-02).** That spec settled what the plan left open, and this task and Task 83 build it as written there: every refusal is the last frame on its connection and frees that participant's place at once; a wrong resume token gets `no-session`; a resume replaces an old connection that still looks open; `arrived` and `left` go to the host only, `ended` to guests, and an idle connection is itself sent `idle`; size and rate count whole frames, headers included.

The first Rust in the repository.

**Files:**
- Create: `relay/Cargo.toml`, `relay/Cargo.lock`, `relay/rust-toolchain.toml`, `relay/src/main.rs`, `lib.rs`, `wire.rs`, `session.rs`, `relay/tests/fixtures.rs`, `relay/README.md`
- Modify: `.gitignore` (`relay/target`), `docs/architecture.md`
- The orchestrator adds `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test` for `relay/` to `factory/checks.sh` when this task starts; the factory cannot edit that file.

**Interfaces:**
- Consumes: `docs/relay/protocol.md` and `relay/fixtures/` from Task 79.
- Produces: a program `lobby-relay` that listens on `LOBBY_RELAY_LISTEN` (default `127.0.0.1:8787`), and a library whose `serve(listener, limits) -> impl Future` the tests and the load test start on a port the system picks.

A session exists from the host's `open` until the host leaves or is silent too long. The relay keeps, per session, the host's connection and each guest's connection and number, and nothing else. A guest's data frame goes to the host with the guest's number written in. The host's data frame goes to the one participant it names. A frame for a participant whose connection is away is dropped, not kept. `resume` with the token that connection chose puts it back in its place if it comes within 30 seconds; after that the place is gone, and a host's place being gone ends the session. Nothing is written to disk. The log holds one line per session opened and ended, with the time and the count of participants, and never a payload.

- [ ] **Step 1: Write the failing tests** in `tests/fixtures.rs`: one test that plays every file in `relay/fixtures/` that needs no limit and no access key (a file says what it needs in its `relay` settings, as Task 79's spec defines) against a relay on loopback and compares each frame the relay sends, named `every recorded exchange plays back exactly`; and `a guest's frame reaches the host with the guest's number, whatever number the guest wrote`, `a frame for a participant who is away is dropped and nothing is kept`, `the host leaving ends the session for every guest`, `resume within 30 seconds keeps the participant's number, and after it is refused with no-session`, `an unknown control message closes the connection`.
- [ ] **Step 2:** Run `cargo test` in `relay/`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test`. Expected: PASS, no warnings.
- [ ] **Step 4:** Commit with message `feat: the relay`.

### Task 83: The relay's limits and the access key

**From the security review of Task 79 (2026-12-02).** Planner's calls, each pinned by a test here:
- **The rate** is a bucket that refills continuously and holds one second's allowance.
- **When several refusals apply,** the first of these is sent: `version`, `access-key`, `no-session`, `address-limit`, `session-full`, `too-large`, `too-fast`.
- **A place that is away** still counts toward the caps for its 30 seconds.
- **A connection with no place** counts toward its address's connections from the moment it is accepted, and is closed if it sends no valid first message within 10 seconds.
- **An access key sent to a relay that has none** is ignored. An empty one is a wrong one.
- **`max_message_bytes` below 1,024** stops the relay at start with words that say so.
- **Joining and leaving over and over:** one address may join at most 10 times in 10 seconds, then gets `address-limit`.

**Files:**
- Create: `relay/src/limits.rs`, `relay/tests/limits.rs`
- Modify: `relay/src/session.rs`, `relay/src/main.rs`, `relay/README.md`, `docs/relay/protocol.md`, `docs/security/threat-model.md` (rows 34 and 37)

**Interfaces:**
- Consumes: the relay of Task 82.
- Produces: `Limits { sessions_per_address, connections_per_address, participants_per_session, max_message_bytes, bytes_per_second, idle_seconds, access_key: Option<String> }`, read from `LOBBY_RELAY_*` variables with the defaults of decision 2. `opened`, `joined` and `resumed` carry `max_message_bytes` and `bytes_per_second`, so each Lobby can keep itself under them. `LOBBY_RELAY_ACCESS_KEY` unset means no key. `LOBBY_RELAY_TRUST_FORWARDED=1` reads the address from the `X-Forwarded-For` header's last entry, for a person who still puts something in front of the relay; unset, the address is the connection's own.

The access key is compared in constant time and checked on `open` only: a guest needs no key (design 6.8). A connection over its rate, or sending a message over the size, is closed with the refusal named in the specification. Limits are counted per network address, with an IPv6 address counted by its first 64 bits.

- [ ] **Step 1: Write the failing tests:** `every recorded exchange that needs a limit or the access key plays back exactly` (the files Task 82's test left out, each started with the `relay` settings it names), `the sixth session from one address is refused`, `the seventeenth participant is refused with session-full`, `a guest that leaves and joins again against a host that does not read is refused with session-full once every place is held` (gone places count, as Task 82's note says; the test also asserts that the host's queue never holds more than the places times the per-guest allowance, that a second guest inside its allowance is never closed and loses nothing, that the host stays open, and that a join succeeds again after the host reads), `open without the access key is refused when one is set`, `a wrong access key and a missing one give the same refusal`, `join needs no access key`, `a message over the size limit closes the connection with too-large`, `a connection over its rate is closed`, `opened and joined carry the relay's message size and rate`, `a connection silent for idle_seconds is closed, and one that pings is kept`, `two IPv6 addresses in one /64 share their limits`, `with TRUST_FORWARDED unset the header is ignored`.
- [ ] **Step 2:** Run `cargo test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run fmt, clippy and the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the relay's limits and its access key`.

### Task 84: The relay's container and the guide to deploying it

**Files:**
- Create: `relay/Dockerfile`, `relay/.dockerignore`, `docs/relay/deploy.md`
- Modify: `relay/README.md`. The root `README.md` is left to the orchestrator (a protected path)

**Interfaces:**
- Consumes: the relay of Task 83; its TLS from Task 109.
- Produces: an image built by `docker build -t lobby-relay relay/` that holds one static program and nothing else, runs as a user that is not root, and listens on port 8787.

`deploy.md` is for a person with their own cloud account: build or pull the image, run it on a machine or a host that keeps one container running, give it a certificate and a key for its name (decision 13; the guide shows getting one from a free certificate authority and renewing it), set an access key, and type the `wss://` address and the key into Lobby's settings. It also covers the other way, for a host that ends TLS itself: no certificate, and `LOBBY_RELAY_TRUST_FORWARDED` set. It says which hosts do not fit and why (design 6.8: hosts that end a connection after a few minutes), and what the relay's operator can and cannot see.

- [ ] **Step 1:** Write the Dockerfile and build the image. Run it with `docker run --rm -p 127.0.0.1:8787:8787 lobby-relay` and play one fixture against it with the test binary. Expected: it plays back exactly.
- [ ] **Step 2:** Check the image: `docker image inspect` shows a user that is not root and a size under 20 MB.
- [ ] **Step 3:** Write `deploy.md`. Commit with message `feat: the relay's container, and how to deploy it`.

### Task 85: The relay's load test

**Files:**
- Create: `relay/src/bin/load.rs`, `docs/experiments/relay-load.md`
- Modify: `docs/security/threat-model.md` (row 37), `docs/adr/0027-the-relay-its-limits-and-its-tls.md` (the measured numbers)

**Interfaces:**
- Consumes: `serve` and `Limits` from Task 83.
- Produces: `cargo run --release --bin load -- --connections N --sessions S --seconds T`, which starts a relay on loopback with the per-address limits lifted, opens `S` sessions with `N` connections between them, sends a small fast message from each guest ten times a second, and prints connections held, messages a second, the 50th and 99th percentile delay from guest to host, and the relay's peak memory.

- [ ] **Step 1:** Write the load program. Run it with `--connections 1000 --sessions 125 --seconds 30`. Expected: every connection held, no message lost.
- [ ] **Step 2:** Run it at the capacity target of decision 2 on the build machine, raising the open-file limit for that shell only. Write the command, the machine, and each printed number into `relay-load.md`, first line `Result: PASS` if every connection was held and the 99th percentile stayed under 100 ms, else `Result: FAIL` with what gave way first.
- [ ] **Step 3:** If it fails, report the largest count that passes; the product owner decides whether to change the target. Commit with message `docs: the relay's load test`.

## Part C: Lobby's side, over the relay

### Task 86: Lobby's relay client

**From the security review of Task 79 (2026-12-02).** The relay is not trusted, so the client checks what the decoder cannot:
- `decodeControl` is tightened in `wire.ts` (add it to this task's Files): it gives `undefined` unless encoding its result again gives the text it was handed, so duplicate keys, extra whitespace and odd number forms are refused.
- A data frame that reaches a guest with a sender other than 0, or a `resumed` naming another participant than before, ends the link.
- Limits from the relay below 1,024 bytes a message or 1,024 bytes a second end the link with "This relay's limits are too small to use."; limits above Lobby's own caps are treated as Lobby's caps.
- A text frame over 4 KB, or a binary frame larger than the relay's own stated size, ends the link before it is parsed.
Each has a test on the scripted socket.

No Electron. Node's own `WebSocket`, behind a seam so tests need no network.

**Files:**
- Create: `apps/lobby/src/main/sessions/relay-client.ts`, `relay-client.test.ts`, `relay-client.integration.test.ts`
- Modify: `docs/security/threat-model.md` (row 38)

**Interfaces:**
- Consumes: `ToRelay`, `FromRelay`, `Refusal`, `Kind`, `Participant`, `SessionId`, `encodeControl`, `decodeControl`, `encodeData` and `decodeData` from Task 79.
- Produces:

```ts
export interface Socket {
  send(data: string | Uint8Array): void;
  close(): void;
  on(e: { open(): void; message(data: string | Uint8Array): void; close(): void }): void;
}
export function nodeSocket(url: string): Socket;                          // Node's own WebSocket
export interface RelayLink {
  readonly you: Participant;
  readonly limits: RelayLimits;                                           // what this relay allows
  send(to: Participant, kind: Kind, sealed: Uint8Array): { ok: true } | { ok: false; reason: string };
  drop(participant: Participant): void;                                   // the host only
  leave(): void;
  on(e: {
    data(from: Participant, kind: Kind, sealed: Uint8Array): void;
    arrived(participant: Participant): void;
    left(participant: Participant): void;
    state(s: "connected" | "reconnecting"): void;
    ended(reason: string): void;                                          // Lobby's own words
  }): void;
}
export function openOnRelay(
  deps: { connect(url: string): Socket; now(): number; setTimer(ms: number, cb: () => void): () => void; randomHex(bytes: number): string },
  req: { relay: string; session: SessionId; as: "host" | "guest"; accessKey?: string },
): Promise<{ ok: true; link: RelayLink } | { ok: false; reason: string }>;
export function refusalWords(code: Refusal): string;
```

Nothing connects until `openOnRelay` is called. The link pings every 20 seconds. When the socket closes without `leave`, the link says `reconnecting`, tries again after 0.5, 1, 2, 4 and 8 seconds and then every 8, and sends `resume` with the token it chose when it opened or joined. After 30 seconds without the relay, or when the relay answers `resume` with `no-session` (it was restarted and remembers nothing), it ends with "The relay could not be reached." The link keeps itself under the relay's limits: a message over the size is refused at once, and it never sends more bytes in a second than the relay allows, so reliable frames wait their turn and fast frames that cannot go now are dropped. While reconnecting, up to 256 reliable frames wait in order and the next one is refused with "The session is reconnecting."; fast frames are dropped. `refusalWords` gives one plain sentence for each refusal, and no sentence names an address or a session id. The integration test runs only when `LOBBY_RELAY_BIN` names a built relay, which `factory/checks.sh` sets after `cargo build`.

- [ ] **Step 1: Write the failing tests**, on a scripted socket: `nothing connects before openOnRelay is called`, `open sends the open message and resolves on opened`, `a refusal resolves with its words and closes the socket`, `a closed socket reconnects and resumes with its token`, `a relay that forgot the session ends it with words that say so`, `the link never sends more in a second than the relay allows, and reliable frames wait while fast ones are dropped`, `a frame over the relay's size is refused at the sender`, `reliable messages sent while reconnecting arrive once, in order, after it`, `fast messages sent while reconnecting are dropped`, `the 257th waiting message is refused`, `thirty seconds without the relay ends the session with words that say so`, `a frame that is not in the specification closes the link`, `leave closes the socket and nothing reconnects`. Integration: `a host and a guest exchange data through the real relay`, `the real relay's refusals match refusalWords' codes`.
- [ ] **Step 2:** Run `pnpm --filter lobby test relay-client`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: Lobby's relay client`.

### Task 87: Shared sessions as a permission

Turns the notice of stage 3 into a permission with a switch (decision 6). No Electron.

**Files:**
- Modify: `apps/lobby/src/main/microapps/manifest.ts`, `words.ts`, `check.ts`, `grants.ts` and their tests; `apps/lobby/test/fixtures/microapps/` (a new `session-probe` fixture with a `host.js`; a `host.js` added to `full-manifest`, which already sets `sharedSessions` and would otherwise fail the new check; and the tests that list every fixture or what it declares); `docs/microapps/guide.md` and `docs/microapps/skill/SKILL.md` (the `sharedSessions` row and the check's codes only; the chapter is Task 103); `docs/security/threat-model.md`

**Interfaces:**
- Consumes: the records from Task 78.
- Builds on (merged): `PermissionName`, `permissionsOf`, `wordsFor`, `laterWords`, `CheckCode`, `firstSightGrant`.
- Produces: `PermissionName` gains `"shared-sessions"`. A manifest with `"sharedSessions": true` now lists it under `declared`, and `permissionsOf` puts it after `microphone`. `later.sharedSessions` and `laterWords(...).sharedSessions` are gone. `wordsFor` gives it the strong weight and the sentence of decision 6. `CheckCode` loses `"shared-sessions-later"` and gains `"host-js-missing"`: an error when the manifest declares shared sessions and the folder has no `host.js` at its top. Like every strong permission it is off at first sight, for a shipped microapp too.

- [ ] **Step 1: Write the failing tests:** `a manifest with sharedSessions true declares shared-sessions`, `permissionsOf lists shared-sessions after microphone`, `shared-sessions has the strong weight and names the relay and other people`, `a microapp declaring shared-sessions does not hold it at first sight, shipped or imported`, `a folder declaring shared sessions with no host.js is an error`, `a host.js in a folder that does not declare shared sessions is ignored`, `laterWords no longer mentions shared sessions`. Update the tests that expected the old notice.
- [ ] **Step 2:** Run `pnpm --filter lobby test manifest words check grants guide`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests, then the whole unit suite and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: shared sessions as a permission`.

### Task 88: The session service

The one owner of every session's state. No Electron.

**Files:**
- Create: `apps/lobby/src/main/sessions/service.ts`, `service.test.ts`, `settings.ts`, `settings.test.ts`, `digest.ts`, `digest.test.ts`
- Modify: `docs/security/threat-model.md` (rows 33, 38, 61 and 64)

**Interfaces:**
- Consumes: `openOnRelay`, `RelayLink` and `refusalWords` from Task 86; `sealer`, `opener`, `newSessionKey` and `SessionKey` from Task 80; `Invitation` and `writeInvitation` from Task 81; `Kind`, `Participant` and `SessionId` from Task 79; the `shared-sessions` permission from Task 87.
- Builds on (merged): `MicroappRegistry`, `Grants`, `InstalledMicroapps`, `Importer.removing`, `JsonValue`, `writePrivate`.
- Produces:

```ts
// settings.ts: sessions.json in Lobby's folder, mode 0600
export interface SessionSettings {
  relay(): string | undefined;  accessKey(): string | undefined;  relayOnly(): boolean;
  discovery(): string | undefined;  name(): string;
  set(patch: { relay?: string; accessKey?: string; relayOnly?: boolean; discovery?: string; name?: string }): Promise<{ ok: true } | { ok: false; reason: string }>;
}
export const DEFAULT_DISCOVERY = "stun:stun.l.google.com:19302";   // decision 9; the person can change or empty it
export function loadSessionSettings(dir: string, opts: { defaultRelay?: string; defaultDiscovery?: string; allowLoopback: boolean }): Promise<SessionSettings>;
// digest.ts
export function folderDigest(dir: string): Promise<string>;     // SHA-256 over each file's relative path and bytes, in path order; 64 hex characters
// service.ts
export const MAX_MESSAGE_BYTES = 60_000;                         // a message's JSON, before sealing; less when the relay allows less
export const MAX_MESSAGES_PER_SECOND = 200;                      // from one participant
export interface Person { participant: Participant; name: string }
export type SessionEvent =
  | { t: "people"; people: Person[] } | { t: "joined"; person: Person } | { t: "left"; participant: Participant }
  | { t: "message"; from: Participant; data: JsonValue }
  | { t: "state"; state: "live" | "reconnecting" } | { t: "ended"; reason: string };
export interface HostRunner { start(microapp: string, session: SessionId): Promise<{ ok: true } | { ok: false; reason: string }>; stop(session: SessionId): void }
export interface Sessions {
  open(microapp: string): Promise<{ ok: true; session: SessionId } | { ok: false; reason: string }>;
  join(invitation: Invitation, name: string): Promise<{ ok: true; session: SessionId } | { ok: false; reason: string }>;
  of(microapp: string): { session: SessionId; role: "host" | "guest"; you: Participant; state: "live" | "reconnecting"; people: Person[] } | undefined;
  inSession(microapp: string): boolean;
  invitation(session: SessionId): string | undefined;            // for Lobby's own pages; never for a microapp
  fromPage(microapp: string, data: JsonValue, kind: Kind): { ok: true } | { ok: false; reason: string };       // to the session's host.js
  fromHost(session: SessionId, to: Participant | "all", data: JsonValue, kind: Kind): { ok: true } | { ok: false; reason: string };
  onPage(microapp: string, cb: (e: SessionEvent) => void): () => void;
  onHost(session: SessionId, cb: (e: SessionEvent) => void): () => void;
  remove(session: SessionId, participant: Participant): void;    // the host
  leave(microapp: string): Promise<void>;                        // a guest leaves; a host ends the session
  closeAll(): Promise<void>;                                     // at quit
}
export function createSessions(deps: {
  registry: MicroappRegistry; grants: Grants; settings: SessionSettings; host: HostRunner;
  openOnRelay: typeof openOnRelay; digestOf(microapp: string): Promise<string>; removing(id: string): boolean; now(): number;
}): Sessions;
```

A microapp is in at most one session. `open` and `join` refuse a microapp that is not installed, is being removed, does not hold `shared-sessions`, or is already in a session; `open` also refuses with "Set a relay in settings first." when no relay is set. The host is participant 0, and the host's own page is a participant like any other except that its messages reach `host.js` on the same machine and never touch the relay. Before anything sealed, each end of a pair sends the other 16 random bytes, bare, as its first frame: its `fresh` value for what it will receive from that end (a sealed message is never that short). A second bare frame from the same end, or a first frame of any other length, ends that pairing. Each end seals with the other's fresh bytes and opens with its own, and makes new ones whenever it hears of a participant again. A guest's first sealed message is a hello with its name and its copy's `folderDigest`: the host's service checks the digest against its own, trims the name to 32 characters, refuses it if someone in the session already has that name without regard to case (decision 14), and only then tells `host.js` the person joined. A hello with another digest, or a taken or empty name, is answered with a sealed refusal that says which, and the guest is dropped; the guest's Lobby turns a taken name into "Someone in this session already uses that name." so the person can pick another. A message is a JSON value of at most `MAX_MESSAGE_BYTES`, or less when the relay's own limit, less the frame's header and `SEAL_OVERHEAD`, is smaller. `fromHost` to `"all"` seals one copy for each guest and sends each its own. Reliable messages are made to arrive across a lost connection by the two Lobbys themselves, since the relay keeps nothing: the receiving side sends a small sealed acknowledgement of the last reliable counter it accepted, at most every 200 ms and after every 32 messages; the sending side keeps what is not yet acknowledged, up to 512 messages or 4 MB for each receiver, sends it again after a resume or when the receiver reports a gap, and refuses a new reliable message with "The session is waiting for the other side." when that store is full. A message that arrives twice is recognised by its counter and not handed on twice. Fast messages are never kept or sent again. One over the size, or sent faster than `MAX_MESSAGES_PER_SECOND`, is refused at the sender with a reason; a guest whose traffic breaks either limit as it arrives is dropped by the host's service before `host.js` sees anything. When the relay link ends, the session ends for that person: `host.js` is stopped, every surface is told, and nothing is left running. No error, event or log line holds the key or an invitation.

- [ ] **Step 1: Write the failing tests**, with a scripted relay link and a fake host runner: `open is refused without the permission, without a relay, while removing, and when already in a session`, `open starts host.js and gives an invitation that reads back to this session`, `join sends its fresh bytes, then a sealed hello, and is live once the host accepts it`, `a guest who left and whose number is handed out again cannot have its old messages replayed to the host`, `a guest whose digest differs is refused and dropped, and host.js never hears of it`, `a guest whose name is taken, whatever its case, is refused with words that say so and can join under another`, `a message from the host's own page reaches host.js without touching the relay`, `a message over the size is refused at the sender`, `with a relay that allows 16 KB, a 20 KB message is refused at the sender`, `a message to all is sealed once for each guest`, `reliable messages sent just before the connection drops arrive once, in order, after it resumes`, `a reliable message whose earlier one was lost is held until that one arrives`, `the store of unacknowledged messages is bounded and says so when full`, `fast messages are never sent again`, `a participant over the rate is dropped by the host's Lobby`, `no frame sent to the relay holds the key or any plain text`, `no error or log line holds the key`, `the relay ending ends the session, stops host.js and tells every surface`, `a host leaving ends it for the guests`, `remove drops that participant and tells host.js`, `closeAll leaves no link open`, `starting Lobby and opening a microapp opens no socket`. Settings: `with nothing saved the discovery address is the default, and an emptied one stays empty`, `an address relayAddressProblem refuses is not saved`, `the file has mode 0600`, `a loopback relay is refused unless allowLoopback`. Digest: `the same files give the same digest whatever order they were written in`, `one changed byte or one renamed file changes it`.
- [ ] **Step 2:** Run `pnpm --filter lobby test sessions`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the session service`.

### Task 89: Running `host.js`

The page nobody sees that runs a microapp's `host.js` on the host's machine, with the same permissions as the microapp's page (decision 5). Electron.

**Files:**
- Create: `apps/lobby/src/main/host/host-page.ts`, `host-page.test.ts`, `apps/lobby/test/e2e/host-page.spec.ts`
- Modify: `apps/lobby/src/main/host/scheme.ts` (serves `/_lobby/host.html` for a microapp that declares shared sessions), `callers.ts` (a host page's frame is a `microapp` caller), `apps/lobby/src/preload/lobby.ts`, `docs/security/threat-model.md` (rows 31 and 62), `docs/architecture.md`

**Interfaces:**
- Consumes: `HostRunner` and `Sessions` from Task 88.
- Builds on (merged): `createBackgroundPages`, `guard`, `policyFor`, `siteOf`, `callerCheck`, `handleFor`, `networkGuard`.
- Produces:

```ts
export interface HostPages extends HostRunner {
  microappOf(frame: WebFrameMain | null): string | undefined;
  sessionOf(frame: WebFrameMain | null): SessionId | undefined;      // only a host page's own main frame has one
  processes(): Map<number, string>;                                  // for the usage numbers
}
export function createHostPages(deps: { registry: MicroappRegistry; preload: string; loadTimeoutMs: number }): HostPages;
```

`start` makes a view attached to no window, with the web preferences of a background page plus one more argument, `--lobby-surface=host`, and loads `lobby-app://m-<id>/_lobby/host.html`. The scheme handler answers that address with one fixed document whose only content is a script tag for `/host.js`, under the microapp's usual policy, so the page has an opaque origin and is held to its own site. It resolves once the script has run without throwing, and refuses with "This microapp's host.js could not start." if it throws or `loadTimeoutMs` passes. The page lives exactly as long as its session: `stop`, the session ending, the microapp being removed or the page crashing each destroy it, and a crash ends the session with words that say so.

The host page is the same caller as its microapp's page: `callerCheck` names its frame `{ kind: "microapp", id }`, so every call on `window.lobby` is checked against the same switches, the network guard gives it the outside addresses its microapp holds and no others, and an agent task or a direct command it starts is the microapp's own, with the same prompts and the same cap. It gets nothing extra. With `--lobby-surface=host` the preload adds `window.lobby.host`, which the main process accepts only from a frame `sessionOf` knows. Two things a host page does not get, because no page but a full page gets them: the camera and the microphone (decision 16 of stage 3), and registering a tool.

- [ ] **Step 1: Write the failing tests**, Electron mocked as `background.test.ts` does: `start loads the fixed host document for the microapp and resolves when host.js has run`, `a host.js that throws refuses the start and leaves no view`, `a host.js that never finishes loading is refused after loadTimeoutMs`, `stop destroys the view, and a second stop does nothing`, `a crash ends the session`, `the web preferences are a background page's, with the host argument`, `a host page's frame is its microapp's caller, and sessionOf knows only that frame`. End to end, in `host-page.spec.ts` with `session-probe`: `host.js holds exactly what its microapp's switches allow` (with `agent-read` on and `commands` off, an agent task starts and a command is refused, and switching them over swaps the two), `host.js reaches a granted address and no other`, `the host page gets no camera or microphone and registers no tool`, `host.js reads and writes its microapp's state`, `window.lobby.host is refused from the microapp's own page`.
- [ ] **Step 2:** Run `pnpm --filter lobby test host-page`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests, `typecheck` and `pnpm --filter lobby e2e`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: running host.js`.

### Task 90: Session calls in the library

**Files:**
- Modify: `apps/lobby/src/shared/library.ts`, `shared/ipc.ts`, `apps/lobby/src/main/host/library.ts`, `apps/lobby/src/main/sessions/settings.ts` (the remembered yes), `apps/lobby/src/preload/lobby.ts`, `templates/microapp/lobby.d.ts` (generated), `apps/lobby/src/main/index.ts`, `apps/lobby/test/library-types.test.ts` and the e2e tests that list the library's names; `docs/security/threat-model.md` (rows 38 and 64)
- Create: `apps/lobby/test/e2e/shared.spec.ts`

**Interfaces:**
- Consumes: `Sessions` from Task 88; `HostPages` from Task 89.
- Produces, on `window.lobby`:

```ts
shared: {                                                   // a microapp's page or widget
  open(): Promise<{ ok: true } | { ok: false; reason: string }>;
  current(): Promise<SharedNow | undefined>;
  send(data: JsonValue, opts?: { fast?: boolean }): Promise<{ ok: true } | { ok: false; reason: string }>;
  onMessage(cb: (data: JsonValue) => void): () => void;     // what host.js sent this person
  onChange(cb: (now: SharedNow | undefined) => void): () => void;
  leave(): Promise<void>;
};
host: {                                                     // only in the page that runs host.js
  people(): Promise<{ participant: number; name: string }[]>;
  onJoin(cb: (person: { participant: number; name: string }) => void): () => void;
  onLeave(cb: (participant: number) => void): () => void;
  onMessage(cb: (from: number, data: JsonValue) => void): () => void;
  send(to: number | "all", data: JsonValue, opts?: { fast?: boolean }): Promise<{ ok: true } | { ok: false; reason: string }>;
  remove(participant: number): Promise<void>;
  end(): Promise<void>;
};
export interface SharedNow { role: "host" | "guest"; you: number; state: "live" | "reconnecting"; people: { participant: number; name: string }[] }
```

Both are registered with `handleFor("microapp", ...)`; `host` is also refused unless the frame is a host page's (`HostPages.sessionOf`), and `shared` is refused from a host page, so each side is refused from the other's frame. The first time a microapp calls `shared.open()`, Lobby shows a macOS dialog, "<name> wants to open sessions that other people can join.", with "Not now" (the default) and "Allow", and nothing touches the relay unless the person allows it (decision 17). Their yes is kept in `sessions.json` for that microapp, and is forgotten when its `shared-sessions` switch goes off, when it is updated, and when it is removed; until then `open` goes ahead without asking. A page never joins a session by itself: joining starts from an invitation the person gives Lobby (Task 93). `open` is refused from a page loaded unseen for a tool call. A name in `people` and anything in a message are other people's words; the types say so in their comments, which reach `lobby.d.ts`. No call gives a page or `host.js` the key, the invitation, the relay's address or anyone's network address. The dialog's stand-in for tests, `LOBBY_TEST_SESSION_ANSWER`, is honoured only by an app that is not packaged.

**Changed on 2026-12-10** by the product owner ([ADR 0052](../../adr/0052-a-page-copies-its-sessions-invitation-without-seeing-it.md)): a page can copy its session's invitation with `shared.copyInvitation()`. The main process writes it to the clipboard, only on the person's click and only for the host's own widget or page, and the page gets back `{ ok }` or a reason, never the invitation. So no call still gives a page or `host.js` the invitation itself. The first-open question is Lobby's own ask window since [ADR 0053](../../adr/0053-the-first-open-of-a-session-asks-in-lobbys-own-dialog.md).

- [ ] **Step 1: Write the failing end-to-end tests**, with `session-probe` and a relay on loopback: `the first open asks, and Not now opens nothing and no socket`, `Allow starts host.js and current() says host`, `a second open does not ask again`, `switching shared-sessions off and on, an update, and a remove each make the next open ask again`, `a message from the page reaches host.js and its answer reaches the page`, `shared is refused from the host page and host from the page, each also when the call is sent by hand`, `open from a page loaded for a tool call is refused`, `no page and no host.js can read the session's key`, `leave ends the session and current() is undefined`, `a packaged app never takes the test answer`.
- [ ] **Step 2:** Run `pnpm --filter lobby e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement, and regenerate `lobby.d.ts` with its script. Run the unit suite, `typecheck` and the end-to-end tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: session calls in the library`.

### Task 91: Saying so when sessions meet acting work

Decision 7 keeps a microapp's acting tasks and commands while it is in a session, and decision 5 gives `host.js` the same. Lobby cannot tell whose words reach that work, so it says so where the person decides. No Electron.

**Files:**
- Modify: `apps/lobby/src/main/microapps/words.ts`, `words.test.ts`, `check.ts`, `check.test.ts`, `apps/lobby/src/main/microapps/agent.test.ts`, `docs/microapps/guide.md` and `skill/SKILL.md` (the code's row and one sentence), `docs/security/threat-model.md` (row 31)

**Interfaces:**
- Consumes: the `shared-sessions` permission from Task 87; the calls of Task 90.
- Builds on (merged): `wordsFor`, `Weight`, `CheckCode`, the rule that `data` is refused on an acting task.
- Produces: `mixWords(m: Pick<Microapp, "name">, asks: PermissionKey[]): string | undefined`, which gives "<name> can be in a session with other people while it runs tasks that change files, or commands. What those people send it could steer that work." with the strongest weight when the asks hold `shared-sessions` together with `agent-act` or `commands`, and `undefined` otherwise. `CheckCode` gains `"sessions-with-acting"`, a warning with the same sentence. The import review and a microapp's settings show `mixWords` above the switches whenever it applies (the pages are stage 3's Tasks 64 and 65 and stage 4's Task 101; this task gives them the words).

- [ ] **Step 1: Write the failing tests:** `a microapp asking for shared sessions with acting tasks or commands gets the combined warning`, `shared sessions with agent-read alone gets none`, `check reports sessions-with-acting as a warning and still passes`, `data still never reaches an acting task, in a session or out` (the existing refusal, run once with the microapp in a session).
- [ ] **Step 2:** Run `pnpm --filter lobby test words check agent guide`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the unit suite and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a warning when sessions meet acting work`.

### Task 92: A guest without the microapp

**Files:**
- Create: `apps/lobby/src/main/sessions/transfer.ts`, `transfer.test.ts`
- Modify: `apps/lobby/src/main/sessions/service.ts`, `service.test.ts`, `apps/lobby/src/main/microapps/installed.ts` (`Source` gains `{ kind: "session"; digest: string }`), `importer.ts` and their tests, `docs/security/threat-model.md` (row 32)

**Interfaces:**
- Consumes: `Sessions`, `folderDigest` and the sealed link of Task 88; `Invitation` from Task 81.
- Builds on (merged): `Importer.stageFolder`, `Importer.stageGit`, `Staged`, `copyIn`'s limits (50 MB and 2,000 files, decision 27 of stage 3), `checkFolder`.
- Produces:

```ts
export type JoinStep =
  | { step: "ready" }                                         // installed at the host's version
  | { step: "review"; staged: Staged }                        // approve it the normal way, then join again
  | { step: "refused"; reason: string };
export function prepareJoin(deps: { installed: InstalledMicroapps; importer: Importer; digestOf(id: string): Promise<string>; fetch: FetchFromHost }, invitation: Invitation): Promise<JoinStep>;
export type FetchFromHost = (invitation: Invitation, intoDir: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
export function sendFolder(dir: string, send: (chunk: Uint8Array) => Promise<void>): Promise<void>;    // the host's side
```

`prepareJoin` compares the invitation's digest with the guest's installed copy. If they match, the guest is ready. If the invitation names a git source, the microapp is staged with `stageGit` and the staged copy's digest must equal the invitation's. Otherwise the guest's Lobby connects to the session as a visitor that `host.js` never hears of, asks for the folder, and the host's Lobby sends it sealed in reliable chunks of 32 KB, at no more than half the rate the relay allows so the session's own messages still pass: only the session's own microapp, only once to each visitor, and only while the session is live. The guest's side writes into a new folder under `staging/`, enforces the import limits while the bytes arrive, refuses any path that is not a plain relative path inside that folder, and then calls `stageFolder` with the `session` source. A staged copy whose digest is not the invitation's is discarded with "What arrived is not the microapp this invitation names." Nothing of the microapp runs, and nothing is granted, until the person approves the normal review; an update of a microapp they already have keeps their state and holds added permissions off, as every update does. After approval the person joins again with the same invitation.

- [ ] **Step 1: Write the failing tests:** `a guest with the same digest is ready and nothing is fetched`, `a published microapp is staged from its git source and must match the digest`, `a microapp that arrives through a session is staged and nothing of it runs before approval`, `what arrives with another digest is discarded with Lobby's own words`, `a folder over 50 MB or 2,000 files is stopped while it arrives`, `a path with .. or an absolute path is refused and nothing is written outside staging`, `the host sends only its session's own microapp, once to each visitor`, `a visitor is never announced to host.js`, `a guest with another version is staged as an update and keeps their state`.
- [ ] **Step 2:** Run `pnpm --filter lobby test transfer sessions importer`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the unit suite and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a microapp that travels through a session`.

### Task 93: Channels for sessions

The calls Lobby's own pages will use. No page is built here.

**Files:**
- Create: `apps/lobby/src/main/settings/sessions.ts`, `sessions.test.ts`
- Modify: `apps/lobby/src/shared/types.ts`, `shared/ipc.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/preload/lobby.ts` (the board's calls), `apps/lobby/src/main/index.ts`, `apps/lobby/test/e2e/settings-view.spec.ts` (its list of names), `docs/security/threat-model.md` (rows 46 and 64)

**Interfaces:**
- Consumes: `Sessions` and `SessionSettings` from Task 88; `prepareJoin` and `JoinStep` from Task 92; `readInvitation` from Task 81; `HostPages` from Task 89.
- Builds on (merged): the settings channels of stage 3 and their `handleFor("settings", ...)` pattern, `Importer.onRemove`.
- Produces, on `window.lobbySettings.sessions`, each registered for the settings view only: `settings()` (the relay's address, whether an access key is set and never the key, relay-only, the discovery address, the name), `setSettings(patch)`, `readInvitation(text)` (the microapp's id and name, the relay's host, and whether the person has it at that version; never the key), `join(text, name)` giving `{ ok: true } | { review: Staged } | { ok: false; reason }`, `list()` (each open session's microapp, role, state and people), `copyInvitation(microapp)` (the main process puts the text on the clipboard itself and returns nothing), `remove(microapp, participant)` and `leave(microapp)`. On the board page, for the header of an open microapp: `window.lobbyBoard.session(microapp)` (role, state and people), `copyInvitation(microapp)`, `removeFromSession(microapp, participant)` and `leaveSession(microapp)`, each registered for the board only.

`index.ts` creates the settings, the session service and the host pages, passes `importer.removing`, registers `sessions.leave(id)` first among the importer's `onRemove` listeners, and calls `closeAll` at quit inside the existing wait. A loopback relay is allowed only when the app is not packaged and `LOBBY_TEST_RELAY` is set.

- [ ] **Step 1: Write the failing tests:** `every session channel is refused from a microapp's page, a host page and the wrong one of board and settings`, `settings() never returns the access key`, `readInvitation never returns the key`, `copyInvitation puts the text on the clipboard and returns nothing to the page`, `join with text that is not an invitation gives Lobby's own words`, `join for a microapp the person lacks gives a review and joins nothing`, `removing a microapp ends its session first`, `quitting leaves no relay link open`.
- [ ] **Step 2:** Run `pnpm --filter lobby test sessions` and the end-to-end tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the unit suite, `typecheck` and the end-to-end tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: channels for shared sessions`.

### Task 94: What a microapp's own peer connection can reach

Decision 11 leaves a microapp's page its own peer connections. This task finds out exactly what that leaves open, so the threat model says it and the person can be told. A probe: it changes no protection.

**Files:**
- Create: `apps/lobby/test/e2e/peer-probe.spec.ts`, `docs/experiments/10-peer-connections.md`
- Modify: `apps/lobby/test/fixtures/microapps/` (a `peer-probe` fixture, and the tests that list every fixture), `docs/security/threat-model.md` (row 63, the camera rows 18 and 29, and the network row 21), `apps/lobby/src/main/microapps/words.ts` and `words.test.ts` (the camera's and the microphone's words gain "and it can send what it captures to other machines")

**Interfaces:**
- Consumes: the records from Task 78.
- Builds on (merged): the network guard's notes on what it does not see; Task 69 of stage 3, whose probe of `WebTransport` this task carries out.

- [ ] **Step 1: Write the probe** as tests that record and never fail on what they find: for a widget, a full page, a camera page with its own origin and a page loaded unseen, whether `RTCPeerConnection`, a data channel between two probes on one machine, a media track sent over one, and `WebTransport` to a loopback server each work, and whether any of them reaches `webRequest` or the network guard.
- [ ] **Step 2:** Run it. Write `10-peer-connections.md`: one line per surface and route with what was seen, first line `Result: RECORDED`.
- [ ] **Step 3:** Rewrite row 63 and the lines of rows 18, 21 and 29 that it touches from what was seen, as Not defended and accepted by the product owner on 2026-12-02 (decision 11). Change the camera's and microphone's words so the import review says a capture can leave the machine. Run the unit suite. Expected: PASS.
- [ ] **Step 4:** Commit with message `docs: what a microapp's own peer connection can reach`.

### Task 95: Two Lobbys and a relay on one machine

The whole path of Parts A to C, end to end, with no page of Lobby's own.

**Files:**
- Create: `apps/lobby/test/e2e/sessions.spec.ts`, `apps/lobby/test/e2e/two-lobbys.ts` (the helper that starts the relay and two apps)
- Modify: `apps/lobby/test/fixtures/microapps/session-probe/` (a `host.js` that keeps a shared counter and tells everyone when it changes)

**Interfaces:**
- Consumes: the relay from Task 82; the library's calls from Task 90; the rule of Task 91; `prepareJoin` from Task 92; the channels from Task 93.

The helper starts the relay named by `LOBBY_RELAY_BIN` on a loopback port, puts a small pass-through of its own in front of it (Node's `net`, so a test can cut every connection without stopping the relay), and starts two apps with their own `LOBBY_USER_DATA` and `LOBBY_TEST_RELAY`. One has `session-probe` installed; the other does not.

- [ ] **Step 1: Write the failing tests:** `a host opens a session and a guest who lacks the microapp is offered it through the normal review`, `after approving, the guest joins and both see two people`, `a change made by the guest reaches the host's page and back through host.js`, `the host removes the guest, whose page is told the session ended`, `the host quitting ends the session for the guest`, `cutting both connections for five seconds reconnects both, and no change is lost or applied twice`, `restarting the relay, which forgets the session, ends it for both with words that say so`, `stopping the relay for good ends the session for both after thirty seconds`, `with the permission switched off mid-session the session ends`.
- [ ] **Step 2:** Run `pnpm --filter lobby e2e`. Expected: FAIL only where a task above left a gap; fix the gap in the file that owns it.
- [ ] **Step 3:** Run it five times in a row. Expected: PASS each time.
- [ ] **Step 4:** Commit with message `test: two Lobbys and a relay on one machine`.

## Part D: Direct connections

Built now, without waiting for experiment 5 (decision 15). The experiment's two-network run is still owed, and Task 105 is the first real one. What a real run can still change:

| A run across two networks says | Then |
|---|---|
| Direct between two home networks, and a blocked network stays on the relay | Nothing changes |
| Direct works, but the fast channel is no quicker than the relay | The guide's chapter (Task 103) says when fast messages are worth it |
| No direct connection between the two networks | The relay alone carries the session, as built. The product owner decides whether direct connections stay in v1 or move to the design's later list, because the fast game depends on them |

### Task 96: The page that holds direct connections

A peer connection exists only in a page (experiment 5's finding), so Lobby keeps one page of its own for them. Electron.

**Files:**
- Create: `apps/lobby/src/main/host/transport.ts`, `transport.test.ts`, `apps/lobby/src/renderer/transport/index.html`, `transport.ts`, `apps/lobby/src/preload/transport.ts`, `apps/lobby/test/e2e/transport.spec.ts`
- Modify: `apps/lobby/src/main/host/callers.ts` (`Caller` gains `{ kind: "transport" }`), `apps/lobby/electron.vite.config.ts`, `docs/security/threat-model.md` (row 65), `docs/architecture.md`

**Interfaces:**
- Consumes: `Kind` and `Participant` from Task 79; `SessionSettings.discovery` from Task 88.
- Produces:

```ts
export type Signal = { t: "offer" | "answer"; sdp: string } | { t: "candidate"; candidate: string; mid: string | null; index: number | null };
export interface Transport {
  connect(session: SessionId, peer: Participant, as: "caller" | "callee"): void;
  signal(session: SessionId, peer: Participant, s: Signal): void;              // what the other end sent
  send(session: SessionId, peer: Participant, kind: Kind, sealed: Uint8Array): boolean;   // false when not direct
  close(session: SessionId, peer?: Participant): void;
  on(e: {
    signal(session: SessionId, peer: Participant, s: Signal): void;            // to pass to the other end
    data(session: SessionId, peer: Participant, kind: Kind, sealed: Uint8Array): void;
    state(session: SessionId, peer: Participant, s: "direct" | "failed" | "closed"): void;
  }): void;
}
export function createTransport(deps: { preload: string; discovery(): string | undefined }): Transport;
```

The page is Lobby's own code, loaded from Lobby's own files in a view attached to no window. It exists only while some session has a peer to connect to, and is destroyed when the last one closes, so it costs nothing while no session is open (ADR 0020). Each peer gets one peer connection with two data channels: `reliable`, ordered, and `fast`, unordered with no retransmits. The address-discovery service is the setting, whose default is the public one of decision 9, and with the setting empty only the machines' own addresses are offered. It is contacted only while a direct connection is being made, never at start and never with relay-only on. The page has no `window.lobby`: its preload gives it the calls above and nothing else, registered with `handleFor("transport", ...)`. Everything it carries is already sealed, and it is never given the key, an invitation or a plain message.

- [ ] **Step 1: Write the failing tests:** `no page exists before the first connect, and none after the last close`, `the page is a transport caller and every other channel refuses it`, `a microapp's page calling a transport channel is refused`, `the transport page never receives the key or plain text` (every argument that crosses to it, recorded over a whole session, is a signal or sealed bytes). End to end, two transports on one machine with no discovery service: `two ends reach direct and bytes sent reliable arrive in order`, `bytes sent fast arrive on the fast channel`, `closing one end tells the other`.
- [ ] **Step 2:** Run `pnpm --filter lobby test transport`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests, `typecheck` and the end-to-end tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the page that holds direct connections`.

### Task 97: Direct first, the relay as the fallback

**Files:**
- Create: `apps/lobby/src/main/sessions/direct.ts`, `direct.test.ts`
- Modify: `apps/lobby/src/main/sessions/service.ts`, `service.test.ts`, `apps/lobby/src/shared/library.ts` and the generated `lobby.d.ts` (`SharedNow` gains `path: "direct" | "relay"`), `apps/lobby/src/main/settings/sessions.ts`, `apps/lobby/src/main/microapps/words.ts`, `docs/security/threat-model.md` (row 35)

**Interfaces:**
- Consumes: `Transport` and `Signal` from Task 96; `Sessions`, `RelayLink` and `SessionSettings.relayOnly` from Task 88; the channels from Task 93.
- Produces: `directWords(): string`, "If you connect directly, the other people in this session, and the service that helps machines find each other, can see your network address. You can stay on the relay in settings."; `Sessions.join` gains a third argument, `{ sawAddressNotice: boolean }`.

The shape is a star: each guest connects to the host and to nobody else. A session is live on the relay first. Then, unless relay-only is on at either end, the two Lobbys exchange signals as sealed reliable messages the microapp never sees, and try for a direct connection for up to 10 seconds. Once both channels are open, that pair's messages go direct and the relay link stays up, pinged and idle. If the direct connection closes or fails, the pair is back on the relay with the next message. A reliable message is never lost or delivered twice across a switch: both paths carry the same sealed streams, so the acknowledgements and the counters of Task 88 cover a message whichever path it took. On the relay, a fast message is sent as it is, without the speed. `join` refuses with `directWords` unless relay-only is on or `sawAddressNotice` is true, so no person's address is shown to another before they were told (design 6.8).

- [ ] **Step 1: Write the failing tests**, with a scripted transport: `a session is live on the relay before any direct attempt`, `when both channels open, messages go direct and none goes to the relay`, `with relay-only on, no peer connection is ever made`, `with relay-only on, the discovery service is never contacted`, `a direct connection that fails leaves the pair on the relay`, `a direct connection that closes mid-session falls back and no reliable message is lost or repeated`, `signals travel sealed and never reach host.js or a page`, `a guest connects to the host only`, `join without the address notice is refused, and with relay-only it is not needed`.
- [ ] **Step 2:** Run `pnpm --filter lobby test direct sessions`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the unit suite and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: direct connections, with the relay as the fallback`.

### Task 98: Direct connections on one machine, and eight players

**Files:**
- Modify: `apps/lobby/test/e2e/sessions.spec.ts`, `two-lobbys.ts`
- Create: `apps/lobby/test/e2e/eight.ts`, `docs/experiments/eight-players.md`

**Interfaces:**
- Consumes: the helper and tests of Task 95; the direct path of Task 97.

- [ ] **Step 1: Write the failing tests:** `the guest's path becomes direct`, `with relay-only on at the guest, the path stays relay and no peer connection is made`, `stopping the direct connection mid-session falls back to the relay and the counter is still right`, `stopping the relay while direct leaves the session running`.
- [ ] **Step 2:** Run `pnpm --filter lobby e2e`. Expected: FAIL, then PASS once any gap is fixed in the file that owns it.
- [ ] **Step 3: Measure eight players.** `eight.ts` starts one host and seven guests on the build machine, each sending a fast message 30 times a second for 60 seconds, once direct and once relay-only. Write into `eight-players.md` the median and 95th percentile delay from one guest to another on each path, the messages lost, and the host's processor use; first line `Result: PASS` if eight stay connected and the 95th percentile direct delay is under 50 ms, else `Result: FAIL` with the largest count that passes. One machine says nothing about real networks: the file says so, and Task 105 is the real test.
- [ ] **Step 4:** Commit with message `test: direct connections on one machine, and eight players`.

## Part E: Pages, the guide, the proof and the review

### Task 99: The mockup of the stage 4 pages

**Files:**
- Create: `docs/mockups/sessions.html`
- Modify: `design/components.css` (only if a new piece is needed)

**Interfaces:**
- Produces: the approved look of three things. Session settings: the relay's address, the access key, "stay on the relay", the address-discovery service and the name other people see. Joining: where an invitation is pasted, what it shows before anything happens (the microapp's name as another person's words, the relay's host, the address notice), the import review when the person lacks the microapp, and the name field. In a session: on an open microapp's header, that it is in a session, who is here, "Copy invitation" and removing someone for the host, and leaving or ending.

- [ ] **Step 1:** The colleague draws `sessions.html` with the design system's tokens and pieces.
- [ ] **Step 2:** The product owner approves it, or says what to change.
- [ ] **Step 3:** Commit with message `docs: the mockup of the session pages`.

### Task 100: Session settings

**Prerequisite:** Task 99's mockup is approved.

**Files:**
- Modify: the settings view's page files, `apps/lobby/test/e2e/settings-view.spec.ts`

**Interfaces:**
- Consumes: `window.lobbySettings.sessions` from Task 93; the mockup from Task 99.

- [ ] **Step 1: Write the failing end-to-end tests:** `the session settings show the relay's address and never the access key`, `an address Lobby refuses shows Lobby's reason and is not saved`, `typing an access key saves it and shows only that one is set`, `stay on the relay is a switch that survives a restart`, `with no relay set the page says sessions need one`, `your name is saved and refuses an empty name`, `the address-discovery field saves, and empty means none is used` (the last two added on 2026-12-07: the mockup task named both, and no test did).
- [ ] **Step 2:** Build the page to the mockup. Every piece of text from outside is put on the page as text. Run the end-to-end tests. Expected: PASS.
- [ ] **Step 3:** Commit with message `feat: session settings`.

### Task 101: Joining with an invitation

**Prerequisite:** Task 99's mockup is approved.

**Files:**
- Modify: the settings view's page files, `apps/lobby/test/e2e/sessions.spec.ts`

**Interfaces:**
- Consumes: `readInvitation`, `join` and the review step from Task 93; a link's invitation from Task 108; the import review page of stage 3, from Task 64 of that plan; the mockup from Task 99.
- If Part D is built, the address notice of that part is shown here too.

- [ ] **Step 1: Write the failing end-to-end tests**, with two Lobbys: `pasting an invitation shows the microapp's name as plain text and the relay's host, and joins nothing yet`, `text that is not an invitation shows Lobby's own words`, `a guest who lacks the microapp sees the normal import review, and after approving joins`, `joining opens the microapp's page in the session`, `an invitation to a session that ended says so and imports nothing`, `the name field refuses an empty name and trims a long one`, `a name someone already uses shows Lobby's words and lets the person pick another`, `an invitation that arrived as a link is already filled in, and nothing has joined`. With Part D built: `the address notice is shown before Join, and not with stay on the relay on`.
- [ ] **Step 2:** Build it to the mockup. Run the end-to-end tests. Expected: PASS.
- [ ] **Step 3:** Commit with message `feat: joining a session with an invitation`.

### Task 102: Inviting, and who is here

**Prerequisite:** Task 99's mockup is approved.

**Files:**
- Modify: the board page's header for an open microapp, `apps/lobby/test/e2e/sessions.spec.ts`

**Interfaces:**
- Consumes: `window.lobbyBoard.session`, `copyInvitation`, `removeFromSession` and `leaveSession` from Task 93; the mockup from Task 99.

- [ ] **Step 1: Write the failing end-to-end tests:** `an open microapp in a session shows who is here, each name as plain text`, `Copy invitation puts an invitation on the clipboard that the other Lobby can join with`, `the host removes a guest and the list updates on both sides`, `where the host removes someone, the page says they can join again while the invitation exists`, `a guest sees Leave and no Remove`, `ending the session clears the header on both sides`, `the board page never holds the invitation's text`.
- [ ] **Step 2:** Build it to the mockup. Run the end-to-end tests. Expected: PASS.
- [ ] **Step 3:** Commit with message `feat: inviting people, and who is in a session`.

### Task 103: The guide's chapter on shared sessions

Decision 34 of stage 3 left this chapter for now.

**Files:**
- Modify: `docs/microapps/guide.md`, `docs/microapps/skill/SKILL.md`, `apps/lobby/test/guide.test.ts`

**Interfaces:**
- Consumes: the calls of Task 90 as they stand in `templates/microapp/lobby.d.ts`; the permission's words from Task 87; `mixWords` from Task 91.
- If Part D is built first, the chapter also covers `SharedNow.path`; if it is built later, that task adds the paragraph.

The chapter covers: declaring shared sessions and the `host.js` file; what `host.js` is (the session's one source of truth, on the host's machine, with `window.lobby.host` beside everything its page has); the page's side; a whole worked example small enough to read, a shared counter; reliable and fast messages and when each fits; the worked pattern design 6.11 asks for, sending positions fast and smoothing between updates so other players move without jumping; that names and messages are other people's words, put on the page as text and given to an agent only as `data`, and never built into a prompt, a command or a file path, because a microapp that holds acting tasks or commands keeps them in a session and Lobby cannot tell whose words reach them (decision 7); what `host.js` may do, which is what its microapp's switches allow; what a guest sees when they lack the microapp; and the limits (message size and rate, and that a removed guest can come back).

- [ ] **Step 1: Write the failing tests:** the existing `every call in lobby.d.ts is named in the guide` now fails for the new calls; add `the guide's host.js and page example pass check as a microapp` (the test writes the example's files into a temp folder and runs `checkFolder`), and `SKILL.md is still the guide after its header`.
- [ ] **Step 2:** Run `pnpm --filter lobby test guide`. Expected: FAIL.
- [ ] **Step 3:** Write the chapter. Run the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `docs: the guide's chapter on shared sessions`.

### Task 104: The proof game, generated from the guide alone

Design 6.11. An original game: two or more players, each seeing the others move around a shared map. It must not be a recreation of an existing game.

**Files:**
- Create: `examples/proof-game/` (what the agent wrote, unchanged), `docs/experiments/proof-game.md`

**Interfaces:**
- Consumes: the guide from Task 103; the path proven in Task 95.
- If Part D is built, the game is also played over a direct connection.

- [ ] **Step 1: Stop and ask the product owner** to start a fresh session of their own agent that is given only `docs/microapps/guide.md` and one paragraph describing the game, in a folder made by `lobby create`. It declares shared sessions and at least one tool.
- [ ] **Step 2:** Run `pnpm --filter lobby cli check examples/proof-game --tools`. Expected: `ok`. Each thing the agent got wrong is written into `proof-game.md` beside the sentence of the guide that misled it or was missing, and the guide is fixed in a commit of its own.
- [ ] **Step 3:** Import it in two Lobbys on one machine with a relay on loopback, as Task 95's helper does, and play it: both players see each other move. Write what was seen into `proof-game.md`, first line `Result: PASS` or `Result: FAIL`.
- [ ] **Step 4:** Commit with message `feat: the proof game`.

### Task 105: A relay of the product owner's own, and a game across two networks

The v1 success condition of design section 9.

**Files:**
- Create: `docs/experiments/stage-4-play.md`

**Interfaces:**
- Consumes: the container and the guide to deploying it from Task 84; joining from Task 101; inviting from Task 102; the game from Task 104.

- [ ] **Step 1: Stop and ask the product owner** to deploy a relay in their own cloud by following `docs/relay/deploy.md` as written, with an access key, and to note anything the guide left out.
- [ ] **Step 2:** The product owner hosts the proof game and one other person, on a different network, joins with the invitation. They play one session.
- [ ] **Step 3:** Write into `stage-4-play.md`: whether the guest lacked the game and got it through the session, each player's path (direct or relay), whether the product owner judged the other player's movement smooth enough to play, and anything that went wrong. First line `Result: PASS` only if the session ran, and, with Part D built, at least one player was connected directly. No address, name or invitation goes into the file.
- [ ] **Step 4:** Fix `deploy.md` where it fell short. Commit with message `docs: a session across two networks`.

### Task 106: The main relay

Waits for the product owner's answer to decision 1.

**Files:**
- Create: `docs/relay/main-relay.md` (who runs it, where, what is logged and for how long, and the terms a person accepts by using it)
- Modify: `apps/lobby/src/main/index.ts` (the default relay's address, and the default discovery address if the project runs one), `apps/lobby/src/main/sessions/settings.test.ts`, `docs/security/threat-model.md` (open item 8 and rows 37 and 38), `docs/adr/0027-the-relay-its-limits-and-its-tls.md`

**Interfaces:**
- Consumes: the container from Task 84; the load test's numbers from Task 85.

- [ ] **Step 1: Stop and ask the product owner** who operates the main relay and on what terms, if decision 1 has not been followed by an answer. Write `main-relay.md` from the answer.
- [ ] **Step 2:** Whoever they name deploys it from the same image and guide as anyone else, with the caps of decision 2 and no access key.
- [ ] **Step 3: Write the failing test** `with nothing set, the relay is the main relay, and Lobby still opens no socket until a session is opened or joined`. Set the default. Run the unit suite and the end-to-end tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the main relay is the default`.

### Task 107: Security review and the stage check

**Files:**
- Create: `docs/experiments/stage-4-check.md`
- Modify: `docs/security/threat-model.md`

**Interfaces:**
- Consumes: the records from Task 78; the wire from Task 79; sealing from Task 80; the invitation from Task 81; the relay from Task 82, Task 83, Task 84 and Task 85; the client from Task 86; the permission from Task 87; the service from Task 88; `host.js` from Task 89; the library from Task 90; the rule from Task 91; the transfer from Task 92; the channels from Task 93; the peer rule from Task 94; the proof on one machine from Task 95; direct connections from Task 96, Task 97 and Task 98, if built; the pages from Task 99, Task 100, Task 101 and Task 102; the guide from Task 103; the game from Task 104; the play from Task 105; the main relay from Task 106; invitation links from Task 108; the relay's TLS from Task 109; the bounded WebSocket client from Task 110.

- [ ] **Step 1:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`, and `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test` in `relay/`. Expected: all pass. Run the privacy check. Expected: no output.
- [ ] **Step 2: Measure the core** as the stage 3 check does, with an empty board and no session, against ADR 0020's limits; then once more with one session open, reported as a number and not held to the limit.
- [ ] **Step 3: Security review, by a reviewer who did not write the code.** Give the reviewer the threat model and this stage's diff, not a summary. The reviewer reads `seal.ts` line by line against Task 80's paragraph; checks that every row this stage made Planned names a test that exists and asserts what the row claims; and tries, at least: reading or changing a session from the relay's seat; replaying, reordering and re-addressing frames; a relay that lies about who sent what; opening a session past each cap, and from many addresses in one /64; a guest reaching another guest; a page or a `host.js` reading the key, an invitation or anyone's address; `host.js` doing anything its microapp's switches do not allow, or getting the camera, the microphone or a tool of its own; `data` reaching an acting task in a session; a `lobby:` link that joins, imports or connects by itself; a relay reached without its certificate being checked; a folder sent through a session that escapes staging, runs before approval or differs from its digest; an invitation that makes Lobby connect somewhere it should not; Lobby opening any socket with no session; and the transport page learning anything but sealed bytes. A Planned row whose test is missing or weaker than the row, or a way around a rule, stops the stage: fix it and review again. Every other finding goes into `stage-4-check.md` as fixed, or as accepted by the product owner. The reviewer also reads what decisions 5, 7, 9, 11 and 17 left open and checks that the threat model says each plainly, with what a person can do about it. Rows that passed become Tested.
- [ ] **Step 4: Stop and ask the product owner** to read what the review accepted on their behalf, and to say whether the stage is done.
- [ ] **Step 5:** The orchestrator updates the README's stage line. Commit with message `docs: stage 4 check`.

## Part F: Added at the review

### Task 108: Invitation links

Decision 4: an invitation is also a link, and Lobby is the program macOS opens for it.

**Files:**
- Create: `apps/lobby/src/main/sessions/links.ts`, `links.test.ts`, `apps/lobby/test/e2e/links.spec.ts`
- Modify: `apps/lobby/src/main/index.ts`, `apps/lobby/src/main/settings/sessions.ts`, `apps/lobby/src/preload/settings.ts`, `docs/security/threat-model.md` (row 66), `docs/architecture.md`

**Interfaces:**
- Consumes: `readInvitation` from Task 81; the channels from Task 93.
- Produces:

```ts
export interface Links {
  take(url: string): { ok: true } | { ok: false; reason: string };       // from the system's open-url event, or the command line
  pending(): string | undefined;                                          // the last invitation a link brought, until the join step takes it
  clear(): void;
}
export function createLinks(deps: { openJoinStep(): void }): Links;
```

and `window.lobbySettings.sessions.pendingInvitation()`, for the settings view only, which gives the same summary `readInvitation` gives and never the key.

A link is the invitation's own text, `lobby:join#…`. `take` accepts only that form, reads it with `readInvitation`, keeps it as the pending invitation and opens the join step with it filled in. It joins nothing, imports nothing and opens no socket: the person presses Join as if they had pasted it (Task 101 builds that step; until it exists the pending invitation is read through the channel). A second link replaces the first. Text that is not an invitation gives Lobby's own words and keeps nothing. Lobby asks the system for a single instance, so a link opened while Lobby runs reaches the running one, and one opened while Lobby is closed is taken after start. Lobby registers itself for `lobby:` links only when it is a packaged app, at start, and never in a test or an unpackaged run; the repository has no packaging yet, so the task that adds it declares the scheme in the app's own description as well. A link can come from any web page or program, which is why it can do nothing by itself (row 66).

- [ ] **Step 1: Write the failing tests:** `a lobby link joins nothing by itself` (no socket, no import, no session after `take`), `take keeps the invitation and opens the join step`, `a link that is not an invitation shows Lobby's own words`, `a second link replaces the first`, `pendingInvitation never returns the key and is refused from every frame but the settings view`, `an unpackaged app registers nothing with the system`. End to end: `a link given on the command line is pending after start`, `a second start with a link hands it to the running Lobby and exits`.
- [ ] **Step 2:** Run `pnpm --filter lobby test links`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the unit suite, `typecheck` and the end-to-end tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: invitation links`.

### Task 109: TLS in the relay

Decision 13: the relay serves `wss://` itself.

**Files:**
- Create: `relay/src/tls.rs`, `relay/tests/tls.rs`
- Modify: `relay/Cargo.toml`, `relay/Cargo.lock`, `relay/src/main.rs`, `relay/README.md`, `docs/relay/protocol.md`, `docs/security/threat-model.md` (row 67)

**Interfaces:**
- Consumes: the relay and `Limits` of Task 83.
- Produces: with `LOBBY_RELAY_CERT` and `LOBBY_RELAY_KEY` naming PEM files, the relay accepts only TLS connections on its port, using `tokio-rustls` 0.26.6 and no other new crate. With neither set it listens for plain WebSocket, as before. With one set and not the other, or a file it cannot read, it refuses to start and says which. It reads the two files again when it gets `SIGHUP`, so a renewed certificate needs no restart and drops no session.

- [ ] **Step 1: Write the failing tests**, each making its own certificate in a temp folder with the system's `openssl`: `a client that trusts the certificate plays a recorded exchange over wss`, `a client that does not trust the certificate cannot connect`, `a plain ws client is refused when a certificate is set`, `one of the two settings without the other stops the relay with words that say which`, `SIGHUP swaps the certificate and an open session keeps running`.
- [ ] **Step 2:** Run `cargo test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run fmt, clippy and the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: TLS in the relay`.

### Task 110: A WebSocket client that bounds what it reads

Added on 2026-12-02, from the security review of Task 86. Node's own `WebSocket` holds a whole message in memory before Lobby sees any of it: the review measured one 300 MB message taking about 1 GB. An invitation names the relay a guest connects to, so anyone can point a guest at a relay that does this. No package may be added (ADR 0020), so Lobby reads the frames itself. No Electron.

**Files:**
- Create: `apps/lobby/src/main/sessions/socket.ts`, `socket.test.ts`
- Modify: `apps/lobby/src/main/sessions/relay-client.ts` (`nodeSocket` is replaced), `relay-client.integration.test.ts`, `docs/security/threat-model.md` (rows 38 and 68)

**Interfaces:**
- Consumes: the `Socket` seam and `RelayLimits` from Task 86.
- Produces: `boundedSocket(url: string, opts: { maxText: number; maxBinary(): number; allowLoopback: boolean }): Socket`, a WebSocket client written on `node:tls` (and `node:net` for `ws://127.0.0.1` in tests only). `nodeSocket` is removed, and nothing in the app uses Node's own `WebSocket` for a relay.

It does the opening handshake itself and checks the server's answer, offers no extension (so no compression), masks every frame it sends, and answers a ping. For each frame it reads the header first. A text frame, or the sum of a fragmented one, over `maxText`, or a binary one over `maxBinary()`, ends the link at once with the client's usual "not in the specification" ending, before the payload is read or kept. A control frame over 125 bytes, a reserved bit, an unknown opcode, a masked frame from the server and a continuation with nothing to continue each end it too. The certificate is checked as Node checks any TLS server's; there is no option to skip it.

- [ ] **Step 1: Write the failing tests**, against a server the test writes on `node:net` that can send any bytes: `a frame announced as larger than the limit ends the link before its bytes are read` (the server announces 1 GB and sends 1 KB; the client is closed and never held more than the header), `a fragmented message is bounded by the sum of its parts`, `the handshake is refused when the server's accept value is wrong`, `no extension is offered and one the server names anyway ends the link`, `every frame the client sends is masked`, `a ping is answered and a pong is ignored`, `a reserved bit, an unknown opcode, a masked server frame and an orphan continuation each end the link`, `text and binary round-trip at exactly the limit`, `a wss server with a certificate the system does not trust is refused`. Then run Task 86's integration tests on `boundedSocket` against the real relay.
- [ ] **Step 2:** Run `pnpm --filter lobby test socket relay-client`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests, the unit suite and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: a WebSocket client that bounds what it reads`.

## Part G: Added on 2026-12-07

### Task 115: The relay's check and the sessions open now, in settings

The settings page built for Task 28 draws the relay's Reachable line with "Check again", and an "Open now" list. The product owner kept both on 2026-12-07 ([ADR 0031](../../adr/0031-what-the-settings-view-holds.md)). The page as built is their approved look.

**Files:**
- Create: `apps/lobby/src/main/sessions/relay-check.ts`, `relay-check.test.ts`
- Modify: `apps/lobby/src/main/settings/sessions.ts`, `apps/lobby/src/preload/settings.ts`, `apps/lobby/src/shared/ipc.ts`, `apps/lobby/src/renderer/settings/settings.ts`, `apps/lobby/test/e2e/settings-view.spec.ts`, `apps/lobby/test/e2e/sessions.spec.ts`, `docs/security/threat-model.md`

**Interfaces:**
- Consumes: the session settings and `window.lobbySettings.sessions` (`list`, `leave`) from Task 93; TLS in the relay from Task 109; `boundedSocket` and `Socket` from Task 110, the same `connect` that `openOnRelay` is given.
- Produces:

```ts
export type RelayCheck = { reachable: true; ms: number; at: string } | { reachable: false; reason: string; at: string };
export function checkRelay(deps: { address: string; connect(url: string): Socket; now(): number; setTimer(ms: number, cb: () => void): () => void; timeoutMs: number }): Promise<RelayCheck>;
```

and `window.lobbySettings.sessions.checkRelay()`, for the settings view only.

The check runs only when the person clicks "Check again". Until then the line reads "Not checked", so opening settings contacts nothing (promise 7). It opens one connection to the relay in settings, checks its certificate as a session would, waits for the relay's first frame and closes. It sends no access key and no invitation, and it joins and creates nothing. A refused address, a certificate the system does not trust, or no answer within the time limit each gives Lobby's own words, never the relay's text.

The "Open now" list comes from `sessions.list()`: each session's microapp name as plain text, Hosting or Joined, direct or through the relay, and who is here. End (for the host) and Leave (for a guest) call `leave`, and End asks once first.

- [ ] **Step 1: Write the failing tests.** In `relay-check.test.ts`, against a relay on loopback with a temp certificate: `a relay that answers is reachable, with the time it took`, `a certificate the system does not trust is not reachable, with Lobby's words`, `no answer within the limit is not reachable`, `the check sends no access key and no invitation, and the relay sees no session`. In `settings-view.spec.ts`: `opening settings contacts no relay, and the line reads Not checked`, `Check again shows Reachable with the time`. In `sessions.spec.ts`, with two Lobbys: `Open now lists a hosted and a joined session, each name as plain text`, `End asks once, then ends the session on both sides`, `Leave takes the guest out and the host's list updates`.
- [ ] **Step 2:** Run `pnpm --filter lobby test relay-check` and `e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement the check and the call, and replace the sample line and list with them. Add a threat-model row: the relay check contacts the relay only on the person's click and sends no key, pinned by the tests above.
- [ ] **Step 4:** Run `pnpm --filter lobby typecheck`, `test` and `e2e`. Expected: PASS.
- [ ] **Step 5:** Commit with message `feat: the relay check and the sessions open now, in settings`.

## What this plan does not cover

The meeting microapp (stage 5); accounts or verified identity for participants; reconciling copies that two people edited while apart (design 6.9); more than one session for a microapp at once; guests connected to each other instead of through the host; running the address-discovery service (it is a setting here, and Task 106 only names a default if the project runs one); Windows and Linux.
