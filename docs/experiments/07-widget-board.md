Result: PASS

# Experiment 7: a board of live, sandboxed widgets

**Question:** What does a live widget cost, hosted three ways, and can a sandboxed widget load its own files while everything else is stopped?

**Pass:** A widget runs sandboxed on a board page, receives a session feed, cannot reach another microapp or an outside address, and its cost is known.

**Answer:** Yes. Each microapp with a widget costs about 91 MB when it has a process of its own. Every isolation claim the design makes was seen to hold on Electron 45.5.0, with two extra privileges on the `lobby-app` scheme.

Run on 2026-12-01, during the design of the widget board ([the design](../superpowers/specs/2026-12-01-widget-board-design.md), section 5). The kit is `experiments/07-widget-board/`.

## Method

`measure.mjs` uses the method of `scripts/measure-footprint.mjs` with a 60-second idle window, and takes processor use over the last 30 seconds. `main.cjs` runs a small widget that redraws three session rows every 5 seconds, in the variant named by `SPIKE_VARIANT`:

| Variant | What it is |
|---|---|
| `none` | The empty window |
| `view` | Each widget is its own native view over the page |
| `frame` | A separate board view beside the shell page, holding one sandboxed frame per widget |
| `frame0` | The window's own page is the board, each widget served from its own site |
| `frame0s` | The same, with every widget served from one shared site |

The raw numbers are in `results.ndjson` and `results-rerun.ndjson`.

## What it costs

Memory added on top of the empty window, which measured 369.8 MB and 369.7 MB in the two runs:

| Widgets | Own process each | All in one shared process |
|---|---|---|
| 1 | +97 MB | +98 MB |
| 3 | +278 MB | +108 MB |
| 6 | +546 MB | +118 MB |

- One process per widget costs about 91 MB. A shared process costs about 100 MB for the first widget and about 4 MB for each one after.
- Chromium gives each sandboxed frame its own process when each is served from its own site, and puts them all in one process when they are served from one shared site.
- Putting the board in its own view, beside a separate shell page, costs another 88 MB. So the window's own page is the board.
- Idle processor use with six widgets was 0.67 to 0.73 percent, against 0.17 percent with none.
- One shared-process run came in low (+36 MB for one widget). All three shared-process runs were repeated and matched the table.

## What holds a widget in

`probe.cjs` loaded one microapp as a sandboxed frame in a board page, and as a top-level page, under the policy of the design's section 6.3.

| Question | Result |
|---|---|
| Does the page's own stylesheet, image and classic script load in an opaque-origin frame? | Yes |
| Does its own module script, with an import, and a `fetch` of its own file work? | Only when the `lobby-app` scheme is registered with `supportFetchAPI` and `corsEnabled` as well as `standard` and `secure`. With those two, yes |
| Can it run another microapp's script, or `fetch` another microapp's file or an outside address? | No. The policy blocked each |
| Does it have storage? | No. `localStorage` is refused in the frame and in the top-level page |
| Can it navigate its own frame to another microapp? | No, in two ways. Where the board's own policy lists the allowed frame addresses, the engine blocks the navigation before any request, leaving an empty document. Where the board's policy allows it, the main process's `will-frame-navigate` handler fires and stops it |
| What address does a blocked frame report? | The address it tried to reach, although its document is empty and runs no script. So a frame's current address cannot be what identifies it |
| Can it create a nested frame? | Yes. A `srcdoc` frame is created in spite of `frame-src 'none'`, and the preload runs in it. No inline script runs there, but the microapp's own script files could |
| Does a top-level page get an opaque origin? | Yes, with `sandbox allow-scripts` in its policy header, and `will-frame-navigate` stops it leaving |
| What stays the same for a widget's frame, and what changes? | The frame's place in the tree (`frameTreeNodeId`) stayed the same through every navigation attempt. The frame's token changed when its document was replaced by the blocked, empty one, and did not change when the main process stopped the navigation. A nested frame got a place and a token of its own |

## Moving an open page

`popout.cjs` moved an open page from one window into a window of its own and back. It stayed the same page in the same process both ways: a variable it had set and text typed into a field were still there.

## Not shown

- How dragging feels, and how the move between windows looks. The windows were hidden during the tests.
- A widget heavier than three rows of text.
- Whether a request filter (`webRequest`) could guard a frame's navigation. The one run that had it on was blocked earlier by the board's policy.
- A frame under both a `sandbox` attribute and a `sandbox` policy directive at once. The plan's Task 24 serves every microapp page with both, and its first tests are the check.

## What it changed

- The window's own page is the board, and each microapp is served from its own site (record 0019).
- The limits of record 0018 bind the core only, and Lobby shows what each microapp uses (record 0020).
- A frame is identified by its place in the tree and its document's token, never by its address (plan Task 24).
