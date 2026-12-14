# Experiment 11 kit: what a page can learn about a trackpad gesture

Throwaway. Nothing here is imported by `apps/lobby`, and nothing here uses a package beyond the Electron that `apps/lobby` already has. The result is in [docs/experiments/11-trackpad-phases.md](../../docs/experiments/11-trackpad-phases.md).

```bash
apps/lobby/node_modules/.bin/electron experiments/11-trackpad-phases/main.cjs
```

A window opens and asks for seven gestures on the trackpad, Space between each. `main.cjs` sends the page every `mouseWheel` and `gesture*` event the main process sees on the page's `webContents`; `page.html` stamps them beside its own `wheel` events and, at the end, saves the rows to `captured/trackpad.json` (ignored by git).

Each row is `["w", time, deltaX, deltaY, ctrlKey]` for a wheel event the page got, `["m", time, type, deltaX, deltaY, seenAt]` for an event the main process saw (its deltas are always empty), or `["mark", time, n]` when the page moved on to gesture `n`.
