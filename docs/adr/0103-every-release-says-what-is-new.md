# 0103. Every release says what is new

- **Status:** Accepted, with the pull request that adds it
- **Date:** 2026-12-26
- **Decided by:** the product owner, 2026-12-26, in chat: every new release has a good description. Where the text is kept and what stops a release without it are the writer's call.
- **Amends:** 0069 and 0101 (a release's page no longer has the same fixed text for every version)

## Context

`publish-release.mjs` gave every release the same text: how to install Lobby. What had changed was added by hand on GitHub afterwards, or not at all: v0.1.14 came out without it. The release workflow (0101) publishes with nobody writing anything, so the text has to be there before it starts.

## Decision

- **What's new is a file in the repository, `docs/releases/<version>.md`,** written in the pull request that raises the version, so it is read and changed before the release like everything else.
- **The release's page starts with it,** under "What's new", and how to install Lobby comes below, under "Install".
- **A release without it is refused before anything is built or signed.** A missing file stops it, and so does one with nothing but headings, comments or empty list lines. The message names the file to write. This holds for the workflow, with and without "Publish it", and for `publish:release` by hand.
- **The run's page shows the text while it waits for an approval,** so the person who approves a release sees what it will say.
- **A unit test fails when Lobby's own version has no text,** so a pull request that raises the version finds out first.
- **v0.1.14's text is the first,** as the product owner approved it.

What makes a good text is in [docs/releases/README.md](../releases/README.md). Nothing checks that a text is good, only that it is there.

## Alternatives considered

- **GitHub's generated notes.** They list pull requests, in words written for the people who build Lobby.
- **One changelog file.** The script would have to find a version's part in it, and two pull requests would meet in the same lines.
- **A box to fill in when the workflow is started.** GitHub gives it one line, nobody reviews it, and it isn't kept.
- **Text from commit messages or pull requests.** The same words would have to serve two kinds of readers.

## Consequences

- Raising the version takes two files.
- The page of a release that is out changes only on GitHub, by hand. Changing the file later changes nothing there.
- The unsigned preview (0041) keeps its fixed text.

## Revisit when

Lobby shows what is new in the app itself: the same files are there to read.
