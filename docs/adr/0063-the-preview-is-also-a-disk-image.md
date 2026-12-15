# 0063. The unsigned preview is also a disk image

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** the product owner, 2026-12-15, in chat: a DMG for internal testing, made by the package script. Using `hdiutil` and the image's name and layout are the writer's call.
- **Amends:** [0041](0041-an-unsigned-preview-for-people-with-access.md) (what `pnpm --filter lobby package` writes)

## Context

0041's package script writes `Lobby.app` and a zip of it. Testers expect a disk image they open and drag into Applications.

## Decision

- **`pnpm --filter lobby package` also writes `Lobby-<version>-unsigned-arm64.dmg`** under the gitignored `apps/lobby/dist/`. It holds the same ad-hoc-signed `Lobby.app` and a link to `/Applications`, in a compressed (`UDZO`) APFS image named `Lobby <version>`.
- **It is made with `hdiutil`,** part of macOS, so no package is added (0020).
- **The image itself is not signed,** and nothing else about the preview changes: it is ad hoc, not notarised, and never updates itself.
- **`publish:preview` still attaches only the zip.**

## Alternatives considered

- **`electron-installer-dmg` or `appdmg`.** A background picture and icon positions are not worth a development package for an internal build.

## Consequences

- Packaging takes a few seconds longer and leaves a third file in `dist/`.
- The first open is blocked as before, until "Open Anyway" in System Settings → Privacy & Security.

## Revisit when

The signed release of 0032 ships: a release DMG would be signed and notarised as well.
