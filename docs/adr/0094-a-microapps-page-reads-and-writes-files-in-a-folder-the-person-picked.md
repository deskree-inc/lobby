# 0094. A microapp's page reads and writes files in a folder the person picked

- **Status:** Accepted
- **Date:** 2026-12-18
- **Decided by:** the product owner, 2026-12-18: a notes microapp must ask for a local folder the first time and keep its notes there, and Lobby should gain what that needs. How it is built is the writer's call.
- **Amends:** [0025](0025-agent-tasks-a-microapp-starts.md) (a granted folder reached the microapp only through its agent tasks)

## Context

A microapp declares folders in `folders`, each with a `purpose` and `write`. The person picks each one in Settings, and its `folder:<n>` switch turns on. Until now a granted folder reached the microapp only through its agent tasks: the page could not read or write it, and `window.lobby.chooseFolder()` returned a path the page could do nothing with. State (`window.lobby.state`) is capped at 5 MB, lives in Lobby's data folder, and is deleted with the microapp. A notes app wants its notes as ordinary files, in a folder the person chooses, that outlive the app.

## Decision

- **`window.lobby.folders`**, with `list`, `pick`, `entries`, `read`, `write`, `move` and `trash`, acts on the folders the caller's manifest declares, by index. No new permission name: the folder's own `folder:<n>` key is the switch, as it already is for tasks.
- **Read again at every call.** The main process looks the folder up in the folder grants (`forTask`: chosen, switched on, still there, not Lobby's own) at each call, and once more just before a write's rename, so a switch turned off refuses the next call.
- **Paths stay inside.** A path is relative, with forward slashes, no `..`, no empty segment, no backslash or control character, and no hidden name (starting with `.`): `.git`, `.env` and the like are out of reach. Each path is resolved on disk at each call, and a file or folder whose real path leaves the granted folder is refused. A write makes missing folders one at a time, checking each existing one. A link is never written through or over, never listed, and trashing a link is refused.
- **Writing needs `write: true`.** `write`, `move` and `trash` are refused on a folder declared with `write: false`. A write goes to a hidden temp file beside the target, then is renamed over it, so a reader never sees half a file. `trash` moves a file to the system's Trash, never removes it for good. `move` never replaces another file. Folders are never moved or trashed.
- **Limits.** 10 MB a file in one call; 2,000 entries in one listing; paths up to 1,000 characters.
- **The page never learns the path.** `list` gives the picked folder's own name (its last segment) so the page can say where it saves, and nothing above it. Every reason names the problem, never a path.
- **`pick(index)`** opens Lobby's folder dialog, titled with the microapp's name and showing the folder's `purpose` (the author's words). The preload sends it only right after a click or key press in the frame. The folder picked goes through the same `choose` as Settings, so Lobby's own folder is refused and the switch turns on.

## Alternatives considered

- **A new `files` permission.** One more switch that means the same as the folder's own. Rejected: `folder:<n>` already says which folder and whether it can be changed.
- **Giving the page the folder's absolute path and a generic file API.** Rejected: the page would learn the person's home path, and every check would rest on string prefixes rather than real paths.
- **Keeping notes in state.** Rejected by the product owner: 5 MB, invisible to the person, gone with the app.

## Consequences

- A microapp with a granted folder can now change files in it with no agent task and no ask per write. The person granted that by picking the folder for a purpose that says so; the switch in Settings takes it back.
- A file a microapp overwrites is gone unless the person keeps the folder under version control or backups. Trash covers deletions only.
- Threat model row 100 records the protection.

## Revisit when

- A microapp needs to watch a folder for changes made outside it.
- Someone asks for folder-level trash or rename.
