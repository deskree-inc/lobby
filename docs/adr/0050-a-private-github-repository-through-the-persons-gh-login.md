# 0050. A private GitHub repository is imported through the person's own gh login

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** the product owner, 2026-12-10, in chat: Lobby should import from private repositories as well as public ones. The host rule (github.com only) is the orchestrator's call, made when that question went unanswered, and is open to correction.
- **Amends:** [0023](0023-how-a-microapp-is-imported-and-where-it-lives.md) (an address must name a public repository)
- **Issue:** #320

## Context

0023 lets a person add a microapp by pasting the address of a public git repository. Lobby's git runs with no login at all: no saved password, no `.netrc`, no credential helper and none of the person's git settings. The first security review of the git import showed why that matters: with the person's settings read, git sent the login from `~/.netrc` to a host that answered 401. An address can come from anyone, so a login git may use is a login any address can ask for.

So a private repository, the person's own included, is refused today. The only way to add one is to clone it by hand and import the folder.

Many people already have the `gh` command-line tool signed in to GitHub. git can ask it for a login through `gh auth git-credential`, so Lobby never reads or stores a token. The orchestrator tried this on 2026-12-10 with every other rule of Lobby's git kept: a private repository cloned in 2 seconds, and nothing was written to git's temporary home. gh's token is often broad (it can carry `repo`, `workflow` and `admin:org`), so the one thing that must hold is that it reaches github.com and nothing else.

## Decision

- **A switch, off by default.** Settings → Microapps gets "Use my GitHub login". While it is off, Lobby behaves as before, and a private repository is refused with a sentence saying how to turn it on or sign in with `gh auth login`.
- **github.com only.** The login is offered only for an address that is exactly `https://github.com/<owner>/<repo>` and passes 0023's checks. Every other host is fetched as before, with no login.
- **git asks gh; Lobby never holds the token.** For such an address, and only then, git gets one credential helper scoped to `https://github.com`, which runs the person's `gh auth git-credential`. Every other rule stays: https only, the host pinned to the address Lobby checked, no redirects, no hooks, no personal git settings, a temporary home, no `.netrc`. `gh` is found once on the machine, never from the address, the repository or a microapp.
- **Only the person's own clicks use it.** Add from git and Update in Settings may use the login. An address that arrives from someone else, such as one in a shared-session invitation, never does.

## Alternatives considered

- **Ask before every private fetch.** Not chosen: the product owner wanted private and public repositories to import alike once connected. The switch is the one question.
- **Lobby reads the token (`gh auth token`) and sends it itself.** Not chosen: the token would pass through Lobby's process and could reach its logs or memory. With the helper, git gets it from gh directly.
- **Download the repository's archive through `gh api`.** Not chosen: a repository with the microapp in a subfolder would be downloaded whole, and the archive path would need its own size and path checks beside the git ones.
- **Every host gh is signed in to, GitHub Enterprise included.** Not chosen for now: each extra host is one more place a powerful token may go.

## Consequences

- Threat-model row 52 changes with the code: the login reaches only github.com, at the checked address, with no redirect, and only while the switch is on and the person asked. What is not defended: with the switch on, pasting the address of a github.com repository the person can read, but didn't mean to import, fetches it.
- A login kept by gh in its own settings file, not the keychain, still works: gh is run with the person's real home and settings folder, while git keeps its temporary ones.
- The guide and the microapp skill say how a private repository is imported.

## Revisit when

People ask for GitHub Enterprise or another git host, or gh changes how `auth git-credential` answers.
