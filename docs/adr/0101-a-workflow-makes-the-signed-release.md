# 0101. A workflow makes the signed release

- **Status:** Accepted, with the pull request that adds it
- **Date:** 2026-12-26
- **Decided by:** the product owner, 2026-12-26, in chat: asked why a release needs their Mac, and chose to have the workflow built. That signing runs in a release workflow was already their answer in 0032. How it starts, what guards the certificate and the steps are the writer's call.
- **Amends:** 0032 (a person starts the workflow; a pushed tag doesn't), 0069 (by hand is now the fallback), 0070 (the release workflow calls the Windows and Linux one), 0096 (one workflow does hold a certificate)

## Context

Lobby's signed releases, v0.1.13 included, were made by hand with `publish:release` on the one Mac whose keychain holds the Developer ID certificate (0069). 0032 had chosen a workflow, and waited for a certificate on GitHub. The scripts and a Mac runner (0096) are there now.

The certificate is what makes macOS trust a Lobby, and what the updater accepts (0071). Whoever can use it can sign anything as the team. The repository is public, and building Lobby runs many packages other people wrote.

## Decision

- **`.github/workflows/release.yml` makes a release when a person starts it,** on `main`: Actions, Release, Run workflow. The version is the one in `apps/lobby/package.json`. A version that has a tag or a release already is refused before anything is built.
- **It publishes only when "Publish it" is ticked.** Not ticked, it signs, notarises and tests the Mac app, and leaves the files on the run's page for 7 days, where a person can try them first.
- **The secrets belong to an environment named `release`,** not to the repository. The product owner sets it to wait for a person's approval and to serve `main` only. No other workflow, branch or pull request can read them.
- **Three jobs, so that no job holds both the certificate and the right to publish:**
  1. The Mac app. It installs and builds before the certificate is there. Then `.github/scripts/mac-signing.sh` puts the certificate and the notary key in a keychain of their own, from which the private key can't be taken out again, `scripts/package.mjs` signs and notarises as it does by hand, and the keychain is deleted. The tests of the packaged app (`packaged-static.ts`, `packaged-launch.ts`) run on the signed one.
  2. Publishing, only when ticked. It runs no package: `publish-release.mjs --packaged` puts the first job's files on a new release.
  3. The Windows and Linux files, from the workflow of 0070, called with the new tag. GitHub starts no workflow for a release that a workflow made, so it can't start by itself here.
- **The actions in it are pinned to a commit, and it uses no cache.** A changed tag or a cache another run left can't change what runs beside the certificate.
- **Notarising uses an App Store Connect API key,** not a person's Apple account and password. It can be revoked alone.
- **`publish:release` still works by hand.** The script gained `--check`, which only runs its refusals, and `--packaged`.

## Setting it up, once

In the repository's Settings, under Environments, make `release`. Under Required reviewers, add who may approve a release. Under Deployment branches and tags, choose Selected branches and add `main`. Then add these as environment secrets:

| Secret | What it is |
|---|---|
| `APPLE_CERTIFICATE` | The Developer ID Application certificate with its private key, exported from Keychain Access as a `.p12` and turned into base64: `base64 -i certificate.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | The password given to the `.p12` when it was exported |
| `APPLE_API_KEY` | The text of the `.p8` file of a team key from App Store Connect: Users and Access, Integrations, App Store Connect API. Apple lets it be downloaded once |
| `APPLE_API_KEY_ID` | That key's ID, shown beside it |
| `APPLE_API_ISSUER` | The Issuer ID, shown above the keys |

Delete the `.p12` and the `.p8` afterwards. The certificate stays in the keychain it came from.

## What was tried

SOON

## Alternatives considered

- **Keep releasing by hand.** One Mac and one person are then the only way to ship a fix. It stays as the fallback.
- **Start on a pushed tag,** as 0032 said. A tag can be pushed by accident or from any commit, and it leaves no room for a try that publishes nothing.
- **Repository secrets.** Every workflow on every branch of the repository could read them, and nobody would be asked first.
- **An action that imports the certificate.** One more stranger's code beside it, for a dozen lines.

## Consequences

- GitHub holds the certificate too. Someone who can approve a release, or administer the repository, can sign as the team. If it leaks, the certificate is revoked at Apple and every release after that needs a new one.
- The release is out before its Windows and Linux files, by a few minutes, as before.
- If the third job fails, its failed jobs can be run again on the same run's page, and the files join the release.
- Changing `release.yml`, `mac-signing.sh` or `package.mjs` changes what runs beside the certificate, so such a change needs a careful read.

## Revisit when

- A Windows signing certificate is available: it belongs in the same environment.
- Releases need notes written with them, which are fixed text now.
