# Experiment results and the gate decision

Plan Task 6, written 2026-11-30. Part B (stage 2) needs experiments 3 and 4. Tasks 14 and 15 also need experiment 6. Experiments 1, 2 and 5 inform stages 3 to 5.

| # | Question | Result | Fallback that now applies | Design sections affected |
|---|---|---|---|---|
| 1 | Meeting transcript from a launched `claude` | Not run yet (plan Task 5, needs the product owner) | None yet | 6.10 |
| 2 | A Lobby-supplied tool call inside a sandboxed page ([02](02-sandboxed-tools.md)) | **PASS** in both variants with nothing loosened. Stage 3 variant: `view` | None. Network blocking was shown for `connect-src 'none'` only; a per-domain allow-list is still to be built and tested in stage 3 | 6.3, 6.5, 6.6 |
| 3 | "Needs you" hooks in the terminal and the desktop app ([03](03-hooks.md)) | **FAIL** for the desktop app's idle event. Terminal: every event. Desktop: prompt, tool and stop events, no `idle_prompt`; `PermissionRequest` not tested | "The glance covers terminal sessions only, and the product owner is told" (design 7). See the decision asked below | 6.2, 9 |
| 4 | Permission routing from a launched `claude` ([04](04-permission-routing.md)) | **PASS**. Loopback HTTP MCP server works as the prompt tool. Isolation flags: `--restricted` | None. `--restricted` removes the command tools; see the decision asked below | 6.6, 6.7 |
| 5 | Direct connections between home networks | Not run yet (plan Task 4, needs the product owner) | None yet | 6.8 |
| 6 | Cursor hooks and protocol mode ([06](06-cursor.md)) | **Protocol: PASS.** A protocol-mode task runs on the existing login and its permission request is answered by the client. Hooks: from the command line `sessionStart`, `postToolUse` and `sessionEnd` arrive and printing nothing is harmless; the desktop half is not run yet (needs the product owner), so `Hooks:` and the overall result are pending | None yet. Task 14 needs only the protocol half; Task 15 waits for the desktop half | 6.2, 6.7 |
| 7 | A board of live, sandboxed widgets ([07](07-widget-board.md)) | **PASS**, run on 2026-12-01 during the widget board design. About 91 MB for each microapp with a widget; every isolation claim held with two extra scheme privileges | None | 6.1 to 6.4; the widget board design |
| 8 | Lobby's tools in the person's own harness sessions ([08](08-agent-tools.md)) | Terminal half **PASS** (both forms work; the command form leaks least; the entry should be added by the harness's own command, which was not run). Desktop half not run yet (needs the product owner) | None yet. Blocks the Lobby connector (Task 29) only | 6.5 |
| 9 | How each harness takes an extra folder ([09](09-extra-folders.md)) | **FAIL for Cursor.** Claude Code: `--add-dir` works, an ungranted folder stays out of reach with `--restricted`. Cursor: no way found in protocol mode, and nothing confines its file tools, so an ungranted folder is readable (no permission request) | Stopped for the product owner before Task 73 | Decision 15 |
| 10 | What a microapp's own peer connection can reach ([10](10-peer-connections.md)) | **RECORDED**. From a widget, a full page, a camera page and a page loaded unseen, a peer connection, a data channel and a media track all work and never reach `webRequest` or the guard; `WebTransport` to a granted name reaches a loopback port the guard would refuse, and the guard never sees it | None. Not defended by decision 11 | 6.8 |
| 11 | What a page can learn about a trackpad gesture ([11](11-trackpad-phases.md)) | **RECORDED**, run on 2026-12-13. The main process sees the end of a pinch exactly and can pass it on; it sees nothing that says when two fingers lift from a pan, so those come from the native add-on | None | ADR 0059 |
| 12 | What Claude Code prints while it writes a message ([12](12-partial-messages.md)) | **RECORDED**, run on 2026-12-14. With `--include-partial-messages` it prints each piece of a message's text as it is written, and each message begins with a line that carries its id | None | ADR 0060 |
| 13 | Whether the `Connection-Allowlist` header stops a microapp's own peer connection ([13](13-connection-allowlist.md)) | **PASS**, run on 2026-12-26 on Linux. With `webrtc=block` no packet left a widget, a full page, a camera page, a page loaded unseen or a frame inside one; `WebTransport` to a granted name is unchanged. Not run on macOS or Windows | None. Standup room needs an update first | ADR 0097 |
| 14 | What gets out of a microapp whose network switches are off ([14](14-network-switched-off.md)) | **FAIL**, run on 2026-12-29 on Linux. No request got out of about forty ways tried, but a `dns-prefetch` link, or a link under the pointer, had any name looked up, and `WebTransport` to a domain switched off went on until the page was loaded again. Both closed in ADR 0110 | None | ADR 0110 |

## Scrubbing check (step 2)

`grep -rn "$HOME" apps/lobby/test/fixtures` printed nothing on 2026-11-30.

## The connector contract (step 2a)

The rule: keep the one-shot contract if a resumed follow-up costs 70% or more of a fresh one in **both** time and money.

| Follow-up | `duration_ms` | Cost of this run |
|---|---|---|
| Fresh, given the summary in its prompt | 3,659 | $0.0447 |
| Resumed with `--resume` | 4,191 | $0.0161 |
| Resumed against fresh | **115%** | **36%** |

Time passes the 70% line; money does not. **The contract becomes a session with turns:** `openSession(req)` returning an object with `prompt(text, handlers): TaskHandle` and `close()`. Tasks 12 to 14 are re-planned before they start.

The numbers are one sample each, run in order, so the cache favoured the later runs. The gap in money (36% against a 70% line) is wide enough that a second sample is unlikely to flip it. `--resume` works together with `-p` and `--restricted`.

## What else the results change in stage 2

From the plan's "How results change Part B" table:

| Result | Change |
|---|---|
| Experiment 3 fails for the desktop app | Task 11 labels the glance "terminal sessions only", unless the product owner decides otherwise (below). |
| Experiment 3 shows no event between an approval and the end of a long command | A session keeps showing as waiting while an approved command runs (29.7 s in the test). Reported to the product owner before Task 11. |
| Script hooks slow a 20-tool run by more than 10%, or `async` refused | Did not happen: +1.6% (median 14,547 ms against 14,318 ms with no hooks), inside run-to-run noise, and `async: true` was accepted on every event. Task 10 stays as planned. |
| Experiment 4 passes only with a stdio server | Did not happen: the loopback HTTP server works. Task 12's endpoint stays as planned. |

Findings that are not in that table but change the build:

- **A rejected permission prompt sends no event** (experiment 3). Task 8 must clear "waiting for permission" on the next event of any kind.
- **A stopped approval endpoint still ends the run with `result: success`** and nothing written (experiment 4). Task 12 has to detect its own endpoint stopping.
- **A deny reply needs a `message` field** (experiment 4). The reply fixtures carry it.
- **Desktop payloads carry `session_title`** (experiment 3), the one field that tells them from terminal payloads.

## Decisions (the product owner, 2026-11-30)

1. **Desktop sessions in the glance:** a desktop session that has sent `Stop` counts as waiting for the person. The glance is not labelled "terminal sessions only". A desktop payload is told apart by its `session_title` key.
2. **Commands in acting tasks:** keep `--restricted` and give the tools back with `--tools`. Checked the same day with `claude` 2.1.333: under `--restricted`, `--tools "Bash,Read,Edit,Write,Glob,Grep"` lists exactly those six tools, `Bash` included, and the person's allow rules stay ignored, so a command still goes through the permission check (with no approval tool, `echo hi > out.txt` was denied and nothing was written). Lobby's launch flags are therefore `--restricted --tools Bash,Read,Edit,Write,Glob,Grep`.
3. **The model:** Lobby passes `--model` from its own setting, which defaults to a cheaper model and can be changed in Lobby's settings.
4. **The approval wait:** asked to add `PreToolUse`, but a check the same day showed `PreToolUse` fires *before* `PermissionRequest` for the same tool, so it cannot mark the moment of approval. No hook does. For sessions started outside Lobby the gap stays: a session shows as waiting until the approved tool ends. Tasks Lobby launches do not have the gap, because Lobby answers the approval itself.

## Task 50: a second guard for outside addresses

Result: PASS

**Question:** for a request from a microapp's page, does `session.webRequest.onBeforeRequest` give a `frame` that Lobby can name by its place and token, as recorded at its first commit, without reading any address? If so, a domain switched off can be refused at the next request instead of the page's next load (the stage 3 plan's contradiction 5).

**What was seen**, on Electron 45.5.0, run on 2026-12-02 with `apps/lobby/node_modules/.bin/electron experiments/task-50-request-guard/probe.cjs` from the repository root:

| Page | What `details.frame` held for each request | Named? |
|---|---|---|
| A widget: a `sandbox="allow-scripts"` frame on its own `lobby-app` site, in a board page | For each of a `fetch` (`resourceType` `xhr`), a `WebSocket` (`webSocket`), an image (`image`), a `FontFace` load (`font`) and an `audio` element (`media`): a `WebFrameMain` whose `frameTreeNodeId` and `frameToken` equal those recorded from `did-frame-navigate` at the frame's first commit | Yes, all five |
| A full page: the main frame of a `WebContentsView`, its policy ending in `sandbox allow-scripts`, as `surfaces.ts` makes it | For the same five kinds: a `WebFrameMain` whose `frameTreeNodeId` and `frameToken` equal those recorded at its first commit | Yes, all five |

The callback fired for every request, and the probe told "never fired" apart from "frame missing or null"; neither happened. The probe's own policy is the one Task 50 builds for one granted domain, the made-up target `probe.example.com`, since a request the policy refuses never reaches `onBeforeRequest`, and the probe cancelled every request to it inside the callback, so nothing left the machine.

**Which branch applies:** the guard. `apps/lobby/src/main/host/network-guard.ts`, registered once on the default session, cancels a request from a named microapp to an `http`, `https`, `ws` or `wss` address unless it is `https` or `wss` to a domain the microapp holds at that moment. A domain switched off is refused at the next request, without a reload.

**A granted name that points at this machine.** A follow-up check the same day, with a throwaway script that was not kept, asked where a request's connected address can be seen and whether it can still be stopped there:

- `details.ip` is empty in `onBeforeRequest`, `onBeforeSendHeaders` and `onSendHeaders`. It first appears in `onHeadersReceived` (`127.0.0.1` for a name the resolver rule mapped there), which can still cancel the response, but by then the local server had already received the request. Behind a local proxy, `details.ip` is the proxy's own address and the proxy resolves the name itself.
- A request cancelled in `onBeforeSendHeaders` opened no socket to the server.
- `session.resolveHost` answers from the same resolver as the connection: it gave the address each `host-resolver-rules` entry named.
- Turning on Chromium's `LocalNetworkAccessChecks` (and the older private network access features) with `enable-features` did not stop a `lobby-app` page's fetch to a name that resolved to `127.0.0.1`, and asked no permission. Electron 45 has no session setting for it.

So the guard looks every outside name it would let through up with `session.resolveHost` before the request is made, and refuses it unless every address in the answer is global unicast. An answer that changes between that lookup and the connection (DNS rebinding) is not defended.

**Workers.** The probe also tried `new Worker("worker.js")`, a file on the page's own site, from the widget and from the full page, with `worker-src` allowing it. Both times the constructor threw a `SecurityError`, since an opaque-origin page cannot start a worker, so no request from a worker was seen. The guard refuses any outside request that carries neither a frame nor a contents id, as a worker's would.

**What this does not show:** the five kinds above were probed from a widget's own frame and from a full page's main frame, and nothing else. A request from a nested frame inside a widget is not named, so the guard refuses any outside request from it, as it does for the board and the settings view (an end-to-end test shows the nested frame). A request the probe never made, from a worker that some later Electron lets a page start for example, is refused unless it carries the named frame of its microapp.

## Task 61: the guide's test

Result: PASS

**Question (design 6.12):** can a fresh agent that has only `docs/microapps/guide.md` make a working microapp? Details: [10-guide-test.md](10-guide-test.md).

- One run, on 2026-12-04, with `claude` 2.1.332 and its default model, file tools only and every customization off. Asked for a read-later microapp, it made a seven-file folder with a widget, a page and one tool, `add_item`, asking for no permission.
- `check --tools` reported no finding, the folder imported and approved, and `add_item` called from `tool-user` resolved with `{ "count": 1 }`; the widget then showed 1 and the page listed the item. The guide was not changed.
- Seen about the app: there is no state-change event, so a widget that follows the page's changes polls state.
