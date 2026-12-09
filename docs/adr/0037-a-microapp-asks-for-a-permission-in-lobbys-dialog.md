# 0037. A microapp asks for a permission in Lobby's own dialog

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decided by:** the product owner, 2026-12-08, in chat, reviewing the Footprint and Local servers mockups: the empty state names the permission and asks for it in place, "instead of asking for them to go to settings and they forget which it was", with an Open settings button beside it. The limits below (which names, the shared-sessions pair, one ask at a time) are the writer's calls.
- **Amends:** 0019 ("only the settings view can connect a harness or change a setting"); the threat model's principle 11

## Context

0019 keeps the board unprivileged: only the settings view can change a setting, and a permission switch is a setting. A microapp that needs a switch could only say so and send the person to settings, where they had to find the microapp's page and the right switch among the others.

## Decision

- `window.lobby.permissions.request(names)` asks the person to turn on one or more permissions the microapp's `lobby.json` declares and does not hold, in one dialog.
- **Only on the person's click.** The preload sends it only when the frame has a real click or key press behind it, as `openPage` and `showFolder` do, so a microapp cannot put the dialog up on its own. One ask per microapp at a time.
- **Lobby's own dialog,** the window the Run dialog uses (0034): served from Lobby's own address, with a preload that answers only its own window, so no microapp can draw it, read it or click it. Its title is "<microapp> wants to <the permissions' labels>", the permissions' words under it at 14px, then Open settings on the left and Don't allow and Allow on the right. Don't allow has the focus; Allow waits half a second after the dialog shows, so a click meant for the page cannot land on it. Escape and closing it are Don't allow.
- **Allow** turns on exactly the switches settings shows for those permissions, and nothing else. **Open settings** opens settings on that microapp's own page and counts as Don't allow.
- **What can be asked:** the named permissions only. Shared sessions are not asked this way (stage 4, decision 6), and a folder keeps its own picker. Edit files with your agent and Run programs are not asked while Shared sessions is on: that pair is said only in settings, with its warning (0035). A name the manifest does not declare is refused without a dialog.
- Settings stays the one place a switch goes off, a harness is connected, or anything else changes.

## Alternatives considered

- **A link to settings only** (0019 as it was): the person lands on a list and has to find which switch the page meant.
- **Settings opened on the microapp's page with the switch highlighted:** keeps 0019 whole, but still takes the person away from what they were doing; kept as the Open settings button.
- **Asking at first sight for shipped microapps:** grants before the person has seen why.

## Consequences

- AGENTS.md's "board page is unprivileged" rule and the threat model's principle 11 now name this one exception.
- The threat model gains row 75.
- The Run dialog's note moves from 12px to 14px, so both dialogs say their words alike.

## Revisit when

- A microapp is seen asking on every click until the person gives in.
- A permission is added whose words cannot be read in one line.
