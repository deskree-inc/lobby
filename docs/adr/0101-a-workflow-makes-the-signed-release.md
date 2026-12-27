# 0101. A workflow makes the signed release

- **Status:** Accepted, amended by [0103](0103-every-release-says-what-is-new.md) (the release takes its What's new text from the repository, and stops without it)
- **Date:** 2026-12-26
- **Decided by:** the product owner, 2026-12-26, in chat: asked why a release needs their Mac, and chose to have the workflow built. That signing runs in a release workflow was already their answer in 0032. How it starts, what guards the certificate and the steps are the writer's call.
- **Amends:** 0032 (a person starts the workflow; a pushed tag doesn't), 0069 (by hand is now the fallback), 0070 (the release workflow calls the Windows and Linux one), 0096 (one workflow does hold a certificate)

## Context

Lobby's signed releases, v0.1.13 included, were made by hand with `publish:release` on the one Mac whose keychain holds the Developer ID certificate (0069). 0032 had chosen a workflow, and waited for a certificate on GitHub. The scripts and a Mac runner (0096) are there now.

The certificate is what makes macOS trust a Lobby, and what the updater accepts (0071). Whoever can use it can sign anything as the team. The repository is public, and building Lobby runs many packages other people wrote.

## Decision

- **`.github/workflows/release.yml` makes a release when a person starts it,** on `main`: Actions, Release, Run workflow. The version is the one in `apps/lobby/package.json`. A version that has a tag or a release already is refused before anything is built.
- **It publishes only when "Publish it" is ticked.** Not ticked, it signs, notarises and tests the Mac app, and leaves the files on the run's page for 7 days, where a person can try them first.
- **The secrets belong to an environment named `release`,** not to the repository. The product owner sets it to wait for a person's approval and to serve `main` only. No branch, fork or pull request can read them, and a workflow on `main` only with an approval.
- **Four jobs, so that no job holds both the certificate and the right to publish, and Lobby isn't built beside the certificate:**
  1. Building Lobby, with no secret.
  2. The Mac app. It takes what the first job built and installs the packages without running their install scripts. Then `.github/scripts/mac-signing.sh` puts the certificate and the notary key in a keychain of their own, `scripts/package.mjs` signs and notarises as it does by hand, and the keychain is deleted. The tests of the packaged app (`packaged-static.ts`, `packaged-launch.ts`) run on the signed one.
  3. Publishing, only when ticked. It runs no package: `publish-release.mjs --packaged` puts the second job's files on a new release.
  4. The Windows and Linux files, from the workflow of 0070, called with the new tag. GitHub starts no workflow for a release that a workflow made, so it can't start by itself here.
- **The actions in the first three jobs are pinned to a commit, and they use no cache.** A changed tag or a cache another run left can't change what runs beside the certificate.
- **Notarising uses an App Store Connect API key,** not a person's Apple account and password. It can be revoked alone.
- **`publish:release` still works by hand.** The script gained `--check`, which only runs its refusals, and `--packaged`.

## Setting it up, once

Do this before the first run: GitHub makes a missing environment by itself, with nothing guarding it. In the repository's Settings, under Environments, make `release`. Under Required reviewers, add who may approve a release. Leave "Prevent self-review" off if the person who starts a release is the one who approves it. Under Deployment branches and tags, choose Selected branches and add `main`. Check that the page shows both, then add these as environment secrets:

| Secret | What it is |
|---|---|
| `APPLE_CERTIFICATE` | The Developer ID Application certificate with its private key, exported from Keychain Access as a `.p12` and turned into base64: `base64 -i certificate.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | The password given to the `.p12` when it was exported |
| `APPLE_API_KEY` | The text of the `.p8` file of a team key from App Store Connect: Users and Access, Integrations, App Store Connect API. Apple lets it be downloaded once |
| `APPLE_API_KEY_ID` | That key's ID, shown beside it |
| `APPLE_API_ISSUER` | The Issuer ID, shown above the keys |

Delete the `.p12` and the `.p8` afterwards. The certificate stays in the keychain it came from.

## What was tried

On 2026-12-26, on GitHub's `macos-15` runner, with a certificate made there and a made-up notary key, in a workflow since removed:

- The first two jobs up to Apple's answer: Lobby was built in one, and signed in the other with the hardened runtime and a timestamp, from the keychain `mac-signing.sh` makes. Apple's notary service was reached with the key from that keychain, and refused it, as it should.
- The tests of the packaged app in the signing job, on the unsigned preview.
- The Windows and Linux workflow, started by hand as before, now that it can also be called.

It found that the `notarytool` of the runner's usual Xcode, 16.4, crashes when it uses an API key. `mac-signing.sh` picks the newest Xcode there.

**Not tried:** a real certificate and key, Apple accepting the app, publishing, and calling the Windows and Linux workflow with a tag. A run without "Publish it" covers the first two.

## Alternatives considered

- **Keep releasing by hand.** One Mac and one person are then the only way to ship a fix. It stays as the fallback.
- **Start on a pushed tag,** as 0032 said. A tag can be pushed by accident or from any commit, and it leaves no room for a try that publishes nothing.
- **Repository secrets.** Every workflow on every branch of the repository could read them, and nobody would be asked first.
- **An action that imports the certificate.** One more stranger's code beside it, for a dozen lines.

## Consequences

- GitHub holds the certificate too. Someone who can approve a release, or administer the repository, can sign as the team. If it leaks, the certificate is revoked at Apple and every release after that needs a new one.
- The release is out before its Windows and Linux files, by a few minutes, as before.
- If the last job fails, its failed parts can be run again on the same run's page, and the files join the release.
- GitHub makes no release of a commit that changes a workflow once `main` has moved past it. Publishing then fails with a line that says so, and the workflow is run again.
- The Windows and Linux job can write to the release and does run the packages Lobby is built with, as it did before, and the certificate isn't there. A person who can push to the repository can still publish a release by hand; what they can't do without an approval is sign it as the team.
- A try's files carry the version's number, and any signed-in GitHub user can download them for those 7 days. The updater won't replace such a copy with the release of the same version.
- Changing `release.yml`, `mac-signing.sh` or `package.mjs` changes what runs beside the certificate, so such a change needs a careful read.

## Revisit when

- A Windows signing certificate is available: it belongs in the same environment.
- ~~Releases need notes written with them, which are fixed text now.~~ Done in 0103.
