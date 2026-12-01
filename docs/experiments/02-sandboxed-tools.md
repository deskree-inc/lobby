Result: PASS

# Experiment 2: a Lobby-supplied tool call inside a sandboxed page

**Question:** Does a tool call supplied by Lobby work inside a sandboxed microapp page in Electron?

**Pass:** "A page registers a tool, and Lobby lists it and runs it from outside the page."

**Answer:** Yes, in both variants and with nothing loosened. In each one the page registered `add` through a `document.modelContext` that Lobby's preload put into the page's own world before the page's script ran. The host listed the tool over IPC, and invoking it with `{a: 2, b: 3}` returned `{"sum":5}`. In both variants the page's `fetch("https://example.com")` was blocked by the `connect-src 'none'` policy before any request left, and `typeof require` was `"undefined"`. The engine did not define `document.modelContext` on its own in either variant.

Stage 3 variant: view. Both variants passed all five records that decide it, and the output shows no reason against `view`: each microapp gets its own web contents and its own origin, and Lobby's code does not have to run in subframes.

Run on 2026-11-30 (local time; 2026-12-01 UTC) with Electron 45.5.0 (Chromium 156.0.8078.109), by the executor, unattended. Kit: `experiments/02-sandboxed-tools/`.

## Records per variant

| Record | `view` | `frame` |
|---|---|---|
| Registration worked | Yes | Yes |
| Host listed `add` | Yes | Yes |
| Invoking returned `{sum: 5}` | Yes, `{"sum":5}` | Yes, `{"sum":5}` |
| `fetch` was blocked | Yes | Yes |
| `require` is undefined | Yes, `"undefined"` | Yes, `"undefined"` |
| `'modelContext' in document` true before Lobby supplied it | No (`false`) | No (`false`) |

## How the call was supplied

- **Into the page's world.** `experiments/02-sandboxed-tools/preload.cjs` runs as the sandboxed preload of the page's frame, which is before any of the page's own script. It uses `contextBridge.executeInMainWorld` twice:
  - first to evaluate `'modelContext' in document` in the page's main world, which it reports to the host;
  - then to run a function in the main world that defines `document.modelContext` with `Object.defineProperty`. The function receives the preload's `register` function as an argument, which the context bridge passes as a proxy.
- **What the page calls.** `document.modelContext.registerTool(tool)` calls `register(tool.name, tool.description, tool.inputSchema, tool.execute)`. The name, description and schema are copied across the bridge, and `execute` arrives as a proxy the preload can call.
- **The registry** is a `Map` in the preload's isolated world, keyed by tool name. It holds the name, description, input schema and the proxied `execute`. Nothing of it lives in the page's world.
- **IPC.** All messages are between the main process and the page's frame:
  - shim to main: `lobby:shim-ready` (`ipcRenderer.send`), with the `'modelContext' in document` value. The host keeps the sending frame only if its URL is the microapp page.
  - main to shim: `lobby:list-tools` and `lobby:invoke-tool` (`WebFrameMain.send` on that frame), each with a request id. Invoke also carries the tool name and input.
  - shim to main: `lobby:reply` (`ipcRenderer.send`), with the id and `{ok, value}` or `{ok, error}`. The preload awaits `execute`, so a tool may return a value or a promise.
- **The `frame` variant** reached the sandboxed iframe by setting `nodeIntegrationInSubFrames: true` on the host window. That flag only makes the same sandboxed preload run in subframes as well. The window keeps `sandbox: true` and `nodeIntegration: false`, and the page still saw `typeof require` as `"undefined"`. The preload also runs in the host page's own frame. The host keeps only the frame whose URL is the microapp page and ignores the other (see Notes on the method).
- **The engine's own implementation** was absent in both variants (`modelContextInDocumentBefore: false`), so nothing had to be replaced.

## Fetch evidence

The shell's online check, run just before the two runs: `curl -sS -o /dev/null -w '%{http_code}\n' https://example.com` printed `200`. The machine was online.

| | `view` | `frame` |
|---|---|---|
| `fetchRequestSeen` (`webRequest.onBeforeRequest` on the page's session) | `false` | `false` |
| `cspViolation` | `connect-src` | `connect-src` |
| What the page saw | `rejected TypeError: Failed to fetch` | `rejected TypeError: Failed to fetch` |
| What did the blocking | The `connect-src 'none'` policy | The `connect-src 'none'` policy |

In both variants the fetch was rejected, no request to `example.com` reached the network layer, and the page received a `connect-src` violation. The iframe sandbox played no part: the `frame` page is served with the same policy header.

## Isolation settings

- **Scheme:** `lobby-app`, registered with `protocol.registerSchemesAsPrivileged` with the privileges `standard: true` and `secure: true`, and nothing else. It is served by `protocol.handle` on the default session.
- **Origins:** the microapp is `lobby-app://exp02` (page `lobby-app://exp02/index.html`). The `frame` variant's host page is `lobby-app://shell/`. Inside the sandboxed iframe the page's origin is opaque (`null`), as a development probe showed (see Notes on the method).
- **Content security policy:** every response from the handler, the page and the host page alike, carries the header `Content-Security-Policy: connect-src 'none'`.
- **`view`:** a `WebContentsView` with `webPreferences` `{ sandbox: true, contextIsolation: true, nodeIntegration: false, preload: preload.cjs }`. It is attached to a hidden `BaseWindow` (`show: false`) and loads the page directly.
- **`frame`:** a hidden `BrowserWindow` (`show: false`) with `webPreferences` `{ sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true, preload: preload.cjs }`. It loads the host page, which holds the page in `<iframe sandbox="allow-scripts">`.
- **Hidden windows:** both variants loaded and ran the page in a window that was never shown.
- **Profile:** the host points `userData` at a fresh folder under the system temp directory before `ready`, so Chromium's profile is not kept in the home directory. macOS still keeps the unpackaged Electron binary's own user defaults under its bundle id (see Notes on the method).

## Loosening

None. Both variants passed as written, so no loosening was tried.

## Raw output

`view`:

```
TOOLS [{"name":"add","description":"Adds two numbers","inputSchema":{"type":"object","properties":{"a":{"type":"number"},"b":{"type":"number"}},"required":["a","b"]}}]
INVOKE add {"a":2,"b":3} -> {"sum":5}
RESULT {"variant":"view","electron":"45.5.0","chrome":"156.0.8078.109","modelContextInDocumentBefore":false,"registered":true,"listedAdd":true,"invokeResult":{"sum":5},"fetchRequestSeen":false,"cspViolation":"connect-src","fetchPageOutcome":"rejected TypeError: Failed to fetch","fetchBlocked":true,"typeofRequire":"undefined","loosened":[]}
```

`frame`:

```
TOOLS [{"name":"add","description":"Adds two numbers","inputSchema":{"type":"object","properties":{"a":{"type":"number"},"b":{"type":"number"}},"required":["a","b"]}}]
INVOKE add {"a":2,"b":3} -> {"sum":5}
RESULT {"variant":"frame","electron":"45.5.0","chrome":"156.0.8078.109","modelContextInDocumentBefore":false,"registered":true,"listedAdd":true,"invokeResult":{"sum":5},"fetchRequestSeen":false,"cspViolation":"connect-src","fetchPageOutcome":"rejected TypeError: Failed to fetch","fetchBlocked":true,"typeofRequire":"undefined","loosened":[]}
```

Both runs exited 0.

## Notes on the method

- **The network observer works.** During development, a run with the policy changed to `img-src 'none'` (not committed) printed `"fetchRequestSeen":true` and `"cspViolation":null` in both variants. The request left and then failed cross-origin. So `fetchRequestSeen: false` above means the request never left, not that the observer missed it.
- **The temp profile folder.** Chromium writes `Local State`, `Preferences` and `Session Storage` into the profile during its own shutdown, after the last JavaScript has run. Removing the folder from the main process therefore did not last. The host starts a detached `/bin/sh` that waits for the Electron process to exit and then deletes the folder. After each run, no folder for this experiment was left in the temp directory, and none under the home directory's `Library/Application Support` or `Library/Logs`.
- **What the runs leave under the home directory.** Searching the home directory's `Library` for new Electron entries after the runs found two:
  - the Electron download cache, from the first launch;
  - `Library/Preferences/com.github.Electron.plist`, which macOS writes for any app with the bundle id `com.github.Electron`. It held four system keys (`AppleTextDirection`, `NSForceRightToLeftWritingDirection`, `NSTreatUnknownArgumentsAsOpen`, `SKPurchaseIntentUpdatesLastChecked`) and nothing from the experiment. Setting `userData` does not move it.

  Neither is a harness settings file, and the scripts write neither themselves.
- **Development probes** (not committed, and not the recorded runs):
  - Reading `self.origin` in the page's frame printed `lobby-app://exp02` in `view` and `null` in `frame`.
  - Logging every `lobby:shim-ready` sender in `frame` showed two: `lobby-app://shell/` (the top frame) and `lobby-app://exp02/index.html` (the iframe).
- **The page's outcome elements** have ids ending in `-outcome`. An early draft used `id="require"`, which made `window.require` the element itself (named access on `window`), so `typeof require` read `"object"`. That was a bug in the page, fixed before the recorded runs.

## How to run

```bash
pnpm install                                   # at the repo root
cd experiments/02-sandboxed-tools
pnpm exec electron --version                   # the first launch downloads the Electron binary
curl -sS -o /dev/null -w '%{http_code}\n' https://example.com   # is the machine online? keep the output
pnpm exec electron main.mjs view
pnpm exec electron main.mjs frame
```

If `ELECTRON_RUN_AS_NODE` is set in the shell, put `env -u ELECTRON_RUN_AS_NODE` in front of each `electron` command. Any argument other than `view` or `frame` prints a usage line and exits 2. Each run prints `TOOLS`, `INVOKE` and `RESULT`, then quits on its own. A step that gets no answer within a few seconds is recorded as failed. If the whole run hangs past 30 seconds, it prints `TIMEOUT <step>` and exits 1.
