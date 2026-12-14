# 0023. How a microapp is imported, and where it lives

- **Status:** Accepted, amended by [0050](0050-a-private-github-repository-through-the-persons-gh-login.md) (a private github.com repository through the person's gh login, behind a switch) and [0054](0054-community-apps-from-lobbys-public-microapps-repository.md) (Community apps, a list read from Lobby's public microapps repository)
- **Date:** 2026-12-02
- **Decided by:** the product owner, 2026-12-02. Two details are the planner's calls, accepted by the product owner the same day and open to correction; they are listed apart below.
- **Amends:** 0019 (its writer's detail that a shipped microapp is granted what its manifest declares when first added)
- **Design section:** 6.3, 6.6; decisions 3, 5, 6, 19 to 22, 25, 31 and 32 of the stage 3 plan (`docs/superpowers/plans/2026-12-02-stage-3-microapp-platform.md`)

## Context

The design gives three ways to add a microapp: ask your agent to make one, paste the git address of a public repository, or drop a folder in (6.3). It says an imported microapp gets nothing by default, stays at the version imported, and updates only when the person asks (0007, 0016). It does not say where an imported microapp's files are kept, what the person sees before anything is granted, what removing one takes away, or what happens to a link inside the folder. Stage 2 also left a first-sight grant: a microapp that ships with Lobby holds what its manifest declares when it is first added (0019). The stage 3 plan asked each of these, and the product owner answered them on 2026-12-02.

## Decision

- **An imported microapp is copied into Lobby's own folder and pinned there.** Lobby keeps:
  - `microapps/<id>/` for its files;
  - `installed.json` for where each came from and the digest of its manifest;
  - `microapp-data/<id>/` for its state and its agent tasks' folder;
  - `drafts/` for microapps an agent is writing.
- **The copy is what runs.** Nothing in the source folder or repository changes it afterwards. A folder an author is still working on is imported again with "Update", which is reviewed like a new import.
- **The person reviews before anything is granted.** The review lists every permission the microapp asks for, in plain words. The normal permissions start switched on; the strong and strongest ones start switched off. Nothing is granted before the person presses "Add".
- **A review stays open until Lobby quits.** The staged copy is deleted at quit and again at the next start.
- **The first-sight grant stays for the shipped folder only.** It is keyed on the folder a microapp was loaded from, never on its id. Even there it never grants direct commands, agent tasks that can act, or tools for outside sessions. An imported microapp holds nothing until the person approves it.
- **Removing an imported microapp takes everything:** its files, its state, its grants, its folder grants, its remembered commands, its cap and its count, its widget and its open page. A later import of the same id starts from nothing.
- **A shipped microapp cannot be removed.** Its widget can be taken off the board, and every one of its switches can be turned off.
- **The board page reloads when a microapp is installed or removed,** so that its policy lists the new microapp's site.
- **Links inside a folder: "Copy inside links".** A symlink that stays inside the microapp's folder is copied as the file or folder it points at, so the installed copy holds no link. A link that leaves the folder, or a loop, refuses the import.

The planner's calls, accepted by the product owner on 2026-12-02 and open to correction:

- **The manifest is checked again at every start** against the digest recorded at approval. A microapp whose manifest changed on disk is not listed, and settings offers "Review again".
- **The import review lives in the settings view only.** A folder is dropped onto, or chosen from, settings, never the board, because the board page is unprivileged (0019).

## Alternatives considered

- **Run an imported microapp from where it was found.** No copy to keep. Not chosen: the files could change after approval, and "stays at the version imported" (0007) could not hold.
- **Let a review survive a restart.** Not chosen: a staged copy left on disk is a stranger's files waiting with no one looking at them.
- **Keep a removed microapp's state, in case it comes back.** Not chosen: a later import of the same id could then pick up grants or data the person meant to drop.
- **Refuse every symlink.** Simpler. Not chosen: a link that stays inside the folder does no harm once it is copied as what it points at, and the installed copy then holds no link.
- **Keep stage 2's first-sight grant as it was.** Turned down by the product owner: a shipped microapp could then hold the strongest permissions with no one having switched them on.

## Consequences

- Lobby's own folder gains `microapps/`, `staging/`, `microapp-data/`, `drafts/` and `installed.json`, written with mode 0600 for files and 0700 for folders.
- An author who wants a change to show up presses "Update". Editing the copy inside Lobby's folder makes it unlisted until it is reviewed again.
- A shipped microapp that declares commands, acting agent tasks or outside tools needs the person to switch each one on, as an import does.
- The plan's Tasks 39, 40 and 41 build this, and Task 64 shows the review.

## Revisit when

People find the review too heavy for a folder they wrote themselves, a signed or reviewed channel for microapps exists (0007), or an author needs a link the copy rule cannot carry.
