# 0070. Lobby runs and ships on Windows and Linux

- **Status:** Accepted, amended by 0078, 0079, 0096, 0100, 0101 and 0106 and by [0109](0109-git-and-gh-in-a-microapps-command-run-on-windows.md) (a microapp's command on Windows)
- **Date:** 2026-12-17
- **Decided by:** the product owner, 2026-12-17, in chat: asked for Windows 11 and Linux builds to ship alongside the Mac release, and chose one pull request for both. How each part is ported, the file names and the workflow are the writer's call.

## Context

Lobby was built and tested on Apple Silicon Macs only. `scripts/package.mjs` refused any other machine. Parts of the main process assumed macOS or a POSIX system: the hook forwarder is a `/bin/sh` script that runs `curl`; the scan behind the Servers service runs `/bin/ps` and `/usr/sbin/lsof`; harness programs are found through the login shell; a command a microapp runs is ended by signalling its process group; the title bar leaves room for the traffic lights and nothing draws window buttons elsewhere; and a few `app` calls exist on macOS only (`setActivationPolicy`, `isInApplicationsFolder`, `dock`).

## Decision

- **Title bar.** On Windows and Linux the window keeps its hidden title bar and Electron draws the minimise, maximise and close buttons over the board's bar (`titleBarOverlay`), coloured for the theme shown and recoloured when it changes. The bar's content starts 16 px in and keeps 144 px clear at its right end (`OVERLAY_BAR` in `window-chrome.ts`). There is no window add-on off macOS.
- **Hooks on Windows.** The forwarder is `hook-forward.ps1`, run as `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "<folder>/hook-forward.ps1" <harness>`, with the folder written with forward slashes. Claude Code runs a hook's command in Git Bash, or in PowerShell when Git Bash is missing; both start `powershell.exe` from that line. The script does what `hook-forward.sh` does: it reads `ingest-<harness>.conf` beside it, accepts only a `http://127.0.0.1:<port>/...` address, posts standard input as bytes with no proxy and a 1 s limit, and always exits 0. Either forwarder's entry counts as Lobby's when hooks are removed.
- **Finding programs on Windows.** `PATH` is split on `;` and only a `.exe` or `.com` is returned. An npm `.cmd` or `.bat` shim is never started: Node starts one only through `cmd.exe`, which would read every argument, prompts included, as part of a command line. Claude Code's own installer gives `claude.exe`. There is no login shell to read on Windows.
- **Ending a command.** On Windows a command a microapp runs is ended with `taskkill /T /F` on its tree; macOS and Linux still kill its process group. Children Lobby starts are hidden from the taskbar (`windowsHide`). A command on Windows also keeps `SystemRoot`, `PATHEXT`, `TEMP` and the other names Windows programs need to start.
- **Servers.** On Linux the scan finds `lsof` in `/usr/bin` when `/usr/sbin` has none. On Windows there is no `ps` or `lsof`: the scan finds nothing, and `servers.start` answers `off`. A port of the scan to Windows is left for later.
- **Linux desktops.** The window and the tray show `resources/appIcon.png`; the tray's count is its tooltip, and the launcher badge is `app.setBadgeCount`.
- **The command-line tool** is a POSIX script, so Windows does not offer it. *Since [0100](0100-the-lobby-command-ships-with-lobby.md) Windows has one.*
- **Packaging.** `pnpm --filter lobby package` on Windows or Linux runs `scripts/package-other.mjs`, which builds for the machine it runs on: `Lobby-<v>-win32-<arch>.zip`, and `Lobby-<v>-linux-<arch>.tar.gz` with `lobby_<v>_<amd64|arm64>.deb`. The `.deb` installs into `/opt/Lobby`, gives Chromium's sandbox helper the setuid bit it needs where unprivileged user namespaces are off (Ubuntu 24.04), adds a menu entry that opens `lobby:` links, and links `/usr/bin/lobby` (a script since 0100). A packaged Lobby on Windows registers `lobby:` for the person itself. `icon/Lobby.ico` is drawn by `scripts/icon.mjs`.
- **Nothing is signed.** Windows shows SmartScreen's warning on first start until a code-signing certificate or an Azure Trusted Signing account is provided; Linux packages need no signature.
- **A workflow builds them.** `.github/workflows/windows-linux.yml` type-checks and runs the unit tests on Ubuntu and Windows, packages Linux x64, Linux arm64 and Windows x64, and starts each packaged build to check that its board opens (`scripts/smoke-packaged.mjs`), on every pull request and push to `main` (since 0096, only when someone starts it, and for a release). When a person publishes a release, by hand as ADR 0063 says (and ADR 0069, for the signed build), it builds from that release's tag and adds the files to it. The Mac build stays by hand: this amends ADR 0069 only in that the release gains files a workflow adds.

## Not built

- **The MCP bridge** (`lobby-bridge.sh`) stays a bash script. It is not wired into the app yet; when it is, Windows needs a bridge of its own. *Since [0106](0106-agents-on-windows-reach-lobbys-tools-through-a-program.md) Windows has one.*
- **The Servers scan on Windows.**
- **End-to-end tests on Windows and Linux.** The Playwright suite runs on macOS. On Linux, under `xvfb-run`, the app starts and most of it passes, but some board drags fail there; making the suite pass off macOS is left for later.
- **Updates.** The updater of ADR 0071 checks only on macOS; Windows and Linux builds do not update themselves. Fitting them to update.electronjs.org would need Squirrel.Windows output (`.nupkg` and `RELEASES`) for Windows, and Electron's updater does not cover Linux at all.

## Alternatives considered

- **electron-builder or Electron Forge** for installers. Refused for now: `@electron/packager`, which the Mac build already uses, plus `tar` and `dpkg-deb` make every file this needs, with no new package.
- **A Node script as the Windows forwarder**, run by Lobby's own executable. Refused: the hook's line would name Lobby's executable, whose path changes with where the zip is unpacked; PowerShell is on every Windows 11.
- **Starting `.cmd` shims through `cmd.exe`.** Refused, as above.

## Consequences

- A release has a Mac build made by hand and Windows and Linux builds the workflow adds a few minutes later. The repository is public, so the workflow's runners cost nothing.
- Tests that need a POSIX shell, `chmod` modes or `ps` are skipped on Windows, each with its reason.

## Revisit when

- A Windows signing certificate is available, or the Mac release moves to a workflow.
- The MCP bridge is wired in, or the Servers service is wanted on Windows.
