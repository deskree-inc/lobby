# 0049. A microapp holding `servers` sees only its own runs in full, and a server's log stays in Lobby

- **Status:** Accepted
- **Date:** 2026-12-09
- **Decided by:** the product owner (asked on 2026-12-09, from the review of Tasks 118 and 119 for Task 125, #293)
- **Amends:** [0036](0036-lobby-starts-and-stops-dev-servers.md) (what a microapp holding `servers` is told about processes and failed starts)

## Context

The review of Tasks 118 and 119 found two things a microapp holding `servers` is given beyond what plan Task 118 decided:

- **A failed start returns the server's last lines.** Since #270, a start that quits or doesn't answer in time hands the microapp up to eight lines of the server's output. Plan Task 118 said the log stays in Lobby's folder and no page is shown its contents. A failing server often prints its database address or a key.
- **The board returns every listed process's command line and folder.** That covers processes the microapp never started, whose arguments can carry tokens (`--authtoken`, `--api-key=`, an `ssh -i` key path). Plan Task 118's board lists only the process, its ports, memory, processor share, age and whether it is Lobby.

## Decision

- **A server's log stays in Lobby.** A failed start tells the microapp only that the server quit before its port answered, or that it didn't answer in time. The lines stay in Lobby's logs folder for the person, as plan Task 118 decided.
- **Only a microapp's own runs are shown in full.** For a run of the microapp's own `launch.json` entries, or a process Lobby started for it, the microapp gets the command line and folder. For any other listed process, including the one holding a port it asked for, it gets the program's name and ports, not the arguments or the folder.

## Alternatives considered

- **Keeping the log lines, recorded as accepted.** Not chosen: a microapp can keep them or send them on through any outbound path it holds.
- **Keeping full command lines for every process, said in the permission's words.** Not chosen: the words would have to warn about arguments in processes the microapp has nothing to do with.

## Consequences

- Local servers can no longer show why a start failed on its own page. The person reads the log from Lobby.
- A microapp can't tell two loose processes of the same program apart by their arguments.
- The `log` field leaves `start()`'s answer, `shared/library.ts`, the template's `lobby.d.ts` and the guide. Threat model rows 74 and 76 change with the code (issue #307).

## Revisit when

People need a failed start's reason inside the microapp; then Lobby can show the lines on a surface of its own.
