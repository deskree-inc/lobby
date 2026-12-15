# 0041. An unsigned preview for people with access to the repository

- **Status:** Accepted, amended by [0063](0063-the-preview-is-also-a-disk-image.md) (the package script also writes a disk image)
- **Date:** 2026-12-09
- **Decided by:** the product owner, 2026-12-08, in chat: before the Apple Developer Program account exists, people with access to the private repository can install an unsigned build from a GitHub pre-release; the packaging tool is `@electron/packager` at exactly `20.3.1`; the bundle id is `com.deskree.lobby`. On 2026-12-09 the product owner accepted what the packaged launch test leaves on the machine that runs it. The rest is the writer's call, built in issue #264.
- **Amends:** 0032 (the packaging tool is chosen, and an unsigned preview ships before the signed release)

## Context

0032 plans signed releases that update themselves, and it waits on an Apple Developer Program account and a public repository. Until then nothing could be installed: the only way to run Lobby was `pnpm --filter lobby dev` from a clone. The product owner wanted the people who can already read the repository to be able to run it without building it.

## Decision

- **`pnpm --filter lobby package` builds an Apple Silicon `Lobby.app`** and a zip named `Lobby-<version>-unsigned-arm64.zip`, under the gitignored `apps/lobby/dist/`. The tool is `@electron/packager` `20.3.1`, a development dependency only; the zip is made with `ditto` and the signature with `codesign`, both part of macOS. `dependencies` stays empty (0020).
- **The preview is signed ad hoc** (`codesign --sign -`), with no Developer ID, and it is not notarised. `codesign --verify --deep --strict` passes on it. macOS blocks it on first open until the person chooses "Open Anyway" in System Settings → Privacy & Security.
- **The bundle id is `com.deskree.lobby`,** so the signed release can keep it, and with it the person's saved settings and the `lobby:` link handler.
- **The preview never updates itself.** It holds no updater and no feed address, and a test fails if either appears. A newer preview is downloaded by hand.
- **A person publishes it, not a workflow.** `pnpm --filter lobby publish:preview` refuses a tree with any change and a tag `v<version>-unsigned` that exists locally, as a release or as a bare tag on GitHub. Then it packages the clean commit and creates a GitHub pre-release on the repository's own releases. The factory never runs it, and no CI workflow does.
- **Only people who can read the repository can download it,** because the repository is private.

## Alternatives considered

- **Wait for the signed release.** Nothing to install for weeks, and the Apple account is not there yet.
- **Electron Forge.** More than a preview needs, and more development packages. Packager is the tool 0032 already named.
- **A public download.** Turned down: an unsigned app that edits harness settings is a hard thing to ask a stranger to trust (threat model, open item 6).
- **The packager's default bundle id, `com.electron.lobby`.** A signed release with another id would start with nothing saved.

## Consequences

- A packaged start registers the app as the handler for `lobby:` links and leaves macOS's per-app records under the bundle id. The launch test (`pnpm --filter lobby e2e:packaged-launch`) does both on the machine that runs it, so it is run by hand under the factory's test lock, never by `factory/checks.sh`.
- On a Mac where `make` on the path is not the system's, packaging needs `MAKE=/usr/bin/make` for the window add-on.
- Threat-model open item 6 stays open: this is not signing, notarising or updating.

## Revisit when

The signed release of 0032 ships, or the repository is made public.
