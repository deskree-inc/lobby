# Stage 4, Shared Sessions and the Relay: Implementation Plan

> **Draft, not reviewed.** The product owner asked on 2026-12-02 for this plan to be written ahead of experiment 5 (direct connections), which is still owed. Part D, the direct connections, stays blocked by that experiment. Everything under "Questions for the product owner" is a planner's suggestion until the product owner answers it; no task here starts before the review.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a microapp open a session that other people join: a small relay that only connects people, a session encrypted with a key that travels only in the invitation, the microapp's `host.js` running on the host's machine, an invitation a person pastes into Lobby, a microapp that travels to a guest who lacks it, direct connections with the relay as the fallback, and a generated real-time game that proves all of it.

**Architecture:** Two programs and one written contract. The relay is a Rust server that forwards sealed bytes between the people in a session and keeps nothing. Lobby's side lives in the main process: a relay client on Node's own `WebSocket`, a sealing layer on the engine's own `crypto.subtle`, and a session service that owns each session's state. A microapp never touches the network for a session: its page and its `host.js` talk to the session service through the library, and the main process decides who each call comes from, as everywhere else. `host.js` runs in a page of its own that nobody sees, held to the same sandbox as the microapp's page. Direct connections need a peer connection, which only a page has, so Lobby keeps one page of its own for them that only ever sees sealed bytes. The wire between Lobby and the relay is a written specification with recorded messages, and both sides are tested against the same recordings.

**Tech Stack:** As the stage 3 plan for Lobby: Electron 45.5.0 (its main process runs Node 24.22.3, which has `WebSocket` and `crypto.subtle` built in), electron-vite 6.0.0, Vite 8.3.8, TypeScript 7.0.2, Vitest 5.1.2, fast-check 4.11.0, Playwright 1.65.1, pnpm 10. **No runtime package in Lobby** (ADR 0020). For the relay: Rust 1.92.0 (the toolchain on the build machine, pinned in `relay/rust-toolchain.toml`) with `tokio` 1.54.1, `tokio-tungstenite` 0.30.0, `futures-util` 0.3.34, `serde` 1.0.229 and `serde_json` 1.0.154, as the registry listed them on 2026-12-02, and Docker for the container. Each crate is a new dependency the product owner approves with this plan (question 12).

**Spec:** `docs/superpowers/specs/2026-11-25-lobby-design.md` sections 6.8, 6.9, 6.11, 8 item 4, 9 and 11, and decision records 0005, 0006, 0008, 0017 and 0020. Builds on the stage 3 plan (`2026-12-02-stage-3-microapp-platform.md`), whose names it uses and never redefines. Checked on 2026-12-02 against `main` after Tasks 62, 63 and 74 merged: `microapps/importer.ts` (`Importer`, `Staged`, `stageFolder`, `stageGit`), `microapps/installed.ts` (`Source`, `InstalledRecord`, `manifestDigest`), `microapps/manifest.ts` (`later.sharedSessions`), `microapps/words.ts` (`laterWords`), `microapps/check.ts` (`shared-sessions-later`), `host/background.ts` (`createBackgroundPages`), `host/callers.ts` (`handleFor`, `Caller`), `host/network-guard.ts` (`networkGuard`, `isGlobalUnicast`), `host/scheme.ts` (`SCHEME`, `policyFor`) and `shared/library.ts` are real, with the names used below.

## Which tasks have a page

"Page" means a page of Lobby's own. A colleague owns their layout: every task with a page waits for the colleague's mockup of the stage 4 pages (Task 99), approved by the product owner. A microapp's own page, and the page nobody sees that runs `host.js`, are not pages of Lobby's.

| Task | Title | Page | Waits for (unmerged) |
|---|---|---|---|
| 78 | Records for shared sessions | No | The review of this plan |
| 79 | The wire: its specification and recorded messages | No | Task 78 |
| 80 | Sealing a session's messages | No | Task 78 |
| 81 | The invitation | No | Task 80 |
| 82 | The relay: sessions in memory | No | Task 79 |
| 83 | The relay's limits and the access key | No | Task 82 |
| 84 | The relay's container and the guide to deploying it | No | Task 83 |
| 85 | The relay's load test | No | Task 83 |
| 86 | Lobby's relay client | No | Task 79 |
| 87 | Shared sessions as a permission | No | Task 78 |
| 88 | The session service | No | Tasks 80, 81, 86 and 87 |
| 89 | Running `host.js` | No | Task 88 |
| 90 | Session calls in the library | No | Task 89 |
| 91 | Other people's words in a session | No | Task 90 |
| 92 | A guest without the microapp | No | Task 88 |
| 93 | Channels for sessions | No | Tasks 88 and 92 |
| 94 | No peer connection of a microapp's own | No | Task 78 |
| 95 | Two Lobbys and a relay on one machine | No | Tasks 82, 90, 91, 92 and 93 |
| 96 | The page that holds direct connections | No (a page of Lobby's that nobody sees) | Experiment 5, Task 88 and Task 94 |
| 97 | Direct first, the relay as the fallback | No | Task 96 |
| 98 | Direct connections on one machine, and eight players | No | Tasks 95 and 97 |
| 99 | The mockup of the stage 4 pages | The mockup itself | The colleague, and the product owner's approval |
| 100 | Session settings | Yes | Tasks 93 and 99 |
| 101 | Joining with an invitation | Yes | Tasks 93 and 99 |
| 102 | Inviting, and who is here | Yes | Tasks 93 and 99 |
| 103 | The guide's chapter on shared sessions | No | Task 90 |
| 104 | The proof game, generated from the guide alone | No, a microapp's own page | Tasks 95 and 103 |
| 105 | A relay of the product owner's own, and a game across two networks | No | Tasks 84, 101, 102 and 104 |
| 106 | The main relay | No | Tasks 84 and 85 |
| 107 | Security review and the stage check | No | Every other task of this plan |

Tasks 78 to 95 need no page and no experiment: they can run as soon as this plan is reviewed. Tasks 96 to 98 wait for experiment 5. Tasks 100 to 102 wait for the mockup.

## Global Constraints

Everything in the stage 3 plan's Global Constraints holds. The ones this stage adds or leans on:

- **No runtime package in Lobby** (ADR 0020). The relay client uses Node's own `WebSocket`, sealing uses `crypto.subtle`, and a peer connection is the engine's own `RTCPeerConnection`. A package for any of them needs a decision record first.
- **Lobby contacts a relay only when the person opens or joins a session** (ADR 0017): never at start, never in the background, never to check that it is there.
- **No test contacts an outside host.** Relay tests bind `127.0.0.1` on a port the system picks. Lobby's tests reach only a relay the test itself started on loopback, or a scripted socket. No test uses a public address-discovery service.
- **A session's key never leaves the invitation and the two ends.** It is never sent to a relay, never written to a log, never put in an error, and never handed to a microapp's page or its `host.js`.
- **The relay never sees inside a message.** It reads the frame's header and forwards the rest. It writes no message to disk and logs no payload.
- **The relay is `#![forbid(unsafe_code)]`**, builds with no warnings under `cargo clippy -- -D warnings`, and is formatted with `cargo fmt`.
- **No check treats any microapp specially**, and a session gives a microapp nothing its switches do not.
- **Other people's words are data.** Anything that arrives from another participant reaches an agent only as `data` in a read-only task (rule 9 of the threat model).
- **Nothing private in anything committed**, as before. A recorded message is made by a test, never captured from a real session.
- **Branch.** Each task on a branch of its own, merged into `main` through a pull request (the product owner, 2026-12-02).

## Questions for the product owner

Each has a planner's suggestion, which the tasks below assume. They are listed with the ones that change the most first.

1. **Who runs the main relay, where, and on what terms?** Record 0017 left it open: who operates it, in which cloud, who can read its logs, how long network addresses are kept, and what a person agrees to by using it. *Suggestion:* until this is answered Lobby ships with **no** default relay address, so sessions work only with a relay address the person typed into settings. Task 106 sets the default once the product owner names it.
2. **The main relay's caps and its capacity target.** *Suggestion, per network address:* 5 open sessions, 20 connections, 16 participants in one session, 64 KB for one message, and 256 KB a second for one connection, with a connection closed after 60 seconds of silence. *Capacity target:* 10,000 connections at once on a machine with 2 processors and 2 GB of memory, shown by the load test of Task 85. All are numbers in the relay's settings, not in its code.
3. **Is the engine's own encryption "an established library"?** Design 6.8 asks for one and record 0020 forbids a runtime package. *Suggestion:* yes. Sealing uses AES-256-GCM and HKDF from `crypto.subtle`, which Node and the browser engine ship. The way they are put together (Task 80) is this plan's own, so the security review of Task 107 reads it line by line.
4. **How an invitation travels.** *Suggestion:* an invitation is one line of text that starts with `lobby:join#`, which the host copies and the guest pastes into Lobby. Lobby does **not** register itself with macOS as the program for `lobby:` links in this stage, because that changes the person's machine. A click-to-join link is a later task once the app is packaged.
5. **Where `host.js` runs, and what it may do.** *Suggestion:* in a page of the microapp's own that nobody sees, loaded the way stage 3 loads a page for a tool call, with the same sandbox and an opaque origin. Design 6.8 gives it "the same approved permissions as the microapp's page". This plan gives it **less**: the session's calls and the microapp's own state, and no agent task, no direct command, no tools, no camera and no outside address. A `host.js` reads other people's words all day, so it is the last place to hold those.
6. **Shared sessions become a permission with a switch.** Today `sharedSessions: true` only prints a notice. *Suggestion:* it becomes the permission `shared-sessions`, with the strong weight, so it starts off for an imported microapp and the person switches it on. Its words: "<name> can open sessions that other people join, and join theirs. People in a session see what it sends them, and the relay sees your network address."
7. **No acting task and no direct command while in a session.** Design 6.8 forbids other people's words from starting an acting task. Lobby cannot tell which words are whose. *Suggestion:* while a microapp is in a session, as host or guest, Lobby refuses its acting agent tasks and its direct commands outright, and its read-only tasks still run. This is stricter than the design's wording, and it is the only form of the rule Lobby can enforce.
8. **A microapp that was never published travels through the session.** Design 6.8 made this a writer's call. *Suggestion:* keep it. The host's Lobby sends the folder sealed, the guest's Lobby stages it like a dropped folder, and nothing runs until the guest approves it in the normal review. The stricter choice is to refuse to invite anyone to an unpublished microapp.
9. **The address-discovery service.** Direct connections need one. Experiment 5's kit used a public one run by a large company. *Suggestion:* Lobby has **no** default; the setting is empty and direct connections are off until the person fills it or the project runs one beside the main relay (Task 106). A third party should not learn every Lobby user's address by default.
10. **Removing someone is not a ban.** With no accounts, a removed guest still holds the invitation and can join again under another name. *Suggestion:* accept that for v1, say so where the host removes someone, and let the host end the session and open a new one, which has a new key.
11. **A microapp's page gets no peer connection of its own.** Stage 3 found that a page can open one and Lobby's guard never sees it, so a camera page can send its stream anywhere. *Suggestion:* Task 94 takes `RTCPeerConnection` and `WebTransport` away from every microapp page. A microapp that wants a video call uses a shared session. If the engine cannot be made to hold that, the task stops and reports.
12. **The relay's crates.** `tokio`, `tokio-tungstenite`, `futures-util`, `serde` and `serde_json`, at the versions under Tech Stack. *Suggestion:* approve these five and nothing else; the relay does no encryption of its own and speaks plain WebSocket, with TLS added by whatever sits in front of it (question 13).
13. **TLS for a relay.** *Suggestion:* the relay listens for plain WebSocket and the deployment guide puts it behind something that ends TLS (the cloud's own load balancer, or a small proxy in the same container group). Lobby refuses a relay address that is not `wss://`, except `ws://127.0.0.1` in tests. Building TLS into the relay adds several crates.
14. **Display names.** *Suggestion:* a name is 1 to 32 characters the guest types, shown as plain text and marked as other people's words wherever an agent could read it. Two guests may pick the same name; the list shows them apart by the order they joined.
15. **Direct connections before experiment 5.** *Suggestion:* Part D waits for the experiment. If it fails, v1 ships on the relay alone and Tasks 96 to 98 move to the later list, as the design says. The product owner can also say "build it anyway", in which case Task 98 is where it is first measured.
16. **The proof game spends plan allowance twice:** once to generate it (Task 104) and once to play it across two networks (Task 105). Both are the product owner's to run.

## Who runs what, and what touches the real machine

| Task | Run by | Touches real config or spends plan allowance |
|---|---|---|
| 78 to 84 | Executor | No. The relay's tests bind loopback only |
| 85 | Executor, on the build machine | No. The load test runs against a relay on loopback |
| 86 to 95 | Executor | No. Every test uses temp folders, a scripted socket or a relay on loopback, and the fake `claude` program |
| 96 to 98 | Executor, once experiment 5 has a result | No. Both ends run on one machine, with no address-discovery service |
| 99 | The colleague draws the mockup; the product owner approves it | No |
| 100 to 103 | Executor | No |
| 104 | The product owner, with their own agent and only the guide | Spends plan allowance: one session that writes the game |
| 105 | The product owner and one other person, on two networks | Deploys a relay in the product owner's own cloud; spends plan allowance if the game uses an agent |
| 106 | The product owner decides who runs it; whoever they name deploys it | Runs an internet-facing service |
| 107 | A reviewer who did not write the code, then the executor, then the product owner for the last step | No harness file is touched |

## Tracking

Tasks 78 to 107 are in `scripts/tracking/items.json` under milestone `s4`. Task 78 is blocked by the planning item `P4`, which stays open until the product owner has reviewed this plan, so nothing here is listed as ready before then. Tasks 96 to 98 are also blocked by `T4`, experiment 5.

## Security

Every task that builds or changes a protection lists `docs/security/threat-model.md` in its Files and keeps its rows true in the same commit. Task 78 moves rows 31 to 35, 37 and 38 from Designed to Planned and adds the new rows.

| Row | Threat | Protection this stage builds | Task | Test that pins it |
|---|---|---|---|---|
| 31 | Another participant's words make the person's agent act | In a session, a microapp's acting tasks and direct commands are refused; `host.js` has no agent, command or tool call at all | 89, 91 | `an acting task is refused while its microapp is in a session`, `host.js has no agent, commands or tools on window.lobby` |
| 32 | A participant sends the person a microapp through a session | It is staged like a dropped folder, checked, and nothing runs until the normal review is approved | 92 | `a microapp that arrives through a session is staged and nothing of it runs before approval` |
| 33 | The relay or the network reads a session | Every message is sealed with a key that travels only in the invitation | 80, 81, 88 | `a sealed message opens only with the invitation's key`, `no frame sent to the relay holds the key or any plain text` |
| 34 | A stranger opens sessions on a relay someone hosts | An access key the relay checks before it opens a session | 83 | `open without the access key is refused when one is set` |
| 35 | A direct connection shows a participant's network address | Lobby says so before a person joins, and a setting keeps them on the relay | 97 | `with relay-only on, no peer connection is ever made` |
| 37 | Someone floods the main relay | Caps per network address on sessions, connections, participants, message size and rate | 83, 85 | `the sixth session from one address is refused`, `a connection over its rate is closed` |
| 38 | Lobby contacts the relay without the person doing anything | The client connects only inside `open` or `join` | 86, 88 | `starting Lobby and opening a microapp opens no socket` |
| 60 (new) | The relay lies about who sent a message, or replays one | Each sender seals under a key of its own and a counter the receiver checks | 80 | `a replayed message is refused`, `two senders given the same number by the relay never share a nonce` |
| 61 (new) | A participant floods the host | The session service caps message size and rate for each participant before `host.js` sees anything | 88 | `a participant over the rate is dropped by the host's Lobby` |
| 62 (new) | `host.js` reaches more than the page could | It runs in the microapp's own sandboxed page, with a smaller library | 89 | `host.js has no agent, commands or tools on window.lobby` |
| 63 (new) | A microapp's page opens a peer connection of its own and sends data past the guard | The page has no `RTCPeerConnection` and no `WebTransport` | 94 | `a microapp page cannot make a peer connection` |
| 64 (new) | An invitation leaks through a log, an error or a microapp | The key is held only by the session service; no page, `host.js`, log line or error carries it | 81, 88, 90 | `no page and no host.js can read the session's key`, `no error or log line holds the key` |
| 65 (new) | Lobby's own page for direct connections reads a session | It only ever handles sealed bytes | 96 | `the transport page never receives the key or plain text` |

Not defended, and written into the threat model by Task 78: anyone holding an invitation can join (no accounts); a removed guest can join again (question 10); the relay's operator sees addresses, times and sizes; a host's `host.js` and a guest's page see everything the session sends them, so a microapp with an outside address can pass it on; and with direct connections each end sees the other's address.

## Review Focus

Each line has its test in the task that owns the code.

1. **The relay goes away mid-session.** Lobby reconnects and rejoins on its own, messages sent meanwhile are not delivered twice, and after 30 seconds without a relay the session ends for that person with words that say so (Tasks 86, 88).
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
- Create: `docs/adr/0026-how-a-shared-session-is-carried.md` (where `host.js` runs, what it may do, sealing with the engine's own encryption, the invitation as pasted text), `docs/adr/0027-the-relays-limits.md` (the caps, the capacity target, TLS in front, the crates)
- Modify: `docs/adr/README.md`, `docs/adr/0005-*.md`, `docs/adr/0006-*.md` and `docs/adr/0017-*.md` (a dated note on each that names the new record), `docs/security/threat-model.md`, `docs/architecture.md`, the design's sections 6.8 and 6.11 (dated notes, nothing removed)

**Interfaces:**
- Produces: decision records 0026 and 0027; rows 31 to 35, 37 and 38 of the threat model as Planned, each naming its task and test from this plan's Security table; new rows 60 to 65; the "Not defended" lines this plan lists; open item 8 rewritten with the product owner's answer to question 1.

- [ ] **Step 1:** Write the two records from the product owner's answers. Each says, line by line, whether the product owner decided it or it was the planner's call they accepted.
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
export type ToRelay =
  | { t: "open"; v: 1; session: SessionId; accessKey?: string }
  | { t: "join"; v: 1; session: SessionId }
  | { t: "resume"; v: 1; session: SessionId; token: string }
  | { t: "drop"; participant: Participant }     // the host only
  | { t: "leave" }
  | { t: "ping" };
export type FromRelay =
  | { t: "opened"; you: 0; token: string }
  | { t: "joined"; you: Participant; token: string }
  | { t: "arrived"; participant: Participant }  // to the host
  | { t: "left"; participant: Participant }     // to the host
  | { t: "ended"; reason: "host-left" | "dropped" | "idle" }
  | { t: "refused"; code: Refusal }
  | { t: "pong" };
export function encodeControl(m: ToRelay): string;
export function decodeControl(text: string): FromRelay | undefined;         // undefined for anything not in the specification
export type Kind = "reliable" | "fast";
export function encodeData(to: Participant | "all", kind: Kind, sealed: Uint8Array): Uint8Array;
export function decodeData(frame: Uint8Array): { from: Participant; kind: Kind; sealed: Uint8Array } | undefined;
```

A control message is one JSON text frame. A data message is one binary frame: one byte for the kind (1 reliable, 2 fast), four bytes for the participant (big-endian; `0xFFFFFFFF` means everyone, which only the host may send), then the sealed bytes. A guest's data always goes to the host: the relay ignores the participant a guest writes and puts the sender's own number there before forwarding. `protocol.md` says all of this in words, with every refusal and when the relay sends it. Each file in `relay/fixtures/` is one exchange: `{ "name": …, "steps": [{ "from": "host" | "guest" | "relay", "text": … } | { …, "hex": … }] }`, covering open, join, a second guest, data in both directions and to everyone, drop, leave, the host leaving, resume after a lost connection, and each refusal.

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
- Consumes: the records from Task 78.
- Produces:

```ts
export type SessionKey = { readonly bytes: Uint8Array };       // 32 random bytes; never serialised by this file
export function newSessionKey(): SessionKey;
export interface Sealer { seal(kind: Kind, plain: Uint8Array): Promise<Uint8Array> }
export interface Opener { open(kind: Kind, sealed: Uint8Array): Promise<Uint8Array | undefined> }   // undefined: wrong key, changed, replayed or out of order
export function sealer(key: SessionKey, session: SessionId): Promise<Sealer>;
export function opener(key: SessionKey, session: SessionId): Opener;
export const SEAL_OVERHEAD = 40;                               // bytes added to each message
```

Each sealer picks 16 random bytes when it is made, its sender salt, and derives a key of its own with HKDF-SHA-256 from the session key, that salt and the text `lobby-session-v1`. A sealed message is the salt, an 8-byte counter that starts at 0 and goes up by one, then AES-256-GCM of the plain bytes under the sender's key with the counter as the nonce and the session id and the kind as additional data. Because the key depends on a salt the sender chose, two senders never share a nonce whatever numbers the relay hands out. An opener keeps, per salt, the highest counter it has accepted: a reliable message must carry exactly the next counter for its salt, and a fast one any higher counter. Anything else gives `undefined`.

- [ ] **Step 1: Write the failing tests:** `a sealed message opens only with the invitation's key`, `a message sealed as reliable does not open as fast`, `a message for another session does not open`, `one changed byte anywhere gives undefined`, `a replayed message is refused`, `a reliable message that skips a counter is refused, and a fast one is accepted`, `two senders given the same number by the relay never share a nonce` (two sealers, 1,000 messages each, every salt-and-counter pair distinct), `seal then open gives the bytes back, for any bytes` as a fast-check property, `seal adds exactly SEAL_OVERHEAD bytes`.
- [ ] **Step 2:** Run `pnpm --filter lobby test seal`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests and `typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: sealing a session's messages`.

### Task 81: The invitation

No Electron.

**Files:**
- Create: `apps/lobby/src/main/sessions/invitation.ts`, `invitation.test.ts`
- Modify: `docs/security/threat-model.md` (row 64)

**Interfaces:**
- Consumes: `SessionKey` and `SessionId` from Task 80; `WIRE_VERSION` from Task 79.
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

The first Rust in the repository.

**Files:**
- Create: `relay/Cargo.toml`, `relay/Cargo.lock`, `relay/rust-toolchain.toml`, `relay/src/main.rs`, `lib.rs`, `wire.rs`, `session.rs`, `relay/tests/fixtures.rs`, `relay/README.md`
- Modify: `.gitignore` (`relay/target`), `docs/architecture.md`
- The orchestrator adds `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test` for `relay/` to `factory/checks.sh` when this task starts; the factory cannot edit that file.

**Interfaces:**
- Consumes: `docs/relay/protocol.md` and `relay/fixtures/` from Task 79.
- Produces: a program `lobby-relay` that listens on `LOBBY_RELAY_LISTEN` (default `127.0.0.1:8787`), and a library whose `serve(listener, limits) -> impl Future` the tests and the load test start on a port the system picks.

A session exists from the host's `open` until the host leaves or is silent too long. The relay keeps, per session, the host's connection and each guest's connection and number, and nothing else. A guest's data frame goes to the host with the guest's number written in. The host's data frame goes to the one participant it names, or to every guest. `resume` with the token the relay gave puts a returning connection back in its place if it comes within 30 seconds; after that the place is gone, and a host's place being gone ends the session. Nothing is written to disk. The log holds one line per session opened and ended, with the time and the count of participants, and never a payload.

- [ ] **Step 1: Write the failing tests** in `tests/fixtures.rs`: one test that plays every file in `relay/fixtures/` against a relay on loopback and compares each frame the relay sends, named `every recorded exchange plays back exactly`; and `a guest's frame reaches the host with the guest's number, whatever number the guest wrote`, `a frame from a guest to everyone is refused with not-host`, `the host leaving ends the session for every guest`, `resume within 30 seconds keeps the participant's number, and after it is refused with no-session`, `an unknown control message closes the connection`.
- [ ] **Step 2:** Run `cargo test` in `relay/`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test`. Expected: PASS, no warnings.
- [ ] **Step 4:** Commit with message `feat: the relay`.

### Task 83: The relay's limits and the access key

**Files:**
- Create: `relay/src/limits.rs`, `relay/tests/limits.rs`
- Modify: `relay/src/session.rs`, `relay/src/main.rs`, `relay/README.md`, `docs/relay/protocol.md`, `docs/security/threat-model.md` (rows 34 and 37)

**Interfaces:**
- Consumes: the relay of Task 82.
- Produces: `Limits { sessions_per_address, connections_per_address, participants_per_session, max_message_bytes, bytes_per_second, idle_seconds, access_key: Option<String> }`, read from `LOBBY_RELAY_*` variables with the defaults of question 2. `LOBBY_RELAY_ACCESS_KEY` unset means no key. `LOBBY_RELAY_TRUST_FORWARDED=1` reads the address from the `X-Forwarded-For` header's last entry, for a relay behind something that ends TLS; unset, the address is the connection's own.

The access key is compared in constant time and checked on `open` only: a guest needs no key (design 6.8). A connection over its rate, or sending a message over the size, is closed with the refusal named in the specification. Limits are counted per network address, with an IPv6 address counted by its first 64 bits.

- [ ] **Step 1: Write the failing tests:** `the sixth session from one address is refused`, `the seventeenth participant is refused with session-full`, `open without the access key is refused when one is set`, `a wrong access key and a missing one give the same refusal`, `join needs no access key`, `a message over the size limit closes the connection with too-large`, `a connection over its rate is closed`, `a connection silent for idle_seconds is closed, and one that pings is kept`, `two IPv6 addresses in one /64 share their limits`, `with TRUST_FORWARDED unset the header is ignored`.
- [ ] **Step 2:** Run `cargo test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run fmt, clippy and the tests. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: the relay's limits and its access key`.

### Task 84: The relay's container and the guide to deploying it

**Files:**
- Create: `relay/Dockerfile`, `relay/.dockerignore`, `docs/relay/deploy.md`
- Modify: `relay/README.md`. The root `README.md` is left to the orchestrator (a protected path)

**Interfaces:**
- Consumes: the relay of Task 83.
- Produces: an image built by `docker build -t lobby-relay relay/` that holds one static program and nothing else, runs as a user that is not root, and listens on port 8787.

`deploy.md` is for a person with their own cloud account: build or pull the image, run it on a machine or a host that keeps one container running, put something in front that ends TLS and passes WebSocket through (question 13), set `LOBBY_RELAY_TRUST_FORWARDED` when they do, set an access key, and type the `wss://` address and the key into Lobby's settings. It says which hosts do not fit and why (design 6.8: hosts that end a connection after a few minutes), and what the relay's operator can and cannot see.

- [ ] **Step 1:** Write the Dockerfile and build the image. Run it with `docker run --rm -p 127.0.0.1:8787:8787 lobby-relay` and play one fixture against it with the test binary. Expected: it plays back exactly.
- [ ] **Step 2:** Check the image: `docker image inspect` shows a user that is not root and a size under 20 MB.
- [ ] **Step 3:** Write `deploy.md`. Commit with message `feat: the relay's container, and how to deploy it`.

### Task 85: The relay's load test

**Files:**
- Create: `relay/src/bin/load.rs`, `docs/experiments/relay-load.md`
- Modify: `docs/security/threat-model.md` (row 37), `docs/adr/0027-the-relays-limits.md` (the measured numbers)

**Interfaces:**
- Consumes: `serve` and `Limits` from Task 83.
- Produces: `cargo run --release --bin load -- --connections N --sessions S --seconds T`, which starts a relay on loopback with the per-address limits lifted, opens `S` sessions with `N` connections between them, sends a small fast message from each guest ten times a second, and prints connections held, messages a second, the 50th and 99th percentile delay from guest to host, and the relay's peak memory.

- [ ] **Step 1:** Write the load program. Run it with `--connections 1000 --sessions 125 --seconds 30`. Expected: every connection held, no message lost.
- [ ] **Step 2:** Run it at the capacity target of question 2 on the build machine, raising the open-file limit for that shell only. Write the command, the machine, and each printed number into `relay-load.md`, first line `Result: PASS` if every connection was held and the 99th percentile stayed under 100 ms, else `Result: FAIL` with what gave way first.
- [ ] **Step 3:** If it fails, report the largest count that passes; the product owner decides whether to change the target. Commit with message `docs: the relay's load test`.
