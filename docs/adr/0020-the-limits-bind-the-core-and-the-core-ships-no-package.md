# 0020. The limits bind the core, and the core ships no runtime package

- **Status:** Accepted
- **Date:** 2026-12-01
- **Decided by:** the product owner (the core as light as possible and without dependencies where possible; microapps not limited; Lobby may show what each uses; replace the MCP library if that is doable). The details the writer proposed are listed apart below.
- **Amended by:** 0028 (the window's add-on), 0030 (settings is also made while the pointer is on the gear), 0032 (packaging tools, as development dependencies only), 0039 (the usage numbers show on a microapp's settings page, not on Home)
- **Amends:** 0018
- **Design section:** 4 of the Lobby design; sections 1, 3, 6.8 and 6.9 of [the widget board design](../superpowers/specs/2026-12-01-widget-board-design.md)

## Context

Record 0018 held the finished stage 2 to three limits against the empty shell: memory within 50 MB, idle processor use under 1 percent, and start within half a second. It also said "one window" and "a microapp costs nothing while closed".

Record 0019 puts live widgets on the home screen. A measurement on 2026-12-01 (`docs/experiments/07-widget-board.md`) showed that each microapp with a widget costs about 91 MB in a process of its own. One widget already breaks a 50 MB limit.

The product owner first agreed to raise the limit, and then replaced that with a principle: Lobby's core must be as light as possible, and without dependencies where that is possible. What a microapp consumes is not limited by Lobby. It is the choice of the person who adds it. What Lobby can offer is a view of what each microapp is using.

## Decision

- **The limits bind the core only.** The core is what runs when the board is empty and nothing else is open: the main process and the board page. The three limits of 0018 stay as confirmed (memory at most 432 MB, idle processor use under 1 percent, start at most 783 ms) and are measured with an empty board, no microapp open and settings closed.
- **Lobby puts no limit, cap or throttle on a microapp's memory or processor use.**
- **The core ships no runtime package beyond Electron.** React leaves: Lobby's own pages are plain TypeScript. The MCP library leaves: Lobby has one small MCP server of its own, written on Node's own `http`. Adding a runtime package to the core needs a decision record.
- **Two rules of 0018 are restated, and a third is made exact:**
  - "One window" becomes: Lobby has one window of its own. A microapp the person opened outside has a window while it is open. There is still no hidden window while idle.
  - "A microapp costs nothing while closed" becomes: a microapp costs nothing unless the person has put its widget on the board or opened its page.
  - "One timer" stands. A timer may also run while the view that needs it is showing, and stops when that view closes.

Details the writer proposed. The product owner approved them with the design on 2026-12-01 without discussing each one, so they are open to correction:

- The settings view is Lobby's own code, but it exists only while the person has it open and costs about 88 MB then. It is reported as a number and not held to the limit.
- Lobby shows each running microapp's memory and processor use in the microapps view. The numbers are read only while that view is showing, and Lobby does nothing else with them: no warning, no cap, no closing a microapp.
- The MCP library stays as a tool for tests only, because its client is an independent check that Lobby's server speaks the protocol. It is never shipped, and a test fails if any of it reaches the built app.
- The hand-written server must be accepted by the real `claude` program in the opt-in live test before it replaces the library. If it is not, the library stays and the product owner is told.

## Alternatives considered

- **Raise the memory limit by 120 MB.** Agreed first, then replaced by the principle above. A raised limit would still be a limit on what the person may add.
- **One shared process for every widget.** About 100 MB for the first widget and about 4 MB for each one after. Turned down for now: the engine reports use per process, so Lobby could not show what each microapp is using. It stays available as a later saving.
- **Keep React for Lobby's own pages.** Familiar. Turned down: it was used only by the skeleton's screen, and the board and settings are small enough to write against the page's own DOM.
- **Keep the MCP library at run time.** No risk of a protocol mistake. Turned down: it brings 17 packages with it, a web framework among them, to serve one tool.

## Consequences

- A first start shows the glance's widget, which Lobby itself put there. That is about 97 MB more than the empty board, so roughly 480 MB against a 432 MB limit that describes an empty board. The product owner approved this knowingly with the design on 2026-12-01. Plan Task 16 reports both numbers.
- A full board is heavy: six widgets add about 550 MB. Lobby does not limit it; it shows it.
- Lobby now owns a small piece of protocol code. When the protocol or the harness's client changes, Lobby has to follow it. The recorded exchange with the real program and the live test are the guard.
- Tools used only to build and test (TypeScript, Vite, Vitest, Playwright, the MCP library's client) are not shipped and are not counted.

## Revisit when

The core misses a limit with an empty board, people are put off by what a full board costs, or the hand-written server falls behind what a harness expects.

## Applied to the protocol connector (2026-12-01)

The stage 1-2 plan's Task 14 was going to add `@agentclientprotocol/sdk` to the app. The product owner decided on 2026-12-01 that its client is written by hand as well: JSON-RPC, one object per line, over the agent program's standard input and output, built against the exchange experiment 6 recorded with Cursor. The SDK stays as a tool for tests only, in the fake agent. Task 17's adapter for Codex, `@agentclientprotocol/codex-acp`, is a package the app would ship, so that task needs a record of its own or another route before it runs.

## Amended by 0028 (2026-12-02)

The core also ships one compiled add-on of Lobby's own, `apps/lobby/native/window-style`, which gives the window the IDE's window type so that macOS draws its corners and places the traffic lights. It is Lobby's own code, not a package: `dependencies` stays empty and `node-gyp` is a build tool only. Lobby opens without it, with Electron's plain title bar. See [0028](0028-lobbys-window-is-built-like-the-ides.md).
