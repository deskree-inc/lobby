# 0080. Community downloads without git, Update all runs in the main process, and Git 2.37 to 2.40 work

- **Status:** Accepted
- **Date:** 2026-12-18
- **Decided by:** the product owner chose, 2026-12-18, in chat, for Community to work on a machine with no Git ("Community without Git"), asked for Add from git to keep working and to say when Git is too old, and reported that Update all stopped when he left the page. How each is done is the writer's call.
- **Number:** 0079 is the Windows installer record (#362).
- **Amends:** 0078 (its "Fetching Community over HTTPS without git" alternative is now the decision; Update all moves to the main process), 0054 and 0056 (how Community's repository is fetched)

## Context

On Windows 11 with Lobby 0.1.3 and Git 2.40.1 installed, the Community tab still said "Lobby couldn't reach the community apps". Lobby hands git `--attr-source`, which git has only from 2.41 (it is not in 2.40.1's `git.c` and is in 2.41.0's); an older git stops at once with "unknown option", and Lobby reported that as a connection failure. Separately, most Windows machines have no Git at all, and Community is the main way to get apps.

Update all (ADR 0078) ran its loop in the settings page: leaving settings ended the page, and the updates with it.

## Decision

- **Community comes as GitHub's archive, not a clone.** The Community list, Install from Community and Check for update or Update all of an app that came from Community fetch `https://codeload.github.com/deskree-inc/lobby-microapps/tar.gz/HEAD`, the archive of the default branch, with Node's own fetch in the main process, redirects refused, the clone time limit, and at most 64 MiB downloaded and 256 MiB and 20,000 entries unpacked. Lobby unpacks it itself (`src/main/microapps/community-archive.ts`), never with a tar program: only plain files and folders, each path plain names below the archive's one top folder, written with `wx` so nothing is written twice or through a file; a link becomes a small plain file holding its target, as `core.symlinks=false` makes it; a hard link, a device or anything else is left out. The commit is the one `git archive` writes in the archive's header, and an archive without one is refused. It stands in for git only for that one address: any other address, Add from git included, still runs git.
- **Add from git works with Git 2.37 to 2.40.** When git refuses `--attr-source`, Lobby asks `git --version`. From 2.37 it clones again with `--no-checkout`, writes `$GIT_DIR/info/attributes` unsetting `filter`, `ident`, `text`, `working-tree-encoding` and `eol` for every path (that file "has the highest precedence", git help gitattributes), then writes the files with `reset --hard`; every other rule of `git.ts` holds. Before 2.37 there is no `http.curloptResolve`, which an older git would silently ignore, so the clone is refused with "Lobby needs Git 2.37 or newer to fetch apps from a repository. Update Git from git-scm.com, then try again." Tried against a real Git 2.40.1 (Ubuntu's build) for the Community list and an install.
- **Update all runs in the main process** (`updateAll` in `src/main/microapps/settings.ts`, the loop in `src/shared/update-all.ts`). The page starts it and reads where it is with the list; leaving the page or closing settings does not stop it, and coming back shows which app it is on or what it did. *Added 2026-12-18, after the product owner saw updates still waiting once Update all had finished:* each app whose update asks for new permissions then gets a row of its own under Updates, "Asks for new permissions", with Review, which opens that app's update review; Update all counts only the others and is off when none are left.

## Alternatives considered

- **Bundling git with Lobby on Windows.** Still refused: a large program to keep patched, and Community needs only a download.
- **The GitHub API's zipball.** It redirects to codeload, and a zip needs a reader of its own; the tarball is gzip, which Node reads, and tar is simple.
- **Requiring Git 2.41.** Git for Windows 2.40 is common; the older way keeps the same protections.

## Consequences

- Community no longer needs Git anywhere, and does not read the person's git settings or proxy configuration from git: behind a proxy that only git knew about, Community now fails where it worked.
- Whoever can push to the repository's default branch still decides what Community shows (threat model row 77).

## Revisit when

GitHub changes the archive's address or header, or people behind proxies can't reach Community.
