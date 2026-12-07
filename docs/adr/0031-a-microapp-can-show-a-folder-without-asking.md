# 0031. A microapp can show a folder without asking

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the product owner, 2026-12-06, in chat: opening a folder in Finder should not be a security question, so a microapp gets a call for it that asks nothing. The package rule, the click rule and the `~/` form are the writer's calls.

## Context

A microapp that lists projects or caches (Footprint, the first) wants an "open folder" button. The only way it had was a direct command, `open <path>`, which needs the `commands` permission and shows the Run dialog on every click, because this build never remembers a command. That dialog is right for `open` itself: given a file, `open` runs it, so `open some.command` runs a script and `open Some.app` launches an app. Showing a folder in Finder does neither.

## Decision

- **`window.lobby.showFolder(path)` opens a folder in a Finder window.** It needs no permission and shows no dialog.
- **Only a folder.** A path that is a file, does not exist or is not absolute (after `~/`) gets `false`, so nothing but a folder is ever opened.
- **A package is only selected.** A folder macOS treats as an app or a document (`.app`, `.bundle`, `.pkg` and the like, or one holding `Contents/Info.plist`) is selected in its parent folder, never opened, so nothing is launched.
- **Only right after a click or key press in the same frame,** as with `openPage()` (threat-model row 69), so a microapp cannot open Finder windows on its own. The preload reads the frame's activation, which the page cannot set.
- **`~` and `~/...` mean the person's home folder,** since a microapp never learns it.

## Alternatives considered

- **Keep `open` through the Run dialog.** Every "open folder" click costs a second click on a dialog. Turned down by the product owner.
- **Offer "Always run this command" for `open`.** It would let a remembered `open` run any path later, files and apps included. Turned down: wider than the need.
- **Only ever select the folder in its parent** (`shell.showItemInFolder`). Safe for every path, but the person then opens the folder themselves. Kept for packages only.

## Consequences

- Any microapp can open a Finder window on a folder of its choosing after a click, including folders it was never granted. It reads nothing: the call gives back only whether the window was asked for.
- Through that `true` or `false`, a microapp learns whether a folder exists, one path per click.

## Revisit when

A microapp needs to open a file, or Lobby offers remembered commands.
