# Importing a microapp from a private GitHub repository

> The product owner decided this on 2026-12-10, in chat, and asked for it to be tracked as a task and built through the factory. The decision is recorded in [ADR 0050](../../adr/0050-a-private-github-repository-through-the-persons-gh-login.md). The factory job's spec holds the detailed steps (issue #320).

**Goal:** a person who has the `gh` command-line tool signed in can import and update a microapp from a private github.com repository they can read, exactly as from a public one, with Lobby never seeing the token.

## Global Constraints

Every Global Constraint of the stage 3 plan holds. These matter most here:

- **Lobby never reads, stores or logs the token.** git asks `gh` for it through a credential helper; the token passes from `gh` to git only.
- **github.com only.** The login is offered only for an address that is exactly `https://github.com/<owner>/<repo>` (ADR 0050; the host rule is the orchestrator's call, open to correction).
- **Every rule of the existing git import holds** (ADR 0023, threat-model row 52): https only, the host pinned to the checked address, no redirects, no hooks, no personal git settings, a temporary home for git, no `.netrc`.
- **Only the person's own clicks use the login:** Add from git and Update in Settings. An address from anyone else, such as a shared-session invitation, never does.
- **No runtime package** (ADR 0020). `git` and `gh` are the system's own programs, started with `execFile`.

## Tasks

### Task 126: Importing from a private GitHub repository

**Files:** `apps/lobby/src/main/microapps/git.ts` and its tests, the importer and the settings service for microapps, the Microapps settings page, `docs/security/threat-model.md` (row 52), `docs/microapps/guide.md` and `docs/microapps/skill/SKILL.md`.

- [ ] **Step 1:** Add the "Use my GitHub login" switch to Settings → Microapps, off by default, with words that say what it does.
- [ ] **Step 2:** When the switch is on and the person adds or updates from a github.com address, give git one credential helper, scoped to `https://github.com`, that runs the person's `gh auth git-credential`. Find `gh` once by an absolute path, and never take it from the address, the repository or a microapp.
- [ ] **Step 3:** When the switch is off, `gh` is missing or not signed in, or the repository can't be read, refuse with a sentence that says which and what to do.
- [ ] **Step 4:** Test with a stand-in `gh` and a stand-in https server for github.com that requires a made-up token. A private repository imports and updates with the switch on. With the switch off, or for any other host, the stand-in `gh` never runs. No redirect or second host ever receives the token.
- [ ] **Step 5:** Change threat-model row 52 in the same commit as the code, and say in the guide and the skill how a private repository is imported.
