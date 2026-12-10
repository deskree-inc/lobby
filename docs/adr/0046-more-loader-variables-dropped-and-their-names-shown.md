# 0046. Lobby drops more loader variables, and shows the names of the ones it keeps

- **Status:** Accepted, amended by [0047](0047-a-server-approval-holds-for-one-version.md) (the drop list stays)
- **Date:** 2026-12-09
- **Decided by:** a writer's call, made while building issue #294, after an automated security scan of the branch. 0044 left which variables are dropped to the writer.
- **Amends:** [0044](0044-lobby-confirms-a-server-entry-it-has-not-seen.md) (the list of dropped variables, and what "Show command" holds)

## Context

0044 drops twelve loader and runtime variables from a `launch.json` entry's environment and puts the program and its arguments under "Show command". An automated scan of the first build flagged two gaps:

- **The list is incomplete.** Other variables also make a runtime load code the person never sees.
- **The environment can't be seen.** It is part of what the approval covers, so a change asks again, but the person never sees it when they choose Start.

## Decision

- **Lobby drops more variables.** On top of 0044's list, it drops `JAVA_TOOL_OPTIONS`, `_JAVA_OPTIONS`, `JDK_JAVA_OPTIONS`, `NODE_PATH`, `PYTHONHOME`, `PYTHONINSPECT`, and every name starting with `PERL5`, `RUBY` or `GIT_`. It drops them before the digest is taken and before the start, as 0044 does.
- **"Show command" lists the variables' names.** After the program and each argument, it lists the names of the variables in the started environment: sorted, escaped, and never with their values. `PORT` shows up when Lobby moved the port.

## Alternatives considered

- **An allowlist of variable names.** Not chosen: a dev server's entry legitimately sets variables nobody can list ahead of time.
- **Showing the values too.** Not chosen: values can hold tokens and keys, and the dialog shouldn't put them on screen.

## Consequences

- A variable a person's server needs, and one of these names covers, is not passed. They can set it in the program the entry runs instead.
- The list is still a denylist. A runtime variable that isn't on it is not dropped, but its name now shows before the person chooses Start.
- Threat model row 74 and the microapp guide describe both changes.

## Revisit when

A runtime turns up that loads code from a variable not on the list, or people's servers need a variable that is dropped.
