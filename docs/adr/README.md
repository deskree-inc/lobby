# Architecture decision records

One file per load-bearing decision in Lobby's design. The design document (`docs/superpowers/specs/2026-11-25-lobby-design.md`) says what v1 is. These records say why each choice was made, what was turned down, and what would make us reopen it.

## Status values

- **Accepted**: decided, and nothing unverified holds it up.
- **Proposed**: approved in the design, but it rests on a fact an experiment has not yet checked (design section 7). It becomes Accepted when the experiment passes, and is superseded by a new record when it fails.
- **Amended by NNNN**: still in force, with one part changed by a later record. The old record says which part at its end.
- **Superseded by NNNN**: replaced. The old record stays as history. Never edit a decision away; write a new record.

## "Decided by"

Each record says whether the product owner made the decision in conversation, or whether it was a **writer's call** made while writing the design and not put to them. Writer's calls are open to correction.

## Index

| # | Decision | Status |
|---|---|---|
| [0001](0001-microapp-is-a-folder-with-a-web-page.md) | A microapp is a folder with a manifest and an ordinary web page | Accepted, amended by 0087 |
| [0002](0002-one-connector-per-harness.md) | One small connector per harness behind a common interface | Accepted, amended by 0013 |
| [0003](0003-claude-code-by-launching-the-unmodified-program.md) | Reach Claude Code by launching the unmodified program | Accepted (experiment 4 passed) |
| [0004](0004-tools-declared-the-webmcp-way.md) | Microapp tools are declared the WebMCP way, with a Lobby-supplied shim | Accepted (experiment 2 passed), amended by 0014 |
| [0005](0005-self-hosted-relay-for-shared-sessions.md) | Shared sessions go through a self-hosted TypeScript relay | Accepted, amended by 0017 and 0026 |
| [0006](0006-direct-connections-on-top-of-the-relay.md) | Direct peer-to-peer connections on top of the relay | Proposed (experiment 5), amended by 0026 |
| [0007](0007-imported-microapps-get-nothing-by-default.md) | Imported microapps get nothing by default | Accepted, amended by 0016 |
| [0008](0008-other-peoples-words-are-data.md) | Other people's words are data, never instructions | Accepted, amended by 0022 |
| [0009](0009-session-glance-built-from-harness-hooks.md) | The session glance is built from harness hooks and is view-only for outside sessions | Proposed; experiment 3 failed for the desktop idle event, amended by 0013, 0019 and 0051 |
| [0010](0010-electron-macos-typescript-apache-no-telemetry.md) | Electron, macOS only, TypeScript, Apache-2.0, no telemetry, bring your own harness | Accepted, amended by 0017 and 0032 |
| [0011](0011-use-nothing-from-obysphere-in-v1.md) | Use nothing from Obysphere in v1 | Accepted |
| [0012](0012-meeting-microapp-is-solo-in-v1.md) | The meeting microapp serves one person in v1 and reads Claude's meeting transcript | Proposed (experiment 1) |
| [0013](0013-test-order-claude-code-cursor-codex.md) | The harness test order is Claude Code, then Cursor, then Codex | Accepted, amended by 0042 and 0051 |
| [0014](0014-the-manifest-owns-a-tools-definition.md) | The manifest owns a tool's definition | Accepted |
| [0015](0015-the-session-glance-stays-in-the-shell.md) | The session glance stays in the shell | Superseded by 0019 |
| [0016](0016-capabilities-are-toolkit-permissions-switchable-per-microapp.md) | Every capability is a toolkit permission, switchable per microapp at any time | Accepted, amended by 0024 |
| [0017](0017-rust-relay-and-a-main-relay-run-by-the-project.md) | The relay is written in Rust, and the project runs a main relay | Accepted, amended by 0027 and 0031 |
| [0018](0018-lobby-stays-as-light-as-its-shell-allows.md) | Lobby stays as light as its shell allows | Accepted, amended by 0020 |
| [0019](0019-the-home-screen-is-a-board-and-the-glance-is-a-microapp.md) | The home screen is a board of widgets, and the session glance is a microapp | Accepted, amended by 0023, 0037, 0051 and 0089 |
| [0020](0020-the-limits-bind-the-core-and-the-core-ships-no-package.md) | The limits bind the core, and the core ships no runtime package | Accepted, amended by 0028, 0030, 0032 and 0039 |
| [0021](0021-board-actions-are-commands-and-the-lobby-connector-ships-in-stage-2.md) | Every board action is a command, and the Lobby connector ships in stage 2 | Accepted (experiment 8 decides how far it reaches) |
| [0022](0022-a-microapps-acting-tasks-start-on-the-grant-given-at-import.md) | A microapp's acting tasks start on the grant given at import | Accepted, amended by 0060 |
| [0023](0023-how-a-microapp-is-imported-and-where-it-lives.md) | How a microapp is imported, and where it lives | Accepted, amended by 0050 and 0054 |
| [0024](0024-how-a-direct-command-is-approved.md) | How a direct command is approved | Accepted, amended by 0034, 0038 and 0109 |
| [0025](0025-agent-tasks-a-microapp-starts.md) | Agent tasks a microapp starts | Accepted, amended by 0051, 0083 and 0094 |
| [0026](0026-how-a-shared-session-is-carried.md) | How a shared session is carried | Accepted, amended by 0035, 0048, 0052, 0062, 0064 and 0097 |
| [0027](0027-the-relay-its-limits-and-its-tls.md) | The relay: its limits, its crates and its TLS | Accepted, amended by 0045 and 0099 |
| [0028](0028-lobbys-window-is-built-like-the-ides.md) | Lobby's window is built like the IDE's | Accepted, amended by 0029 |
| [0029](0029-the-bar-starts-16-px-past-the-traffic-lights.md) | The bar starts 16 px past the traffic lights | Accepted |
| [0030](0030-settings-is-made-when-the-pointer-reaches-the-gear.md) | Settings is made when the pointer reaches the gear | Accepted |
| [0031](0031-what-the-settings-view-holds.md) | What the settings view holds | Accepted |
| [0032](0032-lobby-updates-itself.md) | Lobby updates itself | Proposed (an Apple account, a public repository and an experiment), amended by 0041, 0069, 0071 and 0101 |
| [0033](0033-a-microapp-can-show-a-folder-without-asking.md) | A microapp can show a folder without asking | Accepted |
| [0034](0034-always-run-comes-back-in-a-new-empty-folder.md) | "Always run" comes back, in a new, empty folder | Accepted, amended by 0038 and 0109 |
| [0035](0035-shorter-permission-words.md) | Shorter permission words, and the shared-session warning as a confirmation | Accepted, amended by 0048 |
| [0036](0036-lobby-starts-and-stops-dev-servers.md) | Lobby starts and stops dev servers, behind a `servers` permission | Accepted, amended by 0040, 0044 and 0049 |
| [0037](0037-a-microapp-asks-for-a-permission-in-lobbys-dialog.md) | A microapp asks for a permission in Lobby's own dialog | Accepted |
| [0038](0038-the-run-dialog-shows-the-purpose-not-the-command.md) | The Run dialog shows the purpose, not the command | Accepted, amended by 0043 |
| [0039](0039-a-microapps-usage-shows-on-its-settings-page.md) | A microapp's memory and processor use shows on its settings page, not on Home | Accepted |
| [0040](0040-the-project-list-reads-every-agents-past-sessions.md) | The project list reads every agent's past sessions, connected or not | Accepted, amended by 0058 |
| [0041](0041-an-unsigned-preview-for-people-with-access.md) | An unsigned preview for people with access to the repository | Accepted, amended by 0063 |
| [0042](0042-codex-moves-past-v1.md) | Codex moves past v1 | Accepted, amended by 0075 and 0086 |
| [0043](0043-the-run-dialog-marks-the-purpose-and-folds-the-command.md) | The Run dialog marks the purpose as the microapp's, and folds the command in when Always is offered | Accepted |
| [0044](0044-lobby-confirms-a-server-entry-it-has-not-seen.md) | Lobby confirms a server entry it has not seen before starting it | Accepted, amended by 0046 and 0047 |
| [0045](0045-the-main-relay-is-lobbys-default.md) | The main relay runs, and it is Lobby's default | Accepted |
| [0046](0046-more-loader-variables-dropped-and-their-names-shown.md) | Lobby drops more loader variables, and shows the names of the ones it keeps | Accepted, amended by 0047 |
| [0047](0047-a-server-approval-holds-for-one-version.md) | A server approval holds for one version of the microapp, and the drop list stays | Accepted |
| [0048](0048-hosts-see-the-address-notice-too.md) | A host sees the address notice too, and the permission's words name everyone who sees the address | Accepted, amended by 0064 |
| [0049](0049-a-servers-microapp-sees-its-own-runs-in-full.md) | A microapp holding `servers` sees only its own runs in full, and a server's log stays in Lobby | Accepted |
| [0050](0050-a-private-github-repository-through-the-persons-gh-login.md) | A private GitHub repository is imported through the person's own gh login | Accepted |
| [0051](0051-no-session-glance-and-no-task-of-the-persons-own.md) | Lobby ships no session glance, and starts no task of the person's own | Accepted, amended by 0057, 0075, 0083 and 0104 |
| [0052](0052-a-page-copies-its-sessions-invitation-without-seeing-it.md) | A microapp's page can copy its session's invitation, without ever seeing it, and show its session's controls itself | Accepted, amended by 0062 |
| [0053](0053-the-first-open-of-a-session-asks-in-lobbys-own-dialog.md) | The first open of a session asks in Lobby's own dialog | Accepted |
| [0054](0054-community-apps-from-lobbys-public-microapps-repository.md) | Community apps: a list read from Lobby's public microapps repository | Accepted, amended by 0056 and 0080 |
| [0055](0055-the-relay-has-a-settings-page-of-its-own.md) | The relay has a settings page of its own | Accepted |
| [0058](0058-a-read-only-task-may-read-a-project-the-person-clicks.md) | A read-only task may read a project the person clicks | Accepted |
| [0056](0056-community-a-tab-of-its-own.md) | Community: a tab of its own, with a page per app | Accepted, amended by 0057, 0065, 0080 and 0098 |
| [0057](0057-no-way-to-make-a-microapp-with-an-agent-for-now.md) | Lobby offers no way to make a microapp with an agent, for now | Superseded by 0104 |
| [0059](0059-a-full-page-is-told-what-the-fingers-on-the-trackpad-did.md) | A full page is told what the fingers on the trackpad did | Accepted |
| [0060](0060-a-microapp-hears-a-tasks-text-as-it-is-written.md) | A microapp hears a task's text as it is written, and which message each piece is part of | Accepted, amended by 0066 and 0108 |
| [0061](0061-docs-a-tab-of-the-boards-own.md) | Docs: a tab of the board's own, drawn from Lobby's README for apps and the microapp guide | Accepted, amended by 0065 |
| [0062](0062-a-microapp-can-open-lobbys-join-box.md) | A microapp can open Lobby's join box, and never sees what is pasted in it | Accepted |
| [0063](0063-the-preview-is-also-a-disk-image.md) | The unsigned preview is also a disk image | Accepted, amended by 0069 |
| [0064](0064-a-joiner-is-not-shown-the-address-notice.md) | A joiner is not shown the address notice | Accepted |
| [0065](0065-community-and-docs-move-like-an-apps-tab.md) | Community and Docs open last and move like an app's tab | Accepted |
| [0066](0066-a-failed-task-says-why-in-lobbys-words.md) | A failed task tells its microapp why, in Lobby's own words | Accepted |
| [0067](0067-a-packaged-lobby-takes-its-environment-from-the-login-shell.md) | A packaged Lobby takes a few names from the person's login shell | Accepted, amended by 0100 |
| [0068](0068-microapps-hear-each-other-wait-for-the-person-and-run-on-their-own.md) | Microapps hear each other, wait for the person, and run on their own | Accepted |
| [0069](0069-the-first-signed-release-is-built-by-hand.md) | The first signed release is built by hand | Accepted, amended by 0101 and 0103 |
| [0070](0070-lobby-runs-and-ships-on-windows-and-linux.md) | Lobby runs and ships on Windows and Linux | Accepted, amended by 0078, 0079, 0096, 0100, 0101, 0106 and 0109 |
| [0071](0071-lobby-updates-itself-from-its-own-releases.md) | Lobby updates itself from its own releases | Accepted, amended by 0074 and 0079 |
| [0072](0072-one-resizable-side-panel-width-and-a-grid-that-grows.md) | One resizable side-panel width, and a Home grid that grows on wide windows | Accepted |
| [0074](0074-lobby-says-when-it-or-a-microapp-has-an-update.md) | Lobby says when it or a microapp has an update | Accepted, amended by 0078 and 0098 |
| [0075](0075-codex-and-cursor-connect-through-their-own-hooks.md) | Codex and Cursor connect through their own hooks | Accepted, amended by 0076 and 0077 |
| [0076](0076-opencode-connects-through-a-plugin-of-lobbys-own.md) | OpenCode connects through a plugin of Lobby's own | Accepted, amended by 0077 |
| [0077](0077-a-harness-is-installed-when-its-program-is.md) | A harness is installed when its program or app is there | Accepted, amended by 0082 and 0086 |
| [0078](0078-update-all-community-apps-and-git-on-windows.md) | Update all Community apps at once, and find git on Windows | Accepted, amended by 0080 and 0098 |
| [0079](0079-lobby-updates-itself-on-windows-through-its-installer.md) | Lobby updates itself on Windows through its installer | Accepted, amended by 0096 |
| [0080](0080-community-without-git-and-older-git.md) | Community downloads without git, Update all runs in the main process, and Git 2.37 to 2.40 work | Accepted |
| [0081](0081-the-lobby-connector-is-switched-on-from-settings.md) | The Lobby connector is switched on from Settings | Accepted, amended by 0084 and 0106 |
| [0082](0082-agents-are-found-on-windows-and-looked-for-again.md) | Agents are found on Windows, looked for again, and a removed one never shows Connected | Accepted, amended by 0108 |
| [0083](0083-lobby-tasks-run-on-the-agent-chosen-in-settings.md) | Lobby's tasks run on the agent chosen in Settings, with that agent's own models and efforts | Accepted, amended by 0086 and 0104 |
| [0084](0084-every-connected-agent-can-use-lobbys-tools.md) | Codex, Grok Build, OpenCode and Antigravity can use Lobby's tools | Accepted, amended by 0085 and 0106 |
| [0085](0085-antigravity-connects-through-its-own-hooks.md) | Antigravity connects through its own hooks | Accepted, amended by 0086 |
| [0086](0086-lobby-tasks-run-on-every-connected-agent.md) | Lobby's tasks run on every connected agent, and Settings says what one is missing | Accepted, amended by 0108 |
| [0087](0087-a-claude-artifact-becomes-a-microapp.md) | A Claude artifact becomes a microapp, converted when it is added | Accepted, amended by 0088 |
| [0088](0088-a-microapp-may-show-a-picture-it-made.md) | A microapp may show a picture it made | Accepted |
| [0089](0089-a-microapp-with-no-widget-has-a-tile.md) | A microapp with no widget of its own has a tile on Home | Accepted |
| [0094](0094-a-microapps-page-reads-and-writes-files-in-a-folder-the-person-picked.md) | A microapp's page reads and writes files in a folder the person picked | Accepted |
| [0090](0090-microapps-turn-speech-into-text-and-back-on-this-mac.md) | Microapps turn speech into text, and text into speech, on this Mac | Accepted; amended by 0091 |
| [0091](0091-components-are-downloads-apps-need-kept-in-settings.md) | Components: what microapps need downloaded, asked for in Lobby's own words and kept in Settings | Accepted |
| [0092](0092-a-microapp-shows-a-screen-that-macos-picks.md) | A microapp shows a screen under a switch of its own, and macOS's picker chooses it | Accepted |
| [0093](0093-a-closing-page-runs-its-unload-handlers.md) | A closing page runs its unload handlers, for up to a second | Accepted |
| [0095](0095-one-mouse-and-keyboard-for-several-computers.md) | One mouse and keyboard for several computers | Accepted |
| [0096](0096-the-tests-run-only-when-someone-starts-them.md) | The tests run only when someone starts them, on a Mac too | Accepted, amended by 0101 |
| [0097](0097-a-microapp-connects-directly-to-others-under-a-switch.md) | A microapp connects directly to other people only under a switch of its own | Accepted, amends 0026, amended by 0110 (proposed) |
| [0098](0098-community-opens-on-what-a-person-wants-to-do.md) | Community opens on what a person wants to do | Accepted, amended by 0104 and 0105 |
| [0099](0099-a-relay-of-ones-own-with-one-command.md) | A relay of one's own with one command | Accepted, with the pull request that adds it |
| [0100](0100-the-lobby-command-ships-with-lobby.md) | The lobby command ships with Lobby, on Mac, Linux and Windows | Accepted |
| [0101](0101-a-workflow-makes-the-signed-release.md) | A workflow makes the signed release | Accepted, amended by 0103 |
| [0103](0103-every-release-says-what-is-new.md) | Every release says what is new | Accepted |
| [0104](0104-an-app-made-in-community-from-the-persons-words.md) | An app is made in Community from the person's words, on the agent they chose | Accepted, amended by 0107 |
| [0105](0105-community-fits-the-window.md) | Community fits the window: larger pictures and more apps to a row on a wide one | Accepted |
| [0106](0106-agents-on-windows-reach-lobbys-tools-through-a-program.md) | Agents on Windows reach Lobby's tools through a small program | Accepted |
| [0107](0107-apps-carry-no-demo-data.md) | Apps carry no demo data | Accepted |
| [0108](0108-every-agent-is-told-its-folders-and-numbers-its-messages.md) | Every agent is told a task's folders, and every agent's messages are numbered | Accepted |
| [0109](0109-git-and-gh-in-a-microapps-command-run-on-windows.md) | git and gh in a microapp's command run on Windows | Accepted |
| [0110](0110-a-microapps-document-names-where-it-may-connect.md) | A microapp's document names where it may connect, and a domain switched off is out of reach at once | Proposed |

## Template

```markdown
# NNNN. Title

- **Status:** Accepted | Proposed (experiment N) | Amended by NNNN | Superseded by NNNN
- **Date:** YYYY-MM-DD
- **Decided by:** the product owner | writer's call
- **Design section:** n.n

## Context
## Decision
## Alternatives considered
## Consequences
## Revisit when
```
