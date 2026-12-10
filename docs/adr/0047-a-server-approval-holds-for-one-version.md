# 0047. A server approval holds for one version of the microapp, and the drop list stays

- **Status:** Accepted
- **Date:** 2026-12-09
- **Decided by:** the product owner, for the drop list (asked on 2026-12-09, from the security review of #296). A writer's call, for tying an approval to the version and for reading the switch again before the start (issue #303).
- **Amends:** [0044](0044-lobby-confirms-a-server-entry-it-has-not-seen.md) (what an approval is keyed by, and when the `servers` switch is read) and [0046](0046-more-loader-variables-dropped-and-their-names-shown.md) (the drop list is kept as the rule, not as a step towards an allowlist)

## Context

The security review of #296 left three notes:

- **The drop list can't be complete.** 0046 drops a list of loader and runtime variables. One that isn't on the list still passes.
- **The switch isn't read again between stop and start.** For `replace`, Lobby stops the process holding the port, then starts the entry. A person who turns `servers` off in between still gets the start.
- **An approval survives an update.** `servers/approved.json` is keyed by microapp, folder, entry and a digest of what Lobby will start. An update can change the code the command runs and leave the command line the same, so the old approval still matches.

## Decision

- **The drop list stays.** Lobby keeps dropping the variables 0044 and 0046 name, and passes the rest. The gap is recorded in threat model row 74 as not defended.
- **An approval holds for one version.** Each approval row also holds the microapp's version, as Lobby's registry knows it. A start for another version asks again. Rows written before this change hold no version and approve nothing, so every entry asks once more after the update that brings this in. A microapp whose version the registry doesn't know answers `off` before any dialog.
- **The switch is read again just before the spawn.** After its last wait and before it opens the log or spawns anything, the start asks whether the microapp still holds `servers`. If not, it starts nothing and answers `off`. With `replace`, the process it already stopped stays stopped.

## Alternatives considered

- **An allowlist of variables** (only `PATH`, `HOME`, `LANG` and the like, plus what the entry sets). Not chosen by the product owner: dev servers would break until each entry listed the variables it needs, and nobody can list those ahead of time.
- **Keying the approval by the manifest's digest.** Not chosen for now: a shipped microapp's install key doesn't change with its version, and the version is what a person sees change. An update that keeps its version text doesn't ask again; the digest can be added if that turns out to matter.
- **Reading the switch again before the `replace` stop too.** Not chosen: the stop is what the person asked for when they chose Start. Threat model row 74 records it as not defended.

## Consequences

- After the update that brings this in, the first start of every entry shows the dialog again.
- A microapp author who ships new code without changing the version keeps the old approval.
- Threat model row 74 and `docs/architecture.md` (the `servers/approved.json` line) describe the change.

## Revisit when

A loader variable outside the list is seen loading code in a real server, or authors are seen shipping new code under an unchanged version.
