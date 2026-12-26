# 0079. Lobby updates itself on Windows through its installer

- **Status:** Accepted, amended by 0096
- **Date:** 2026-12-18
- **Decided by:** the product owner, 2026-12-18, in chat: asked for Windows to update itself as the Mac does (Restart to update), and said yes to building a Windows installer for it. The installer, the tool that makes it, and shipping it unsigned until there is a Windows certificate are the writer's call.
- **Amends:** 0070 (Windows ships an installer as well as the zip, made with electron-winstaller), 0071 (Windows checks for updates too)

## Context

ADR 0071 built the updater for the signed Mac app only. A Windows build is a zip that the person unpacks wherever they like. When a newer release is out it shows "Lobby X is out" with Download (ADR 0074), and the person replaces the folder by hand.

Electron's `autoUpdater` on Windows is Squirrel.Windows: an app installed by a Squirrel installer has `Update.exe` one folder above its own `app-<version>` folder, and the updater asks that program to fetch, unpack and switch to a newer version. update.electronjs.org, the feed the Mac already uses, serves Squirrel too: for a release with an asset named `*-win32-x64*` it reads the release's `RELEASES` file and points it at the full package (`.nupkg`) in the same release. Squirrel checks no signature, so an unsigned build can update itself; only the first download of the installer meets SmartScreen.

## Decision

- **Each release gets a Windows installer,** `Lobby-<version>-win32-x64-setup.exe`, plus the `Lobby-<version>-full.nupkg` and `RELEASES` it updates from, made by `scripts/package-other.mjs` on the Windows runner with electron-winstaller (a development package, like `@electron/packager`; nothing ships in the app). The zip stays, for people who don't want an installer.
- **The installer installs for the person alone,** in `%LOCALAPPDATA%\Lobby`, with no administrator and no question, and makes a Start menu and a desktop shortcut. Lobby's settings, hooks and microapps stay in its profile folder, as before, so moving from the zip to the installer keeps them.
- **Lobby does its part of each Squirrel step and quits** (`src/main/squirrel.ts`): on install and update it points `lobby:` links at the new version and has `Update.exe` make the shortcuts; on uninstall it takes away the shortcuts, the `lobby:` link and the login item. It never takes the single-instance lock in those starts.
- **An installed Lobby checks for updates as the Mac does:** the same switch, the same timers, the same feed address with `win32-x64`, a download in the background, then Restart to update on the Updates page and in the bar. A copy from the zip says it wasn't installed with the installer and goes on showing Download (ADR 0074). Linux is unchanged.
- **Open at login on an installed Lobby starts `Update.exe --processStart Lobby.exe`,** which always finds the newest version, since the `app-<version>` folder changes at each update.
- **The installer is unsigned for now.** The first install shows SmartScreen's "Windows protected your PC", and the person clicks More info, then Run anyway. Updates after that arrive through Squirrel and are not stopped. Signing waits for a certificate or an Azure Trusted Signing account from the product owner; electron-winstaller takes either.
- **The workflow tries it on every pull request (since 0096, whenever someone starts it):** it installs the build on the Windows runner, starts it as the shortcut does, updates it to the same build with a higher version from a local feed, starts that, and uninstalls it (`scripts/smoke-installer.mjs`). `RELEASES` is the last file added to a release, so the feed never names a package that is not there yet.

## Alternatives considered

- **electron-builder with NSIS and electron-updater.** A better installer, but electron-updater is a runtime package (ADR 0020) and uses its own feed instead of update.electronjs.org.
- **MSIX.** update.electronjs.org serves it, but Windows installs an MSIX only when it is signed.
- **Electron Forge.** Its Squirrel maker is electron-winstaller underneath, with a whole build system around it that Lobby does not use.
- **Delta packages.** Smaller downloads, but each needs the previous release's package at build time. Full packages first; deltas can come later.

## Consequences

- Each release carries about three more Windows files, the full package being the size of the zip.
- Until Lobby is signed on Windows, the first install needs the SmartScreen clicks, and some company machines refuse unsigned programs outright.
- Only x64 gets an installer: update.electronjs.org reads one `RELEASES` per release, so a second Windows architecture would need its own name for it.
- Squirrel.Windows is old and changes little. It is what Electron's own updater speaks on Windows.

## Revisit when

There is a Windows signing certificate, Lobby ships for Windows on Arm, or Electron's updater moves off Squirrel.Windows.
