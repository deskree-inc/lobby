# 0069. The first signed release is built by hand

- **Status:** Accepted, amended by [0101](0101-a-workflow-makes-the-signed-release.md) (a workflow makes the release; by hand is the fallback) and by [0103](0103-every-release-says-what-is-new.md) (its page says what is new)
- **Date:** 2026-12-17
- **Decided by:** the product owner, 2026-12-17, in chat: sign the app with the team's Apple Developer account so an official release can ship. Signing on the product owner's Mac first, the script's shape and the names are the writer's call.
- **Amends:** [0032](0032-lobby-updates-itself.md) (where signing runs, for now), [0063](0063-the-preview-is-also-a-disk-image.md) (its "Revisit when")

## Context

0032 settled that a signed release is built, signed and notarised by a GitHub Actions workflow, with the Developer ID certificate and the notarisation credentials as repository secrets. That workflow needs a macOS runner and an exported certificate with its password, and none of it exists yet. The product owner wants an official release now. The packaging script already runs by hand on an Apple Silicon Mac for the preview (0041).

## Decision

- **`pnpm --filter lobby package` signs for release when `LOBBY_SIGN_IDENTITY` and `LOBBY_NOTARY_PROFILE` are both set,** and stays the ad hoc preview when neither is. The first names a Developer ID Application identity in the keychain. The second names a `xcrun notarytool store-credentials` profile. Neither is a secret, and no secret enters the repository.
- **Every binary is signed inside out** with `codesign`, the hardened runtime and a secure timestamp: loose Mach-O files first, then helper apps and frameworks deepest first, then the app. The app and its helpers get `allow-jit` (`apps/lobby/signing/entitlements.plist`). The plugin helper gets the wider set Electron's plugins need (`entitlements.plugin.plist`). No package is added: `codesign`, `notarytool`, `stapler` and `spctl` are part of macOS and Xcode's command line tools (0020).
- **The app is notarised and stapled before it is zipped,** so the zip carries the ticket. The disk image is then signed, notarised and stapled too. The script fails unless Gatekeeper reports "Notarized Developer ID".
- **A release is named for 0032's feed:** `Lobby-<version>-darwin-arm64.zip`, `Lobby-<version>-arm64.dmg`, tag `v<version>`. The preview keeps its `-unsigned` names.
- **`pnpm --filter lobby publish:release` publishes it by hand,** as a GitHub release (not a pre-release) with the zip and the disk image. It has the same refusals as `publish:preview`, and it also refuses when either variable is unset.

## Alternatives considered

- **`@electron/osx-sign` and `@electron/notarize`.** Both sit in the lockfile under `@electron/packager`, but importing them means adding them as development dependencies. Packager's own `osxSign` also signs before the script copies `microapps/`, `design/` and the stripped add-on into the app, which would break the seal.
- **Build the workflow from 0032 first.** It is still the plan. It can call the same script after importing the certificate into a temporary keychain and storing a notarytool profile there.

## Consequences

- The person who publishes needs the Developer ID identity and the notarytool profile in their own keychain.
- A signed release is what 0071's updater can install: its zip and tag are the names update.electronjs.org serves, and `publish:release` makes it a full release, not a pre-release. A copy of the unsigned preview never updates and is replaced by hand.
- `e2e:packaged` and `e2e:packaged-launch` read the release's zip when `LOBBY_SIGN_IDENTITY` is set, and then check the Developer ID, the hardened runtime, the stapled ticket and Gatekeeper.

## Revisit when

0032's release workflow is built: the by-hand `publish:release` then retires, or stays only as a fallback.
